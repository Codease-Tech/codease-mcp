import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import type { TLSSocket } from 'node:tls';
import { buildServer, type Dependencies } from '../tools.ts';
import { ToolCollector } from '../tool-registry.ts';
import { bestTenantEntry, originMatches, parseTenantAddress, type TenantAddress } from '../tenant-access.ts';
import { runInContext, type Context } from '../context.ts';
import { AppError, localizedMessage, userError } from '../errors.ts';
import { cultureOf } from '../codease/culture.ts';
import { messagesFor, msg, resolveLocale, t, LOCALES, type Locale } from '../i18n/index.ts';
import { agentTurn, trimHistory, type AgentEvent } from './loop.ts';
import { approvalCard, autoApproves, parseApprovalMode } from './approval-card.ts';
import type { Message, ToolCall } from './llm/types.ts';
import { SettingsStore, tenantEnvironment, type AgentSettings, type Tenant } from './settings.ts';
import { UsageLog, usageLine } from './usage.ts';
import { AdminSessions, LoginLimiter, adminLogin, operatorKeyMatches, verifyUser } from './identity.ts';
import { AnthropicClient } from './llm/anthropic.ts';
import { GeminiClient } from './llm/gemini.ts';
import { OpenRouterClient } from './llm/openrouter.ts';
import type { LlmClient } from './llm/types.ts';
import { SessionStore, type Session } from './session.ts';
import { assertSafeTenant, systemResolver, type HostResolver } from './tenant-guard.ts';
import { DailyMessageCounter } from './daily-limit.ts';
import { MAX_LOGO_BYTES, VARIANTS, isVariant, type Branding } from './branding.ts';

export interface HttpDeps {
  settings: SettingsStore;
  sessions: SessionStore;
  adminSessions: AdminSessions;
  limiter: LoginLimiter;
  /** Operator key (CODEASE_MCP_OPERATOR_KEY): enables the operator login that may edit the global settings. */
  operatorKey?: string;
  makeLlm?: (a: AgentSettings) => LlmClient;
  fetchImpl?: typeof fetch;
  publicDir: string;
  /** System prompt in the user's language: `locale` decides the answer language, `culture` is the raw CodEase culture. */
  systemPrompt: (locale: Locale, culture: string | null) => string;
  /** Persistent directory, independent of sessions, for the write audit log and push records (the session directory when absent). */
  persistentDir?: string;
  /** Logos the operator uploaded in /admin (served at /branding/logo-light and /branding/logo-dark); without it uploads answer 501. */
  branding?: Branding;
  /** Fake platform/writer for tests; a real CodEase connection is opened when absent. */
  openPlatform?: Dependencies['openPlatform'];
  openWriter?: Dependencies['openWriter'];
  /** DNS resolver for the tenant network guard (tests inject a fake); the system resolver when absent. */
  resolveHost?: HostResolver;
  /** Clock for the daily message limit (tests). */
  now?: () => number;
}

/** The chat's tools: exactly the shared core tools that the stdio server registers (`buildServer`), plus CHAT_ONLY_TOOLS (none today). */
export function chatToolCollector(deps: Dependencies = {}): ToolCollector {
  return buildServer(deps, new ToolCollector());
}

/** A tenant matched for one request: the concrete site root with the write folders of the matching entry. */
interface MatchedTenant {
  tenant: Tenant;
  target: TenantAddress;
  /** Matched by an exact list entry (not a wildcard). */
  exact: boolean;
}

/** Tenant lookup against the current settings: the most specific list entry wins (exact host beats wildcard); no match → 403. */
export function matchTenant(settings: AgentSettings, root: unknown): MatchedTenant {
  const target = parseTenantAddress(root);

  if (!target) throw userError('chat.tenantNotEnabled', {}, 403);

  const best = bestTenantEntry(settings.tenants, target);

  if (best) return { tenant: { address: target.address, writeEnabled: best.entry.writeEnabled }, target, exact: best.exact };

  throw userError('chat.tenantNotEnabled', {}, 403);
}

/** CORS decision for /api/* (read from the current settings on every request): an origin matching `allowedOrigins` or a tenant entry (as an origin pattern). */
export function corsAllowed(settings: AgentSettings, origin: string): boolean {
  return originMatches([...settings.allowedOrigins, ...settings.tenants.map((k) => k.address)], origin);
}

/** The API key of the selected provider ('' = not configured). */
const providerKey = (a: AgentSettings): string => (a.provider === 'anthropic' ? a.anthropicApiKey : a.provider === 'gemini' ? a.geminiApiKey : a.openrouterApiKey);
const defaultLlm = (a: AgentSettings): LlmClient => {
  if (a.provider === 'anthropic') return new AnthropicClient({ key: a.anthropicApiKey, model: a.model, effort: a.anthropicEffort });
  if (a.provider === 'gemini') return new GeminiClient({ key: a.geminiApiKey, model: a.model });

  return new OpenRouterClient({ key: a.openrouterApiKey, model: a.model });
};

const APPROVAL_TIMEOUT_MS = 5 * 60_000;
const DETAILS_LIMIT = 1500;

/**
 * Sends a `confirm` event (what the assistant wants to run) and waits until the user answers through POST /api/confirm.
 * Resolves false on a refusal, after 5 minutes without an answer, or when the request is aborted (the user left).
 */
function askApproval(session: Session, call: ToolCall, write: (event: string, data: unknown) => void, signal: AbortSignal, locale: Locale): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const id = randomUUID();
    let timer: NodeJS.Timeout | undefined;
    const finish = (approved: boolean): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      session.pending.delete(id);
      resolve(approved);
    };
    const onAbort = (): void => finish(false);

    session.pending.set(id, finish);
    timer = setTimeout(() => finish(false), APPROVAL_TIMEOUT_MS);
    signal.addEventListener('abort', onAbort, { once: true });

    const card = approvalCard(call.name, call.input, locale, DETAILS_LIMIT);

    write('confirm', { id, sessionId: session.id, tool: call.name, title: card.title, lines: card.lines, details: card.raw });
  });
}

const BODY_LIMIT = 64 * 1024;
const COOKIE = 'ca_mcp_admin';
const OPERATOR_EDITABLE_FIELDS = new Set(['provider', 'openrouterApiKey', 'geminiApiKey', 'anthropicApiKey', 'anthropicEffort', 'model', 'tenants', 'allowedOrigins', 'tenantDailyMessageLimit', 'stepLimit', 'historyLimit', 'sessionMinutes']);
/** Files whose `'__CODEASE_I18N__'` placeholder is replaced by their message catalogs (all locales) when served. */
const I18N_FILES: Record<string, readonly string[]> = { '/widget.js': ['widget.'], '/admin/i18n.js': ['adminUi.'] };
const I18N_PLACEHOLDER = "'__CODEASE_I18N__'";

/** The raw CodEase culture sent by the widget / admin panel (`X-Codease-Culture`), or null. */
const requestCulture = (req: IncomingMessage): string | null => cultureOf(req.headers['x-codease-culture']);
/** The UI language of a request: its CodEase culture reduced by `resolveLocale` (English when absent or unsupported). */
const requestLocale = (req: IncomingMessage): Locale => resolveLocale(req.headers['x-codease-culture']);
const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export function createHttpServer(b: HttpDeps): Server {
  const collectors = new WeakMap<Session, ToolCollector>();

  const collectorFor = (session: Session): ToolCollector => {
    let t = collectors.get(session);

    if (!t) {
      t = chatToolCollector({ openPlatform: b.openPlatform, openWriter: b.openWriter });
      collectors.set(session, t);
    }

    return t;
  };

  const resolveHost = b.resolveHost ?? systemResolver;
  const daily = new DailyMessageCounter(b.now);
  const usageLog = b.persistentDir ? new UsageLog(join(b.persistentDir, 'usage.jsonl')) : null;

  /** Matches the tenant and runs the network guard; nothing is created and no request is sent to the tenant before this. */
  const admitTenant = async (settings: AgentSettings, root: unknown): Promise<MatchedTenant> => {
    const matched = matchTenant(settings, root);

    await assertSafeTenant(matched.target, matched.exact, resolveHost);

    return matched;
  };

  const cors = (req: IncomingMessage, res: ServerResponse): void => {
    res.setHeader('vary', 'Origin');

    const origin = req.headers.origin;

    if (!origin) return;

    let allowed = false;

    try {
      allowed = corsAllowed(b.settings.read(), origin);
    } catch {
      // no CORS when the settings cannot be read
    }

    if (!allowed) return;

    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('access-control-allow-headers', 'authorization, content-type, x-codease-root, x-codease-culture');
    res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
  };

  const chat = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const config = b.settings.read();
    const rootHeader = req.headers['x-codease-root'];

    if (typeof rootHeader !== 'string' || !rootHeader) throw userError('chat.rootHeaderRequired', {}, 400);

    const token = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))?.[1];

    if (!token) throw userError('chat.sessionRequired', {}, 401);

    const { tenant } = await admitTenant(config, rootHeader);
    const body = (await readBody(req)) as { text?: unknown; sessionId?: unknown; approvalMode?: unknown };
    const mode = parseApprovalMode(body.approvalMode);
    // The tenant must prove it is a real CodEase (getInfo with the user's token) before any session, directory or record exists.
    const user = await verifyUser(tenantEnvironment(tenant), token, b.fetchImpl);

    if (typeof body.text !== 'string' || !body.text.trim()) throw userError('chat.emptyMessage', {}, 400);
    if (!providerKey(config) || !config.model) throw userError('chat.notConfigured', {}, 503);
    if (!daily.take(tenant.address, config.tenantDailyMessageLimit)) throw userError('chat.dailyLimit', { limit: config.tenantDailyMessageLimit }, 429);

    let session: Session;

    if (typeof body.sessionId === 'string' && body.sessionId) {
      session = b.sessions.get(body.sessionId, tenant.address, user.id);
    } else {
      b.sessions.cleanup();
      session = b.sessions.create(tenant.address, user.id);
    }

    // No await between the check and the marking: two concurrent requests cannot take the same session.
    if (session.busy) throw userError('chat.busy', {}, 409);

    session.busy = true;

    const locale = requestLocale(req);
    const culture = requestCulture(req);
    const controller = new AbortController();
    const redact = (message: string): string => [token, config.openrouterApiKey, config.geminiApiKey, config.anthropicApiKey].reduce((s, x) => (x ? s.split(x).join('***') : s), message);
    const write = (event: string, data: unknown): void => {
      if (!res.writableEnded && !res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    res.on('close', () => {
      if (!res.writableFinished) controller.abort();
    });
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });

    const context: Context = { root: session.root, ...(b.persistentDir ? { persistent: b.persistentDir } : {}), environments: [tenantEnvironment(tenant)], token: () => token, user: user.name, tenant: tenant.address, knowledgePath: config.platformKnowledgePath, culture };
    let finalText = '';
    const turn = randomUUID();

    try {
      const newText = await agentTurn({
        llm: (b.makeLlm ?? defaultLlm)(config),
        system: `${b.systemPrompt(locale, culture)}\n\n## This session\n\nConnected CodEase environment: ${tenantEnvironment(tenant).name} (${tenant.address}). Signed in as ${user.name}. Writing is ${tenant.writeEnabled ? 'ON' : 'OFF (read-only)'}. These facts are already known: do not call list_environments or environment_capabilities unless the user asks about them, and pass this environment name to tools.${mode === 'full' ? ' FULL AUTOMATION is on: every change is approved automatically. Never ask the user for permission, confirmation or a choice, never say "shall I" / "do you want"; do the whole job in this turn and report what you did. Only activating, archiving or changing the test state of a version still needs the user to ask for it by name.' : ''}`,
        history: session.history,
        text: body.text,
        tools: collectorFor(session),
        context,
        stepLimit: config.stepLimit,
        historyLimit: config.historyLimit,
        locale,
        signal: controller.signal,
        usage: (u) => {
          try {
            usageLog?.add(turn, tenant.address, u);
          } catch (e) {
            logError('usage log', e); // counting must never stop the work
          }
        },
        approve: (call) => {
          if (!autoApproves(mode, call.name)) return askApproval(session, call, write, controller.signal, locale);

          return Promise.resolve(true);
        },
        event: (o: AgentEvent) => {
          if (o.type === 'done') finalText = o.text;
          else write(o.type, { text: o.text });
        },
      });

      session.history = trimHistory(newText, config.historyLimit * 2);
      session.busy = false;
      write('done', { text: finalText, sessionId: session.id });
    } catch (e) {
      session.busy = false;

      const partial = (e as { partialHistory?: Message[] }).partialHistory;

      // If tools ran before the abort (e.g. a write) the record is kept, so the model does not repeat the work when asked again.
      if (partial) session.history = trimHistory(partial, config.historyLimit * 2);

      if (!controller.signal.aborted) {
        if (!(e instanceof AppError)) logError('chat turn', e);

        write('error', { message: e instanceof AppError ? redact(localizedMessage(e, locale)) : t(locale, 'error.unexpected') });
      }
    } finally {
      session.busy = false;
      res.end();

      const spent = usageLog?.turn(turn);

      if (spent) process.stderr.write(`[usage] ${usageLine(spent)}\n`);
    }
  };

  type AdminSession = { tenant: string; name: string; operator: boolean };

  /** Answers a pending approval of the user's running turn (POST /api/confirm). Same identity checks as the chat. */
  const confirm = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const rootHeader = req.headers['x-codease-root'];

    if (typeof rootHeader !== 'string' || !rootHeader) throw userError('chat.rootHeaderRequired', {}, 400);

    const token = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))?.[1];

    if (!token) throw userError('chat.sessionRequired', {}, 401);

    const { tenant } = await admitTenant(b.settings.read(), rootHeader);
    const body = (await readBody(req)) as { sessionId?: unknown; id?: unknown; approve?: unknown };
    const user = await verifyUser(tenantEnvironment(tenant), token, b.fetchImpl);

    if (typeof body.sessionId !== 'string' || typeof body.id !== 'string' || typeof body.approve !== 'boolean') throw userError('chat.confirmInvalid', {}, 400);

    const session = b.sessions.get(body.sessionId, tenant.address, user.id);
    const resolve = session.pending.get(body.id);

    if (!resolve) throw userError('chat.confirmNotFound', {}, 404);

    session.pending.delete(body.id);
    resolve(body.approve);

    return writeJson(res, 200, { ok: true });
  };

  const adminCookie = (req: IncomingMessage): AdminSession | null => {
    const raw = /(?:^|;\s*)ca_mcp_admin=([^;]+)/.exec(String(req.headers.cookie ?? ''))?.[1] ?? null;
    const session = b.adminSessions.validate(raw);

    if (!session) return null;
    // The operator session lasts only while the operator key is configured.
    if (session.operator) return b.operatorKey ? session : null;

    // A tenant administrator's cookie stops counting once the tenant is no longer covered by the list (exact or pattern).
    const target = parseTenantAddress(session.tenant);

    return target && bestTenantEntry(b.settings.read().tenants, target) ? session : null;
  };

  const requireAdmin = (req: IncomingMessage): AdminSession => {
    const o = adminCookie(req);

    if (!o) throw userError('admin.loginRequired', {}, 401);

    return o;
  };

  /** What a tenant administrator sees and may edit: only whether the assistant may write in their own tenant. */
  const tenantView = (tenant: string): { scope: 'tenant'; tenant: string; writeEnabled: boolean } => {
    const target = parseTenantAddress(tenant);
    const best = target ? bestTenantEntry(b.settings.read().tenants, target) : null;

    return { scope: 'tenant', tenant, writeEnabled: best?.entry.writeEnabled ?? false };
  };

  const adminApi = async (req: IncomingMessage, res: ServerResponse, path: string): Promise<void> => {
    const method = req.method ?? 'GET';

    if (method !== 'GET') checkSameOrigin(req);

    if (path === '/admin/api/login' && method === 'POST') {
      const ip = req.socket.remoteAddress ?? '?';

      if (b.limiter.isBlocked(ip)) {
        return writeJson(res, 429, { message: t(requestLocale(req), 'admin.tooManyAttempts') }, { 'retry-after': String(b.limiter.retryAfterSeconds(ip)) });
      }

      // The attempt is counted before any await (parallel requests cannot skip the check); it is undone on success.
      b.limiter.recordFailure(ip);

      const g = (await readBody(req)) as { root?: unknown; email?: unknown; password?: unknown };

      if (typeof g.email !== 'string' || !g.email.trim() || typeof g.password !== 'string' || !g.password) throw userError('admin.credentialsRequired', {}, 400);

      const settings = b.settings.read();
      const only = settings.tenants.length === 1 && parseTenantAddress(settings.tenants[0].address) ? settings.tenants[0].address : null;

      if (g.root === undefined && !only) throw userError('admin.rootRequired', {}, 400);

      // Only listed tenants (exact or pattern) may log in as tenant administrators.
      const { tenant } = await admitTenant(settings, g.root === undefined ? only : g.root);
      const result = await adminLogin(tenantEnvironment(tenant), g.email.trim(), g.password, b.fetchImpl);

      b.limiter.reset(ip);

      return writeJson(res, 200, { name: result.name }, { 'set-cookie': cookieHeader(req, b.adminSessions.issue({ tenant: tenant.address, name: result.name }), 8 * 3600) });
    }

    if (path === '/admin/api/operator-login' && method === 'POST') {
      const ip = req.socket.remoteAddress ?? '?';

      if (b.limiter.isBlocked(ip)) {
        return writeJson(res, 429, { message: t(requestLocale(req), 'admin.tooManyAttempts') }, { 'retry-after': String(b.limiter.retryAfterSeconds(ip)) });
      }

      b.limiter.recordFailure(ip);

      const g = (await readBody(req)) as { key?: unknown };

      if (!b.operatorKey) throw userError('admin.operatorDisabled', {}, 403);
      if (typeof g.key !== 'string' || !g.key || !operatorKeyMatches(b.operatorKey, g.key)) throw userError('admin.operatorKeyInvalid', {}, 401);

      b.limiter.reset(ip);

      return writeJson(res, 200, { name: 'operator' }, { 'set-cookie': cookieHeader(req, b.adminSessions.issue({ tenant: '', name: 'operator', operator: true }), 8 * 3600) });
    }

    if (path === '/admin/api/logout' && method === 'POST') return writeJson(res, 200, { ok: true }, { 'set-cookie': cookieHeader(req, '', 0) });
    if (path === '/admin/api/me' && method === 'GET') {
      const o = requireAdmin(req);

      return writeJson(res, 200, { name: o.name, tenant: o.tenant, operator: o.operator });
    }

    if (path === '/admin/api/branding' && method === 'GET') {
      requireAdmin(req);

      return writeJson(res, 200, Object.fromEntries(VARIANTS.map((v) => [v, { custom: b.branding?.isCustom(v) ?? false }])));
    }

    const logo = /^\/admin\/api\/branding\/([\w-]+)$/.exec(path);

    if (logo && (method === 'PUT' || method === 'DELETE')) {
      const o = requireAdmin(req);

      if (!o.operator) throw userError('admin.operatorOnly', {}, 403);
      if (!isVariant(logo[1])) throw userError('error.notFound', {}, 404);
      if (!b.branding) throw userError('admin.brandingUnavailable', {}, 501);

      if (method === 'DELETE') b.branding.reset(logo[1]);
      else if (!b.branding.save(logo[1], await readRaw(req, MAX_LOGO_BYTES))) throw userError('admin.logoInvalid', {}, 400);

      return writeJson(res, 200, { custom: b.branding.isCustom(logo[1]) });
    }

    if (path === '/admin/api/usage' && method === 'GET') {
      const o = requireAdmin(req);

      if (!o.operator) throw userError('admin.operatorOnly', {}, 403);

      return writeJson(res, 200, usageLog?.report() ?? { days: [], turns: [] });
    }

    if (path === '/admin/api/settings' && method === 'GET') {
      const o = requireAdmin(req);

      return writeJson(res, 200, o.operator ? { scope: 'operator', ...b.settings.masked() } : tenantView(o.tenant));
    }

    if (path === '/admin/api/settings' && method === 'PUT') {
      const o = requireAdmin(req);
      const g = (await readBody(req)) as Record<string, unknown>;

      if (typeof g !== 'object' || g === null || Array.isArray(g)) throw userError('admin.settingsMustBeObject', {}, 400);

      if (!o.operator) {
        // A tenant administrator changes only whether the assistant may write in their own tenant: anything else needs the operator.
        if (Object.keys(g).some((k) => k !== 'writeEnabled')) throw userError('admin.operatorOnly', {}, 403);
        if (typeof g.writeEnabled !== 'boolean') throw userError('settings.mustBeBoolean', { field: msg('field.writeEnabled') }, 400);

        // The entry is written as an exact entry for this tenant, so a wildcard entry shared with other tenants stays untouched.
        const current = b.settings.read();
        const rest = current.tenants.filter((k) => k.address !== o.tenant);

        b.settings.write({ tenants: [...rest, { address: o.tenant, writeEnabled: g.writeEnabled }] });

        return writeJson(res, 200, tenantView(o.tenant));
      }

      // The work root and the platform knowledge path belong to the server operator's file system; the panel cannot change them.
      const allowed = Object.fromEntries(Object.entries(g).filter(([k]) => OPERATOR_EDITABLE_FIELDS.has(k)));

      b.settings.write(allowed as Partial<AgentSettings>);

      return writeJson(res, 200, { scope: 'operator', ...b.settings.masked() });
    }

    throw userError('error.notFound', {}, 404);
  };

  const serveLogo = (res: ServerResponse, path: string): boolean => {
    const name = /^\/branding\/([\w-]+)$/.exec(path)?.[1];
    const image = name && isVariant(name) ? b.branding?.read(name) : null;

    if (!image) return false;

    res.writeHead(200, {
      'content-type': image.type,
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      'cross-origin-resource-policy': 'cross-origin',
    });
    res.end(image.body);

    return true;
  };

  const serveStatic = (res: ServerResponse, path: string): boolean => {
    if (serveLogo(res, path)) return true;

    const i18nPrefixes = I18N_FILES[path];
    let target: string | null = null;
    const adminDir = resolve(b.publicDir, 'admin');

    if (path === '/widget.js') target = resolve(b.publicDir, 'widget.js');
    else if (path === '/mark3d.js') target = resolve(b.publicDir, 'mark3d.js');
    else if (path === '/admin/') target = join(adminDir, 'index.html');
    else if (path.startsWith('/admin/')) {
      let decoded: string;

      try {
        decoded = decodeURIComponent(path.slice('/admin/'.length));
      } catch {
        return false;
      }

      if (decoded.includes('\0') || decoded.split(/[\\/]/).includes('..')) return false;

      target = resolve(adminDir, decoded);

      if (!target.startsWith(adminDir + sep)) return false;
    }

    if (!target || !existsSync(target) || !statSync(target).isFile()) return false;

    res.writeHead(200, { 'content-type': CONTENT_TYPES[extname(target)] ?? 'application/octet-stream', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', ...(path === '/mark3d.js' ? { 'access-control-allow-origin': '*' } : {}), ...(path.startsWith('/admin') ? { 'x-frame-options': 'DENY' } : {}) });
    res.end(i18nPrefixes ? withCatalogs(readFileSync(target, 'utf8'), i18nPrefixes) : readFileSync(target));

    return true;
  };

  return createServer((req, res) => {
    let path: string;

    try {
      path = new URL(req.url ?? '/', 'http://local').pathname;
    } catch {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8', connection: 'close' });

      return void res.end(JSON.stringify({ message: t(requestLocale(req), 'error.badRequestTarget') }));
    }

    res.setHeader('x-content-type-options', 'nosniff');

    const workItem = async (): Promise<void> => {
      if (path.startsWith('/api/')) {
        cors(req, res);

        if (req.method === 'OPTIONS') {
          res.writeHead(204);

          return void res.end();
        }

        if (path === '/api/config' && req.method === 'GET') {
          const a = b.settings.read();
          const ready = Boolean(providerKey(a) && a.model);

          return writeJson(res, 200, { ready, model: ready ? a.model : null, locale: requestLocale(req) });
        }

        if (path === '/api/chat' && req.method === 'POST') return chat(req, res);
        if (path === '/api/confirm' && req.method === 'POST') return confirm(req, res);

        throw userError('error.notFound', {}, 404);
      }

      if (path.startsWith('/admin/api/')) return adminApi(req, res, path);

      if (path === '/admin' && (req.method === 'GET' || req.method === 'HEAD')) {
        res.writeHead(308, { location: '/admin/' });

        return void res.end();
      }

      if (req.method === 'GET' && serveStatic(res, path)) return;

      throw userError('error.notFound', {}, 404);
    };

    workItem().catch((e: unknown) => {
      if (!(e instanceof AppError)) logError(`${req.method} ${path}`, e);
      if (res.headersSent) return void res.end();

      const state = e instanceof AppError ? e.status : 500;

      writeJson(res, state, { message: e instanceof AppError ? localizedMessage(e, requestLocale(req)) : t(requestLocale(req), 'error.unexpected') }, state === 413 ? { connection: 'close' } : {});
    });
  });
}

function writeJson(res: ServerResponse, state: number, data: unknown, extra: Record<string, string> = {}): void {
  res.writeHead(state, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra });
  res.end(JSON.stringify(data));
}

function cookieHeader(req: IncomingMessage, value: string, seconds: number): string {
  const https = req.headers['x-forwarded-proto'] === 'https' || (req.socket as TLSSocket).encrypted === true;

  return `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/admin; Max-Age=${seconds}${https ? '; Secure' : ''}`;
}

/** On state-changing admin requests an Origin, when present, must equal the server's own host (against cross-site request forgery). */
function checkSameOrigin(req: IncomingMessage): void {
  const origin = req.headers.origin;

  if (!origin) return;

  let host: string | null = null;

  try {
    host = new URL(origin).host;
  } catch {
    // an invalid origin is rejected below
  }

  if (host !== req.headers.host) throw userError('error.crossOrigin', {}, 403);
}

/** The raw request body (an uploaded image); past the limit the request is refused. */
async function readRaw(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req as AsyncIterable<Buffer>) {
    total += chunk.length;

    if (total > limit * 2) req.destroy();
    else if (total <= limit) chunks.push(chunk);
  }

  if (total > limit) throw userError('error.bodyTooLarge', {}, 413);

  return Buffer.concat(chunks);
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req as AsyncIterable<Buffer>) {
    total += chunk.length;

    // Past the limit, a bounded amount is still read (so a response can be written) but not kept.
    if (total > BODY_LIMIT * 16) req.destroy();
    else if (total <= BODY_LIMIT) chunks.push(chunk);
  }

  if (total > BODY_LIMIT) throw userError('error.bodyTooLarge', {}, 413);

  const text = Buffer.concat(chunks).toString('utf8');

  if (!text.trim()) return {};

  try {
    return JSON.parse(text);
  } catch {
    throw userError('error.bodyInvalidJson', {}, 400);
  }
}

/** No stack trace and no request content; only the context and the first line. */
function logError(context: string, e: unknown): void {
  process.stderr.write(`[agent] ${context}: ${String((e as Error)?.message ?? e).split('\n')[0]}\n`);
}

/** Fills the `'__CODEASE_I18N__'` placeholder of a served script with `{ locale: { key-without-prefix: text } }` for every locale. */
function withCatalogs(source: string, prefixes: readonly string[]): string {
  const catalogs = Object.fromEntries(
    LOCALES.map((locale) => [locale, Object.fromEntries(Object.entries(messagesFor(locale, prefixes)).map(([key, text]) => [key.slice(key.indexOf('.') + 1), text]))]),
  );

  return source.replace(I18N_PLACEHOLDER, JSON.stringify(catalogs));
}
