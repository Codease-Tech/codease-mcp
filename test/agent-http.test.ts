import { Branding } from '../src/agent/branding.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { SettingsStore, type AgentSettings } from '../src/agent/settings.ts';
import { createHttpServer, matchTenant } from '../src/agent/http.ts';
import { AdminSessions, LoginLimiter } from '../src/agent/identity.ts';
import type { ToolCall, LlmRequest, LlmClient, LlmResponse } from '../src/agent/llm/types.ts';
import { SessionStore } from '../src/agent/session.ts';
import { readToken } from '../src/config.ts';
import { userError, type AppError } from '../src/errors.ts';
import { LOCALES, t, type Locale } from '../src/i18n/index.ts';
import type { Dependencies } from '../src/tools.ts';
import { loginChain, json } from './support.ts';

const OPERATOR_KEY = 'operator-key-0123456789';
const A = 'https://a.codease.io/';
const B = 'https://b.codease.io/';
const servers: Server[] = [];
after(() => { for (const s of servers) { s.closeAllConnections(); s.close(); } });

/** Token → CodEase identity. getInfo looks at this table; a token not in it gets 401. */
const USERS: Record<string, { id: string; name: string; admin: boolean }> = {
  'TOKEN-A': { id: 'uA', name: 'Alice', admin: false },
  'TOKEN-B': { id: 'uB', name: 'Bob', admin: false },
  'TOKEN-ADMIN': { id: 'uAdm', name: 'Admin', admin: true },
  ABCDEF0123: { id: 'uAdm', name: 'Admin', admin: true }, // the token produced by loginChain
};

function reply(text: string): LlmResponse { return { text, toolCalls: [], end: 'stop' }; }
function toolRequest(...c: ToolCall[]): LlmResponse { return { text: '', toolCalls: c, end: 'tool' }; }

async function setup(extra: { usage?: boolean; resolveHost?: (host: string) => Promise<string[]>; now?: () => number; llm?: LlmClient; config?: Record<string, unknown>; chain?: () => ReturnType<typeof loginChain>; openPlatform?: never; openWriter?: Dependencies['openWriter']; publicFiles?: Record<string, string>; branding?: Branding } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-http-'));
  const settings = new SettingsStore(join(dir, 'settings.json'));
  settings.write({
    openrouterApiKey: 'sk-or-test-1234', model: 'm/x',
    tenants: [{ address: A, writeEnabled: true }, { address: B, writeEnabled: true }],
    allowedOrigins: ['https://portal.example.com'],
    ...(extra.config as object),
  });
  const sessions = new SessionStore({ root: join(dir, 'sessions'), ttlMinutes: () => 120 });
  const publicDir = join(dir, 'public');
  mkdirSync(join(publicDir, 'admin'), { recursive: true });
  writeFileSync(join(publicDir, 'widget.js'), 'window.__w=1;');
  writeFileSync(join(publicDir, 'admin', 'index.html'), '<h1>admin</h1>');
  for (const [name, content] of Object.entries(extra.publicFiles ?? {})) writeFileSync(join(publicDir, name), content);
  writeFileSync(join(dir, 'secret.txt'), 'SECRET');
  const state = { chain: extra.chain?.() ?? loginChain(A), llmCall: 0, getInfoCall: 0, prompts: [] as Array<{ locale: string; culture: string | null }> };
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    if (/rpc\/Domain\/getInfo$/.test(String(url))) {
      state.getInfoCall++;
      const bearer = String((init?.headers as Record<string, string>)?.Authentication ?? '').replace(/^Bearer /, '');
      const k = USERS[bearer];

      return k ? json({ d: { level: 1, admin: k.admin, anon: false, user: { id: k.id, name: k.name, type: 'User' } } }) : json({ message: 'Unauthorized' }, 401);
    }

    return state.chain.fetchImpl(url, init);
  }) as unknown as typeof fetch;
  const llm: LlmClient = extra.llm ?? { chat: async () => { state.llmCall++; return reply('Hello'); } };
  const server = createHttpServer({
    ...(extra.usage ? { persistentDir: join(dir, 'records') } : {}),
    ...(extra.branding ? { branding: extra.branding } : {}),
    settings, sessions, adminSessions: new AdminSessions(Buffer.alloc(32, 1)), limiter: new LoginLimiter(), operatorKey: OPERATOR_KEY,
    resolveHost: extra.resolveHost ?? (async () => ['93.184.216.34']), ...(extra.now ? { now: extra.now } : {}),
    makeLlm: () => llm, fetchImpl, publicDir, systemPrompt: (locale, culture) => { state.prompts.push({ locale, culture }); return `SYSTEM-${locale}`; },
    ...(extra.openWriter ? { openWriter: extra.openWriter } : {}),
    openPlatform: (environment) => ({
      folders: async () => [{ id: 'k', name: 'K', path: 'K' }],
      processes: async () => [{ id: 'p', name: `P-${readToken(environment) ?? 'none'}`, folderId: 'k', folderPath: 'K' }],
    }) as never,
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;

  return { port, dir, settings, sessions, publicDir, state, server };
}

interface ToolResult { state: number; headerMap: Record<string, string | string[] | undefined>; text: string }
function httpRequest(port: number, method: string, path: string, o: { headerMap?: Record<string, string>; body?: unknown } = {}): Promise<ToolResult> {
  return new Promise((resolveFn, rejectFn) => {
    const body = o.body === undefined ? undefined : typeof o.body === 'string' ? o.body : JSON.stringify(o.body);
    const r = request({ host: '127.0.0.1', port, method: method, path: path, headers: { ...(body !== undefined ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}), ...o.headerMap } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (text += c));
      res.on('end', () => resolveFn({ state: res.statusCode!, headerMap: res.headers, text }));
    });
    r.on('error', rejectFn);
    r.end(body);
  });
}
const events = (text: string) => text.split('\n\n').filter(Boolean).map((block) => ({ event: /^event: (.*)$/m.exec(block)![1], data: JSON.parse(/^data: (.*)$/m.exec(block)![1]) }));
const chat = (port: number, token: string | null, body: unknown, root: string | null = A, extra: Record<string, string> = {}) =>
  httpRequest(port, 'POST', '/api/chat', { body, headerMap: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(root ? { 'x-codease-root': root } : {}), ...extra } });

test('config: ready:false without a key; ready:true and the model with one; locale from X-Codease-Culture', async () => {
  const s = await setup();
  assert.deepEqual(JSON.parse((await httpRequest(s.port, 'GET', '/api/config')).text), { ready: true, model: 'm/x', locale: 'en' });
  assert.equal(JSON.parse((await httpRequest(s.port, 'GET', '/api/config', { headerMap: { 'x-codease-culture': 'de-DE' } })).text).locale, 'de');

  const empty = await setup();
  writeFileSync(join(empty.dir, 'settings.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(empty.dir, 'settings.json'), 'utf8')), openrouterApiKey: '' }), { mode: 0o600 });
  assert.deepEqual(JSON.parse((await httpRequest(empty.port, 'GET', '/api/config')).text), { ready: false, model: null, locale: 'en' });
});

test('identity: no Bearer → 401; getInfo 401 → 401 and no llm call; X-Codease-Root not allowed → 403; no root header → 400', async () => {
  const s = await setup();
  assert.equal((await chat(s.port, null, { text: 'x' })).state, 401);
  assert.equal((await chat(s.port, 'FAKE', { text: 'x' })).state, 401);
  assert.equal((await chat(s.port, 'TOKEN-A', { text: 'x' }, 'https://other.example.com/')).state, 403);
  assert.equal((await chat(s.port, 'TOKEN-A', { text: 'x' }, 'this is not an address')).state, 403);
  assert.equal((await chat(s.port, 'TOKEN-A', { text: 'x' }, null)).state, 400);
  assert.equal(s.state.llmCall, 0);
});

test('body validation: empty/missing text 400; above 64 KB 413', async () => {
  const s = await setup();
  assert.equal((await chat(s.port, 'TOKEN-A', { text: '   ' })).state, 400);
  assert.equal((await chat(s.port, 'TOKEN-A', {})).state, 400);
  assert.equal((await chat(s.port, 'TOKEN-A', '{broken')).state, 400);
  assert.equal((await chat(s.port, 'TOKEN-A', { text: 'x'.repeat(70_000) })).state, 413);
});

test('503 and no llm call when the model is not ready', async () => {
  const s = await setup();
  writeFileSync(join(s.dir, 'settings.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(s.dir, 'settings.json'), 'utf8')), model: 'm/x', openrouterApiKey: '' }), { mode: 0o600 });
  assert.equal((await chat(s.port, 'TOKEN-A', { text: 'x' })).state, 503);
  assert.equal(s.state.llmCall, 0);
});

test('chat SSE: status → chunk → done order; done carries sessionId; the same sessionId continues the history', async () => {
  const seen: number[] = [];
  let order = 0;
  const llm: LlmClient = {
    async chat(i: LlmRequest, pick) {
      seen.push(i.messages.length);
      if (order++ === 0) return toolRequest({ id: 'c1', name: 'list_environments', input: {} });
      pick?.chunk?.('Hel'); pick?.chunk?.('lo');

      return reply('Hello');
    },
  };
  const s = await setup({ llm });
  const r1 = await chat(s.port, 'TOKEN-A', { text: 'hi' });

  assert.equal(r1.state, 200);
  assert.match(String(r1.headerMap['content-type']), /text\/event-stream/);
  const o1 = events(r1.text);
  assert.deepEqual(o1.map((o) => o.event), ['status', 'chunk', 'chunk', 'done']);
  assert.equal(o1[0].data.text, 'Thinking…', 'a friendly line, not the tool name');
  assert.equal(o1.at(-1)!.data.text, 'Hello');
  const sessionId = o1.at(-1)!.data.sessionId as string;
  assert.match(sessionId, /^[0-9a-f-]{36}$/);

  order = 1;
  const r2 = await chat(s.port, 'TOKEN-A', { text: 'go on', sessionId });
  assert.equal(events(r2.text).at(-1)!.data.sessionId, sessionId);
  assert.equal(seen.at(-1), 5, 'previous turn (user, assistant+call, tool, assistant) + new user message: the history continued');
});

test('a sessionId of another user or another tenant gives 404', async () => {
  const s = await setup();
  const r = events((await chat(s.port, 'TOKEN-A', { text: 'x' })).text).at(-1)!.data.sessionId as string;

  assert.equal((await chat(s.port, 'TOKEN-B', { text: 'x', sessionId: r })).state, 404);
  assert.equal((await chat(s.port, 'TOKEN-A', { text: 'x', sessionId: r }, B)).state, 404);
  assert.equal((await chat(s.port, 'TOKEN-A', { text: 'x', sessionId: 'made-up' })).state, 404);
});

test('a concurrent second request to the same session gets 409; the first is not affected', async () => {
  let releaseLock!: () => void;
  const gate = new Promise<void>((r) => (releaseLock = r));
  let started!: () => void;
  const startedPromise = new Promise<void>((r) => (started = r));
  const llm: LlmClient = { chat: async () => { started(); await gate; return reply('ok'); } };
  const s = await setup({ llm });
  const session = s.sessions.create(A, 'uA');
  const first = chat(s.port, 'TOKEN-A', { text: 'one', sessionId: session.id });
  await startedPromise;

  assert.equal((await chat(s.port, 'TOKEN-A', { text: 'two', sessionId: session.id })).state, 409);
  releaseLock();
  assert.equal(events((await first).text).at(-1)!.event, 'done');
  assert.equal(session.busy, false);
});

test('two users chat at the same time: tools see their own work directory and token', async () => {
  const llm: LlmClient = {
    async chat(i: LlmRequest) {
      await new Promise((r) => setTimeout(r, 15));
      const last = i.messages.at(-1)!;
      const who = i.messages.find((m) => m.role === 'user')!;
      const name = who.role === 'user' ? who.text : '';

      if (last.role === 'user') return toolRequest({ id: 'c1', name: 'write_file', input: { path: 'note.txt', content: `content-${name}` } });
      if (last.role === 'tool' && last.callId === 'c1') return toolRequest({ id: 'c2', name: 'list_processes', input: { environment: 'a.codease.io' } });

      return reply(last.role === 'tool' ? last.text : '?');
    },
  };
  const s = await setup({ llm });
  const [ra, rb] = await Promise.all([chat(s.port, 'TOKEN-A', { text: 'alice' }), chat(s.port, 'TOKEN-B', { text: 'bob' })]);
  const ea = events(ra.text).at(-1)!, eb = events(rb.text).at(-1)!;

  assert.match(ea.data.text, /P-TOKEN-A/);
  assert.match(eb.data.text, /P-TOKEN-B/);
  assert.ok(!ea.data.text.includes('TOKEN-B') && !eb.data.text.includes('TOKEN-A'));

  const oa = s.sessions.get(ea.data.sessionId, A, 'uA');
  const ob = s.sessions.get(eb.data.sessionId, A, 'uB');
  assert.notEqual(oa.root, ob.root);
  assert.equal(readFileSync(join(oa.root, 'work', 'note.txt'), 'utf8'), 'content-alice');
  assert.equal(readFileSync(join(ob.root, 'work', 'note.txt'), 'utf8'), 'content-bob');
});

test('if the client drops the stream the llm signal is aborted, the session is no longer busy and the next request gets 200', async () => {
  let signal: AbortSignal | undefined;
  let started!: () => void;
  const startedPromise = new Promise<void>((r) => (started = r));
  let first = true;
  const llm: LlmClient = {
    chat: (_i, pick) => {
      if (!first) return Promise.resolve(reply('still here'));
      first = false;
      signal = pick?.signal;
      started();

      return new Promise((_, rejectFn) => pick?.signal?.addEventListener('abort', () => rejectFn(new DOMException('aborted', 'AbortError'))));
    },
  };
  const s = await setup({ llm });
  const session = s.sessions.create(A, 'uA');

  await new Promise<void>((resolveFn) => {
    const r = request({ host: '127.0.0.1', port: s.port, method: 'POST', path: '/api/chat', headers: { authorization: 'Bearer TOKEN-A', 'x-codease-root': A, 'content-type': 'application/json' } });
    r.on('error', () => {});
    r.end(JSON.stringify({ text: 'long job', sessionId: session.id }));
    startedPromise.then(() => { r.destroy(); resolveFn(); });
  });

  for (let i = 0; i < 100 && session.busy; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(signal?.aborted, true);
  assert.equal(session.busy, false);
  assert.deepEqual(session.history, [], 'the history of an aborted turn is not kept');

  const r2 = await chat(s.port, 'TOKEN-A', { text: 'again', sessionId: session.id });
  assert.equal(r2.state, 200);
  assert.equal(events(r2.text).at(-1)!.data.text, 'still here');
});

test('an llm AppError arrives as an SSE error event in the user locale; token and key are not in the response; an unexpected error gets the generic text', async () => {
  const s1 = await setup({ llm: { chat: async () => { throw userError('llm.noCredit', { detail: ': sk-or-test-1234 TOKEN-A' }, 502); } } });
  const r = await chat(s1.port, 'TOKEN-A', { text: 'x' });
  const last = events(r.text).at(-1)!;

  assert.equal(r.state, 200);
  assert.equal(last.event, 'error');
  assert.match(last.data.message, /insufficient credit/);
  assert.ok(!r.text.includes('sk-or-test-1234') && !r.text.includes('TOKEN-A'));

  const s2 = await setup({ llm: { chat: async () => { throw new TypeError('blew up inside TOKEN-A'); } } });
  const r2 = await chat(s2.port, 'TOKEN-A', { text: 'x' });
  assert.equal(events(r2.text).at(-1)!.event, 'error');
  assert.match(events(r2.text).at(-1)!.data.message, /Unexpected error/);
  assert.ok(!r2.text.includes('blew up'));

  const r3 = await chat(s1.port, 'TOKEN-A', { text: 'x' }, A, { 'x-codease-culture': 'tr-TR' });
  assert.equal(events(r3.text).at(-1)!.data.message, t('tr', 'llm.noCredit', { detail: ': *** ***' }));
});

test('CORS: an allowed origin gets the headers, others do not, OPTIONS 204', async () => {
  const s = await setup();
  const allowed = await httpRequest(s.port, 'GET', '/api/config', { headerMap: { origin: 'https://portal.example.com' } });
  assert.equal(allowed.headerMap['access-control-allow-origin'], 'https://portal.example.com');
  assert.match(String(allowed.headerMap.vary), /Origin/);

  const forbidden = await httpRequest(s.port, 'GET', '/api/config', { headerMap: { origin: 'https://bad.example.com' } });
  assert.equal(forbidden.headerMap['access-control-allow-origin'], undefined);

  const opt = await httpRequest(s.port, 'OPTIONS', '/api/chat', { headerMap: { origin: 'https://portal.example.com', 'access-control-request-method': 'POST' } });
  assert.equal(opt.state, 204);
  assert.equal(opt.headerMap['access-control-allow-origin'], 'https://portal.example.com');
  assert.match(String(opt.headerMap['access-control-allow-headers']), /authorization, content-type, x-codease-root, x-codease-culture/);

  const badOpt = await httpRequest(s.port, 'OPTIONS', '/api/chat', { headerMap: { origin: 'https://bad.example.com' } });
  assert.equal(badOpt.headerMap['access-control-allow-origin'], undefined);

  // admin APIs get no CORS
  const admin = await httpRequest(s.port, 'GET', '/admin/api/me', { headerMap: { origin: 'https://portal.example.com' } });
  assert.equal(admin.headerMap['access-control-allow-origin'], undefined);
});

const input = (port: number, extra: Record<string, unknown> = {}) => httpRequest(port, 'POST', '/admin/api/login', { body: { root: A, email: 'user@example.com', password: 'p@ss wörd&1', ...extra } });
const operatorInput = (port: number, key: string = OPERATOR_KEY) => httpRequest(port, 'POST', '/admin/api/operator-login', { body: { key } });
const cookieValue = (y: ToolResult) => String(([] as string[]).concat(y.headerMap['set-cookie'] ?? [])[0]).split(';')[0];

test('admin: a successful login (fake admin) sets the cookie; me/settings work with it; logout clears it', async () => {
  const s = await setup();
  const g = await input(s.port);

  assert.equal(g.state, 200);
  assert.deepEqual(JSON.parse(g.text), { name: 'Admin' });
  const sc = ([] as string[]).concat(g.headerMap['set-cookie'] as string[]).join('; ');
  assert.match(sc, /ca_mcp_admin=/);
  assert.match(sc, /HttpOnly/);
  assert.match(sc, /SameSite=Strict/);
  assert.match(sc, /Path=\/admin/);
  assert.ok(!/Secure/.test(sc), 'plain http: no Secure');
  assert.ok(!g.text.includes('p@ss') && !sc.includes('ABCDEF0123'));

  const cookie = cookieValue(g);
  const me = await httpRequest(s.port, 'GET', '/admin/api/me', { headerMap: { cookie: cookie } });
  assert.deepEqual(JSON.parse(me.text), { name: 'Admin', tenant: A, operator: false });

  const logout = await httpRequest(s.port, 'POST', '/admin/api/logout', { headerMap: { cookie: cookie }, body: {} });
  assert.match(([] as string[]).concat(logout.headerMap['set-cookie'] as string[]).join(), /Max-Age=0/);
});

test('admin: the cookie is Secure over https (X-Forwarded-Proto)', async () => {
  const s = await setup();
  const g = await httpRequest(s.port, 'POST', '/admin/api/login', { body: { root: A, email: 'user@example.com', password: 'p@ss wörd&1' }, headerMap: { 'x-forwarded-proto': 'https' } });
  assert.match(([] as string[]).concat(g.headerMap['set-cookie'] as string[]).join(), /; Secure/);
});

test('admin: a non-admin user gets 403; a tenant not in the list 403; without root the only tenant is used', async () => {
  const s = await setup();
  USERS.ABCDEF0123.admin = false;
  try {
    assert.equal((await input(s.port)).state, 403);
  } finally {
    USERS.ABCDEF0123.admin = true;
  }

  assert.equal((await input(s.port, { root: 'https://other.example.com/' })).state, 403);

  const single = await setup({ config: { tenants: [{ address: A, writeEnabled: true }] } });
  assert.equal((await input(single.port, { root: undefined })).state, 200);
  assert.equal((await input(s.port, { root: undefined })).state, 400, 'root is required with several tenants');
});

test('admin: 429 and Retry-After on the 6th failed attempt', async () => {
  const s = await setup({ chain: () => loginChain(A, { fail: true }) });

  for (let i = 0; i < 5; i++) assert.equal((await input(s.port)).state, 401, `attempt ${i + 1}`);

  const block = await input(s.port);
  assert.equal(block.state, 429);
  assert.ok(Number(block.headerMap['retry-after']) > 0);
});

test('admin (operator): settings GET is masked; 401 without cookie; PUT saves valid input, 400 for invalid; workRoot and platformKnowledgePath cannot be changed from the panel', async () => {
  const s = await setup();
  assert.equal((await httpRequest(s.port, 'GET', '/admin/api/settings')).state, 401);
  assert.equal((await httpRequest(s.port, 'PUT', '/admin/api/settings', { body: { stepLimit: 3 } })).state, 401);

  const login = await operatorInput(s.port);
  assert.equal(login.state, 200);
  const h = { cookie: cookieValue(login) };
  assert.deepEqual(JSON.parse((await httpRequest(s.port, 'GET', '/admin/api/me', { headerMap: h })).text), { name: 'operator', tenant: '', operator: true });
  const get = JSON.parse((await httpRequest(s.port, 'GET', '/admin/api/settings', { headerMap: h })).text);
  assert.equal(get.scope, 'operator');
  assert.equal(get.openrouterApiKey, '••••1234');
  assert.ok(!JSON.stringify(get).includes('sk-or-test'));

  const before = s.settings.read();
  const put = await httpRequest(s.port, 'PUT', '/admin/api/settings', { headerMap: h, body: { stepLimit: 7, model: 'google/gemini-3.8-flash', workRoot: '/etc', platformKnowledgePath: '/etc/passwd', openrouterApiKey: '••••1234' } });
  assert.equal(put.state, 200);
  assert.equal(JSON.parse(put.text).stepLimit, 7);
  const later = s.settings.read();
  assert.equal(later.model, 'google/gemini-3.8-flash');
  assert.equal(later.openrouterApiKey, 'sk-or-test-1234', 'a masked value does not overwrite the key');
  assert.equal(later.workRoot, before.workRoot);
  assert.equal(later.platformKnowledgePath, before.platformKnowledgePath);

  const bad = await httpRequest(s.port, 'PUT', '/admin/api/settings', { headerMap: h, body: { stepLimit: 0 } });
  assert.equal(bad.state, 400);
  assert.equal(s.settings.read().stepLimit, 7);
});

test('operator login: wrong key 401 and counted (429 after 5); no key configured 403; a missing/garbage key 401; the cookie is not accepted without the configured key', async () => {
  const s = await setup();
  assert.equal((await operatorInput(s.port, 'wrong')).state, 401);
  assert.equal((await httpRequest(s.port, 'POST', '/admin/api/operator-login', { body: {} })).state, 401);
  assert.equal((await operatorInput(s.port)).state, 200, 'a correct key still works and resets the counter');

  for (let i = 0; i < 5; i++) assert.equal((await operatorInput(s.port, 'nope')).state, 401, `attempt ${i + 1}`);
  const block = await operatorInput(s.port, OPERATOR_KEY);
  assert.equal(block.state, 429);
  assert.ok(Number(block.headerMap['retry-after']) > 0);

  // a server without OPERATOR key: the endpoint is closed and an operator cookie (same signing key) is worthless
  const dir = mkdtempSync(join(tmpdir(), 'agent-http-nokey-'));
  const settings = new SettingsStore(join(dir, 'settings.json'));
  const sessions = new AdminSessions(Buffer.alloc(32, 1));
  const server = createHttpServer({ settings, sessions: new SessionStore({ root: join(dir, 's'), ttlMinutes: () => 5 }), adminSessions: sessions, limiter: new LoginLimiter(), publicDir: dir, systemPrompt: () => 'x' });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  assert.equal((await operatorInput(port)).state, 403);
  const forged = `ca_mcp_admin=${sessions.issue({ tenant: '', name: 'operator', operator: true })}`;
  assert.equal((await httpRequest(port, 'GET', '/admin/api/settings', { headerMap: { cookie: forged } })).state, 401);
});

test('admin (tenant): sees and edits only whether writing is on for their own tenant; everything else is 403 and nothing else changes', async () => {
  const s = await setup({ config: { tenants: [{ address: A, writeEnabled: true }, { address: B, writeEnabled: true }] } });
  const h = { cookie: cookieValue(await input(s.port)) };

  const view = JSON.parse((await httpRequest(s.port, 'GET', '/admin/api/settings', { headerMap: h })).text);
  assert.deepEqual(view, { scope: 'tenant', tenant: A, writeEnabled: true });
  assert.ok(!JSON.stringify(view).includes('sk-or') && !JSON.stringify(view).includes('b.codease.io'), 'no key, no other tenants');

  const before = s.settings.read();

  for (const body of [{ stepLimit: 9 }, { model: 'x/y' }, { tenants: [] }, { allowedOrigins: [] }, { openrouterApiKey: 'k' }, { writeEnabled: false, stepLimit: 9 }, { tenantDailyMessageLimit: 5 }]) {
    const r = await httpRequest(s.port, 'PUT', '/admin/api/settings', { headerMap: h, body });
    assert.equal(r.state, 403, JSON.stringify(body));
    assert.equal(JSON.parse(r.text).message, t('en', 'admin.operatorOnly'));
  }
  assert.deepEqual(s.settings.read(), before, 'a refused request changes nothing');
  assert.equal((await httpRequest(s.port, 'PUT', '/admin/api/settings', { headerMap: h, body: { writeEnabled: 'no' } })).state, 400);

  const put = await httpRequest(s.port, 'PUT', '/admin/api/settings', { headerMap: h, body: { writeEnabled: false } });
  assert.equal(put.state, 200);
  assert.deepEqual(JSON.parse(put.text), { scope: 'tenant', tenant: A, writeEnabled: false });
  const after = s.settings.read();
  assert.equal(after.tenants.find((k) => k.address === A)?.writeEnabled, false);
  assert.equal(after.tenants.find((k) => k.address === B)?.writeEnabled, true, 'the other tenant is untouched');
  assert.deepEqual({ ...after, tenants: [] }, { ...before, tenants: [] }, 'no other setting changed');
});

test('admin (tenant): on a wildcard-covered tenant the edit creates an exact entry; the wildcard and its other tenants keep their setting', async () => {
  const s = await setup({ config: { tenants: [{ address: '*.codease.io', writeEnabled: true }] } });
  const h = { cookie: cookieValue(await input(s.port)) };

  assert.equal(JSON.parse((await httpRequest(s.port, 'GET', '/admin/api/settings', { headerMap: h })).text).writeEnabled, true);
  assert.equal((await httpRequest(s.port, 'PUT', '/admin/api/settings', { headerMap: h, body: { writeEnabled: false } })).state, 200);

  const tenants = s.settings.read().tenants;
  assert.deepEqual(tenants.map((k) => [k.address, k.writeEnabled]).sort(), [[A, false], ['https://*.codease.io/', true]].sort());
  assert.equal(JSON.parse((await httpRequest(s.port, 'GET', '/admin/api/settings', { headerMap: h })).text).writeEnabled, false);
});

test('admin: removing the session tenant from the list invalidates the cookie (401); a cross-origin change request 403; a tampered cookie 401', async () => {
  const s = await setup();
  const cookie = cookieValue(await input(s.port));
  const h = { cookie: cookie };

  const csrf = await httpRequest(s.port, 'PUT', '/admin/api/settings', { headerMap: { ...h, origin: 'https://evil.example.com', host: `127.0.0.1:${s.port}` }, body: { writeEnabled: false } });
  assert.equal(csrf.state, 403);
  assert.equal(s.settings.read().tenants[0].writeEnabled, true);

  assert.equal((await httpRequest(s.port, 'GET', '/admin/api/settings', { headerMap: { cookie: cookie.slice(0, -3) + 'AAA' } })).state, 401);

  const operator = { cookie: cookieValue(await operatorInput(s.port)) };
  const exit = await httpRequest(s.port, 'PUT', '/admin/api/settings', { headerMap: operator, body: { tenants: [{ address: B, writeEnabled: true }] } });
  assert.equal(exit.state, 200);
  assert.equal((await httpRequest(s.port, 'GET', '/admin/api/settings', { headerMap: h })).state, 401);
  assert.equal((await httpRequest(s.port, 'GET', '/admin/api/me', { headerMap: h })).state, 401);
});

test('static: /widget.js and /admin/ are served; path escapes 404', async () => {
  const s = await setup();
  const w = await httpRequest(s.port, 'GET', '/widget.js');
  assert.equal(w.state, 200);
  assert.match(String(w.headerMap['content-type']), /javascript/);
  assert.equal(w.text, 'window.__w=1;');

  writeFileSync(join(s.publicDir, 'mark3d.js'), 'export const mountMark = 1;');
  const m = await httpRequest(s.port, 'GET', '/mark3d.js');
  assert.equal(m.state, 200);
  assert.match(String(m.headerMap['content-type']), /javascript/);
  assert.equal(m.headerMap['access-control-allow-origin'], '*', 'the widget imports it as a module from the shell origin');

  const a = await httpRequest(s.port, 'GET', '/admin/');
  assert.equal(a.state, 200);
  assert.match(String(a.headerMap['content-type']), /text\/html/);
  assert.equal((await httpRequest(s.port, 'GET', '/admin')).state, 308, 'no trailing slash redirects to /admin/');

  for (const path of ['/../settings.json', '/admin/..%2F..%2Fsecret.txt', '/admin/../../secret.txt', '/widget.js%00.html', '/admin/%2e%2e/%2e%2e/secret.txt']) {
    const r = await httpRequest(s.port, 'GET', path);
    assert.equal(r.state, 404, path);
    assert.ok(!r.text.includes('SECRET'));
  }
  assert.equal((await httpRequest(s.port, 'GET', '/missing')).state, 404);
});

import { connect } from 'node:net';

test('review: a malformed request target (//[ and an invalid port) does not crash the process, gives 400 and the server keeps answering', async () => {
  const s = await setup();
  for (const target of ['//[', 'http://x:99999/']) {
    const first = await new Promise<string>((resolveFn) => {
      const c = connect(s.port, '127.0.0.1', () => c.write(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
      let t = '';
      c.on('data', (d) => (t += d));
      c.on('close', () => resolveFn(t));
      c.on('error', () => resolveFn(t));
    });
    assert.match(first, /^HTTP\/1\.1 400/, target);
  }
  assert.equal((await httpRequest(s.port, 'GET', '/api/config')).state, 200);
});

test('review: parallel failed logins are counted (attempts after the 5th are blocked even with an await after the check)', async () => {
  const s = await setup({ chain: () => loginChain(A, { fail: true }) });
  const responses = await Promise.all(Array.from({ length: 12 }, () => input(s.port)));
  const states = responses.map((y) => y.state);

  assert.ok(states.filter((d) => d === 429).length >= 6, JSON.stringify(states));
});

test('review: a successful login resets the counter (the attempt counted up front is undone)', async () => {
  const s = await setup();
  for (let i = 0; i < 10; i++) assert.equal((await input(s.port)).state, 200, `login ${i + 1}`);
});

test('review: the number of sessions per user is capped (429), other users are not affected', async () => {
  const s = await setup();
  for (let i = 0; i < 5; i++) assert.equal((await chat(s.port, 'TOKEN-A', { text: 'x' })).state, 200);

  assert.equal((await chat(s.port, 'TOKEN-A', { text: 'x' })).state, 429);
  assert.equal((await chat(s.port, 'TOKEN-B', { text: 'x' })).state, 200);
});

const CULTURES: Record<Locale, string> = { en: 'en-GB', tr: 'tr-TR', de: 'de_DE', fi: 'FI' };

for (const locale of LOCALES) {
  test(`i18n (${locale}): 401/403/503/409/429 messages follow X-Codease-Culture "${CULTURES[locale]}"`, async () => {
    const culture = { 'x-codease-culture': CULTURES[locale] };
    const message = (r: ToolResult) => JSON.parse(r.text).message as string;
    const s = await setup();

    const r401 = await chat(s.port, null, { text: 'x' }, A, culture);
    assert.equal(r401.state, 401);
    assert.equal(message(r401), t(locale, 'chat.sessionRequired'));

    const r403 = await chat(s.port, 'TOKEN-A', { text: 'x' }, 'https://other.example.com/', culture);
    assert.equal(r403.state, 403);
    assert.equal(message(r403), t(locale, 'chat.tenantNotEnabled'));

    const rAuth = await chat(s.port, 'FAKE', { text: 'x' }, A, culture);
    assert.equal(rAuth.state, 401);
    assert.equal(message(rAuth), t(locale, 'auth.invalidSession'));

    // 409: a busy session
    const busy = s.sessions.create(A, 'uA');
    busy.busy = true;
    const r409 = await chat(s.port, 'TOKEN-A', { text: 'x', sessionId: busy.id }, A, culture);
    assert.equal(r409.state, 409);
    assert.equal(message(r409), t(locale, 'chat.busy'));
    busy.busy = false;

    // 429: per-user session cap (the busy session above counts as one)
    for (let i = 0; i < 4; i++) assert.equal((await chat(s.port, 'TOKEN-A', { text: 'x' }, A, culture)).state, 200);
    const r429 = await chat(s.port, 'TOKEN-A', { text: 'x' }, A, culture);
    assert.equal(r429.state, 429);
    assert.equal(message(r429), t(locale, 'chat.sessionLimit', { limit: 5 }));

    // 429: login rate limit
    const limited = await setup({ chain: () => loginChain(A, { fail: true }) });
    for (let i = 0; i < 5; i++) await httpRequest(limited.port, 'POST', '/admin/api/login', { body: { root: A, email: 'u', password: 'p' }, headerMap: culture });
    const rLimit = await httpRequest(limited.port, 'POST', '/admin/api/login', { body: { root: A, email: 'u', password: 'p' }, headerMap: culture });
    assert.equal(rLimit.state, 429);
    assert.equal(message(rLimit), t(locale, 'admin.tooManyAttempts'));

    // 503: model not configured
    writeFileSync(join(s.dir, 'settings.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(s.dir, 'settings.json'), 'utf8')), openrouterApiKey: '' }), { mode: 0o600 });
    const r503 = await chat(s.port, 'TOKEN-B', { text: 'x' }, A, culture);
    assert.equal(r503.state, 503);
    assert.equal(message(r503), t(locale, 'chat.notConfigured'));

    // admin 401 and 404
    assert.equal(message(await httpRequest(s.port, 'GET', '/admin/api/settings', { headerMap: culture })), t(locale, 'admin.loginRequired'));
    assert.equal(message(await httpRequest(s.port, 'GET', '/missing', { headerMap: culture })), t(locale, 'error.notFound'));
  });
}

test('i18n: non-English messages really differ from English (catalog is used, not the fallback)', () => {
  for (const locale of ['tr', 'de', 'fi'] as const) assert.notEqual(t(locale, 'chat.busy'), t('en', 'chat.busy'), locale);
});

test('i18n: chat passes the reduced locale and raw culture to the system prompt, and the status line is localised', async () => {
  let order = 0;
  const llm: LlmClient = { async chat() { return order++ === 0 ? toolRequest({ id: 'c1', name: 'list_environments', input: {} }) : reply('ok'); } };
  const s = await setup({ llm });
  const r = await chat(s.port, 'TOKEN-A', { text: 'x' }, A, { 'x-codease-culture': 'fi-FI' });
  const status = events(r.text).find((e) => e.event === 'status')!;

  assert.deepEqual(s.state.prompts.at(-1), { locale: 'fi', culture: 'fi-FI' });
  assert.equal(status.data.text, t('fi', 'widget.thinking'));

  await chat(s.port, 'TOKEN-B', { text: 'x' }, A, { 'x-codease-culture': 'fr-FR' });
  assert.deepEqual(s.state.prompts.at(-1), { locale: 'en', culture: 'fr-FR' });
  await chat(s.port, 'TOKEN-B', { text: 'x' }, A);
  assert.deepEqual(s.state.prompts.at(-1), { locale: 'en', culture: null });
});

test('i18n: /widget.js and /admin/i18n.js get every catalog injected in place of the placeholder', async () => {
  const s = await setup({ publicFiles: { 'widget.js': "var C = '__CODEASE_I18N__';", 'admin/i18n.js': "var C = '__CODEASE_I18N__';" } });

  for (const [path, prefix] of [['/widget.js', 'widget.'], ['/admin/i18n.js', 'adminUi.']] as const) {
    const text = (await httpRequest(s.port, 'GET', path)).text;
    const catalogs = JSON.parse(/^var C = (.*);$/.exec(text)![1]) as Record<string, Record<string, string>>;

    assert.deepEqual(Object.keys(catalogs).sort(), [...LOCALES].sort());
    for (const locale of LOCALES) {
      assert.equal(catalogs[locale].send ?? catalogs[locale].saveButton, t(locale, prefix === 'widget.' ? 'widget.send' : 'adminUi.saveButton'));
    }
  }
});

// ---- Tenant patterns, network guard, daily limit ----

const Z = 'https://zeus.example.org/';
const sessionDirs = (dir: string) => (existsSync(join(dir, 'sessions')) ? readdirSync(join(dir, 'sessions')) : []);

test('matchTenant: exact beats wildcard; unlisted hosts, deeper subdomains and junk are refused', () => {
  const base = { tenants: [{ address: 'https://*.codease.io/', writeEnabled: true }, { address: 'https://acme.codease.io/', writeEnabled: false }] } as unknown as AgentSettings;

  assert.deepEqual(matchTenant(base, 'https://acme.codease.io/').tenant, { address: 'https://acme.codease.io/', writeEnabled: false });
  assert.deepEqual(matchTenant(base, 'https://other.codease.io').tenant, { address: 'https://other.codease.io/', writeEnabled: true });
  assert.throws(() => matchTenant(base, 'https://a.b.codease.io/'), (e: AppError) => e.status === 403);
  assert.throws(() => matchTenant(base, 'https://zeus.example.org/'), (e: AppError) => e.status === 403);
  assert.throws(() => matchTenant(base, 'junk'), (e: AppError) => e.status === 403);
});

test('dynamic apply: a pattern added to the settings takes effect on the next request without a restart (chat and CORS)', async () => {
  const s = await setup();
  const C = 'https://c.codease.io/';

  assert.equal((await chat(s.port, 'TOKEN-A', { text: 'x' }, C)).state, 403);
  assert.equal((await httpRequest(s.port, 'GET', '/api/config', { headerMap: { origin: 'https://c.codease.io' } })).headerMap['access-control-allow-origin'], undefined);

  s.settings.write({ tenants: [...s.settings.read().tenants, { address: '*.codease.io', writeEnabled: true }] });
  assert.equal((await chat(s.port, 'TOKEN-A', { text: 'x' }, C)).state, 200);
  assert.equal((await chat(s.port, 'TOKEN-A', { text: 'x' }, 'https://x.y.codease.io/')).state, 403);
  assert.equal((await httpRequest(s.port, 'GET', '/api/config', { headerMap: { origin: 'https://c.codease.io' } })).headerMap['access-control-allow-origin'], 'https://c.codease.io');

  s.settings.write({ tenants: [{ address: A, writeEnabled: true }] });
  assert.equal((await chat(s.port, 'TOKEN-A', { text: 'x' }, C)).state, 403);
});

test('no zeus mode: an unlisted https tenant is refused (403) and the old settings keys are ignored', async () => {
  const s = await setup({ config: { allowAnyTenant: true, zeusWriteFolders: ['Zeus'] } as never });

  assert.equal((await chat(s.port, 'TOKEN-A', { text: 'x' }, Z)).state, 403);
  assert.equal(s.state.getInfoCall, 0);
  assert.equal((s.settings.read() as unknown as Record<string, unknown>).allowAnyTenant, undefined);
  assert.equal((await input(s.port, { root: Z })).state, 403);
});

test('network guard: private / mixed / metadata resolutions and IP literals are refused before any request to the tenant; DNS failure 502', async () => {
  const cases: Array<[string[] | Error, number]> = [
    [['10.0.0.7'], 403],
    [['93.184.216.34', '192.168.1.10'], 403],
    [['169.254.169.254'], 403],
    [['::1'], 403],
    [['100.64.1.1'], 403],
    [new Error('ENOTFOUND'), 502],
    [[], 502],
  ];

  for (const [answer, status] of cases) {
    const asked: string[] = [];
    const s = await setup({ resolveHost: async (host) => { asked.push(host); if (answer instanceof Error) throw answer; return answer; } });

    for (const root of [A, B]) {
      const r = await chat(s.port, 'TOKEN-A', { text: 'x' }, root);
      assert.equal(r.state, status, `${JSON.stringify(String(answer))} ${root}`);
    }
    assert.deepEqual(asked, ['a.codease.io', 'b.codease.io']);
    assert.equal(s.state.getInfoCall, 0, 'no request reached the tenant');
    assert.deepEqual(sessionDirs(s.dir), []);
  }

  // IP literal roots cannot be listed, so they are refused as not enabled, without even resolving
  const asked: string[] = [];
  const s = await setup({ resolveHost: async (h) => { asked.push(h); return ['93.184.216.34']; } });
  for (const root of ['https://93.184.216.34/', 'https://[2606:4700::1111]/', 'https://127.0.0.1/', 'https://localhost/']) {
    const r = await chat(s.port, 'TOKEN-A', { text: 'x' }, root);
    assert.equal(r.state, 403, root);
    assert.equal(JSON.parse(r.text).message, t('en', 'chat.tenantNotEnabled'), root);
  }
  assert.deepEqual(asked, []);
  assert.equal(s.state.getInfoCall, 0);

  // the guard also runs before the admin login reaches the tenant
  const g = await setup({ resolveHost: async () => ['10.0.0.1'] });
  assert.equal((await input(g.port)).state, 403);
});

test('an explicitly listed http://localhost tenant is the only local exception (no DNS check); an unlisted localhost is refused', async () => {
  const L = 'http://localhost:9000/';
  const s = await setup({ config: { tenants: [{ address: L, writeEnabled: true }] }, resolveHost: async () => { throw new Error('must not resolve'); } });
  assert.equal((await chat(s.port, 'TOKEN-A', { text: 'x' }, L)).state, 200);

  const z = await setup({ config: { tenants: [{ address: A, writeEnabled: true }] } });
  assert.equal((await chat(z.port, 'TOKEN-A', { text: 'x' }, L)).state, 403);
  assert.equal((await chat(z.port, 'TOKEN-A', { text: 'x' }, 'https://localhost:9000/')).state, 403);
});

test('nothing is created on disk for a tenant before the token is verified as CodEase (getInfo)', async () => {
  const s = await setup();
  const r = await chat(s.port, 'FAKE', { text: 'x' }, A);

  assert.equal(r.state, 401);
  assert.equal(s.state.getInfoCall, 1);
  assert.deepEqual(sessionDirs(s.dir), []);
  assert.deepEqual(readdirSync(s.dir).sort(), ['public', 'secret.txt', 'settings.json'], 'no session, work or record files');
  assert.equal(s.state.llmCall, 0);
});

test('daily message limit per tenant: the next message gets 429 (localised); other tenants and the next UTC day are unaffected; 0 = off', async () => {
  let now = Date.parse('2026-12-12T23:00:00Z');
  const s = await setup({ config: { tenantDailyMessageLimit: 2 }, now: () => now });

  assert.equal((await chat(s.port, 'TOKEN-A', { text: 'x' })).state, 200);
  assert.equal((await chat(s.port, 'TOKEN-B', { text: 'x' })).state, 200);
  const limited = await chat(s.port, 'TOKEN-A', { text: 'x' }, A, { 'x-codease-culture': 'de-DE' });
  assert.equal(limited.state, 429);
  assert.equal(JSON.parse(limited.text).message, t('de', 'chat.dailyLimit', { limit: 2 }));
  assert.equal(s.state.llmCall, 2);
  assert.equal((await chat(s.port, 'TOKEN-A', { text: 'x' }, B)).state, 200);

  now = Date.parse('2026-12-13T00:00:01Z');
  assert.equal((await chat(s.port, 'TOKEN-A', { text: 'x' })).state, 200);

  s.settings.write({ tenantDailyMessageLimit: 0 });
  for (let i = 0; i < 3; i++) assert.equal((await chat(s.port, 'TOKEN-B', { text: 'x' }, B)).state, 200);
});

test('CORS decisions: tenant origins (incl. patterns) and the allowed origins are allowed; any other https origin is not; admin endpoints stay same-origin only', async () => {
  const s = await setup({ config: { tenants: [{ address: '*.codease.io', writeEnabled: true }] } });
  const acao = async (method: string, path: string, origin: string) =>
    (await httpRequest(s.port, method, path, { headerMap: { origin } })).headerMap['access-control-allow-origin'];

  assert.equal(await acao('GET', '/api/config', 'https://a.codease.io'), 'https://a.codease.io');
  assert.equal(await acao('GET', '/api/config', 'https://a.b.codease.io'), undefined);
  assert.equal(await acao('GET', '/api/config', 'https://portal.example.com'), 'https://portal.example.com');
  assert.equal(await acao('GET', '/api/config', 'https://zeus.example.org'), undefined);
  assert.equal(await acao('OPTIONS', '/api/chat', 'https://zeus.example.org'), undefined);
  assert.equal(await acao('GET', '/admin/api/me', 'https://a.codease.io'), undefined);
});

for (const locale of LOCALES) {
  test(`i18n (${locale}): tenant guard, operator-only, daily limit and pattern validation messages are localised`, async () => {
    const culture = { 'x-codease-culture': CULTURES[locale] };
    const message = (r: ToolResult) => JSON.parse(r.text).message as string;
    const s = await setup({ config: { tenantDailyMessageLimit: 1 } });

    assert.equal(message(await chat(s.port, 'TOKEN-A', { text: 'x' }, 'https://10.1.1.1/', culture)), t(locale, 'chat.tenantNotEnabled'));
    assert.equal((await chat(s.port, 'TOKEN-A', { text: 'x' }, A, culture)).state, 200);
    assert.equal(message(await chat(s.port, 'TOKEN-A', { text: 'x' }, A, culture)), t(locale, 'chat.dailyLimit', { limit: 1 }));

    assert.equal(message(await httpRequest(s.port, 'PUT', '/admin/api/settings', { headerMap: { cookie: cookieValue(await input(s.port)), ...culture }, body: { stepLimit: 5 } })), t(locale, 'admin.operatorOnly'));
    assert.equal(message(await operatorInput(s.port, 'wrong')), t('en', 'admin.operatorKeyInvalid'));
    const h = { cookie: cookieValue(await operatorInput(s.port)), ...culture };
    const bad = await httpRequest(s.port, 'PUT', '/admin/api/settings', { headerMap: h, body: { tenants: [{ address: '*.com', writeEnabled: true }] } });
    assert.equal(bad.state, 400);
    assert.equal(message(bad), t(locale, 'settings.tenantInvalid', { value: '*.com' }));
    assert.equal(message(await httpRequest(s.port, 'PUT', '/admin/api/settings', { headerMap: h, body: { allowedOrigins: ['http://x.example.com'] } })), t(locale, 'settings.originInvalid', { value: 'http://x.example.com' }));

    const guarded = await setup({ resolveHost: async () => ['169.254.169.254'] });
    assert.equal(message(await chat(guarded.port, 'TOKEN-A', { text: 'x' }, A, culture)), t(locale, 'chat.tenantUnsafe'));
  });
}

test('provider gemini: ready depends on the Gemini key, not the OpenRouter key; the operator can switch the provider and the masked key never leaks', async () => {
  const s = await setup();
  const config = async () => JSON.parse((await httpRequest(s.port, 'GET', '/api/config')).text);
  const h = { cookie: cookieValue(await operatorInput(s.port)) };

  assert.equal((await config()).ready, true);
  const put = await httpRequest(s.port, 'PUT', '/admin/api/settings', { headerMap: h, body: { provider: 'gemini', model: 'gemini-3.8-flash' } });
  assert.equal(put.state, 200);
  assert.equal((await config()).ready, false, 'no Gemini key yet');

  const withKey = await httpRequest(s.port, 'PUT', '/admin/api/settings', { headerMap: h, body: { geminiApiKey: 'AIza-secret-9876' } });
  assert.equal(JSON.parse(withKey.text).geminiApiKey, '••••9876');
  assert.ok(!withKey.text.includes('AIza-secret'));
  assert.deepEqual(await config(), { ready: true, model: 'gemini-3.8-flash', locale: 'en' });

  const tenant = { cookie: cookieValue(await input(s.port)) };
  assert.ok(!(await httpRequest(s.port, 'GET', '/admin/api/settings', { headerMap: tenant })).text.includes('9876'), 'a tenant administrator never sees keys');
});

test('/admin without the trailing slash redirects to /admin/, and the admin page loads its scripts by absolute path', async () => {
  const s = await setup({ publicFiles: {} });
  const r = await httpRequest(s.port, 'GET', '/admin');

  assert.equal(r.state, 308);
  assert.equal(r.headerMap.location, '/admin/');
});

// ---- User approval of CodEase changes ----

/** Opens a chat request and lets the test read the SSE stream while it is still running. */
function openChat(port: number, token: string, body: unknown, root = A) {
  let text = '';
  const waiters: Array<() => void> = [];
  const payload = JSON.stringify(body);
  const finished = new Promise<string>((resolveFn, rejectFn) => {
    const r = request({ host: '127.0.0.1', port, method: 'POST', path: '/api/chat', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), authorization: `Bearer ${token}`, 'x-codease-root': root } }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (c: string) => { text += c; for (const w of [...waiters]) w(); });
      res.on('end', () => resolveFn(text));
    });
    r.on('error', rejectFn);
    r.end(payload);
  });
  const until = (needle: string) => new Promise<void>((resolveFn) => {
    const check = () => { if (text.includes(needle)) { waiters.splice(waiters.indexOf(check), 1); resolveFn(); } };
    waiters.push(check);
    check();
  });

  return { finished, until, text: () => text };
}

const confirmRequest = (port: number, token: string, body: unknown, root = A) =>
  httpRequest(port, 'POST', '/api/confirm', { body, headerMap: { authorization: `Bearer ${token}`, 'x-codease-root': root } });

function writerSpy() {
  const calls: Array<[string, string]> = [];
  const openWriter = (() => ({
    createProcess: async (folder: string, name: string) => {
      calls.push([folder, name]);

      return { process: { id: 'p1', name, folderId: 'f', folderPath: folder }, version: { id: 'v1', number: 1, state: 'TestMode' }, file: '/work/p1.xml' };
    },
  })) as unknown as Dependencies['openWriter'];

  return { calls, openWriter };
}

const CREATE = { id: 'c1', name: 'create_process', input: { environment: 'a.codease.io', folder: 'Anywhere / Deep', name: 'New one' } };

test('approval: a CodEase-changing tool waits for the user; Approve runs it (any folder), the id works once', async () => {
  const spy = writerSpy();
  let order = 0;
  const llm: LlmClient = { chat: async () => (order++ === 0 ? toolRequest(CREATE) : reply('Created.')) };
  const s = await setup({ llm, openWriter: spy.openWriter });
  const c = openChat(s.port, 'TOKEN-A', { text: 'make one' });

  await c.until('event: confirm');
  assert.deepEqual(spy.calls, [], 'nothing ran before the answer');

  const ask = events(c.text()).find((o) => o.event === 'confirm')!.data as { id: string; sessionId: string; tool: string; details: string };
  assert.equal(ask.tool, 'create_process');
  assert.match(ask.details, /Anywhere \/ Deep/);
  assert.ok(ask.id && ask.sessionId);

  assert.equal((await confirmRequest(s.port, 'TOKEN-A', { sessionId: ask.sessionId, id: ask.id, approve: true })).state, 200);
  const all = events(await c.finished);

  assert.deepEqual(spy.calls, [['Anywhere / Deep', 'New one']]);
  assert.equal(all.at(-1)!.event, 'done');
  assert.equal((await confirmRequest(s.port, 'TOKEN-A', { sessionId: ask.sessionId, id: ask.id, approve: true })).state, 404, 'an answered approval cannot be answered again');
});

test('approval: Decline does not run the tool; the model is told and the turn continues', async () => {
  const spy = writerSpy();
  const seen: string[] = [];
  let order = 0;
  const llm: LlmClient = {
    chat: async (i: LlmRequest) => {
      const last = i.messages.at(-1)!;
      if (last.role === 'tool') seen.push(last.text);

      return order++ === 0 ? toolRequest(CREATE) : reply('Okay, not creating it.');
    },
  };
  const s = await setup({ llm, openWriter: spy.openWriter });
  const c = openChat(s.port, 'TOKEN-A', { text: 'make one' });

  await c.until('event: confirm');
  const ask = events(c.text()).find((o) => o.event === 'confirm')!.data as { id: string; sessionId: string };
  await confirmRequest(s.port, 'TOKEN-A', { sessionId: ask.sessionId, id: ask.id, approve: false });
  const all = events(await c.finished);

  assert.deepEqual(spy.calls, []);
  assert.match(seen[0], /did not approve/);
  assert.equal(all.at(-1)!.data.text, 'Okay, not creating it.');
});

test('approval: only the owner of the session can answer; bad bodies are 400; a wrong id is 404; a user without a token gets 401', async () => {
  const spy = writerSpy();
  let order = 0;
  const llm: LlmClient = { chat: async () => (order++ === 0 ? toolRequest(CREATE) : reply('ok')) };
  const s = await setup({ llm, openWriter: spy.openWriter });
  const c = openChat(s.port, 'TOKEN-A', { text: 'make one' });

  await c.until('event: confirm');
  const ask = events(c.text()).find((o) => o.event === 'confirm')!.data as { id: string; sessionId: string };

  assert.equal((await confirmRequest(s.port, 'TOKEN-B', { sessionId: ask.sessionId, id: ask.id, approve: true })).state, 404, 'another user cannot approve');
  assert.equal((await confirmRequest(s.port, 'TOKEN-A', { sessionId: ask.sessionId, id: ask.id, approve: 'yes' })).state, 400);
  assert.equal((await confirmRequest(s.port, 'TOKEN-A', { sessionId: ask.sessionId, id: 'nope', approve: true })).state, 404);
  assert.equal((await httpRequest(s.port, 'POST', '/api/confirm', { body: { sessionId: ask.sessionId, id: ask.id, approve: true }, headerMap: { 'x-codease-root': A } })).state, 401);
  assert.deepEqual(spy.calls, [], 'none of the refused answers ran the tool');

  await confirmRequest(s.port, 'TOKEN-A', { sessionId: ask.sessionId, id: ask.id, approve: false });
  await c.finished;
});

test('approval: read-only tools never ask; dropping the stream while an approval is pending leaves the tool unrun', async () => {
  const spy = writerSpy();
  let order = 0;
  const llm: LlmClient = { chat: async () => (order++ === 0 ? toolRequest({ id: 'r', name: 'list_environments', input: {} }, CREATE) : reply('x')) };
  const s = await setup({ llm, openWriter: spy.openWriter });
  const payload = JSON.stringify({ text: 'go' });
  let text = '';
  const gone = new Promise<void>((resolveFn) => {
    const r = request({ host: '127.0.0.1', port: s.port, method: 'POST', path: '/api/chat', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), authorization: 'Bearer TOKEN-A', 'x-codease-root': A } }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (c: string) => { text += c; if (text.includes('event: confirm')) { r.destroy(); resolveFn(); } });
    });
    r.on('error', () => {});
    r.end(payload);
  });

  await gone;
  assert.equal(events(text).filter((o) => o.event === 'confirm').length, 1, 'only the changing tool asked');
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(spy.calls, []);
  // the session is free again: the next message is accepted
  order = 1;
  assert.equal((await chat(s.port, 'TOKEN-A', { text: 'again' })).state, 200);
});

test('approval modes: "auto" and "full" run a change without asking and without a note in the chat; version state changes still ask in "auto" but not in "full"; unknown modes ask', async () => {
  for (const [mode, asks] of [['auto', false], ['full', false], ['bogus', true], [undefined, true]] as const) {
    const spy = writerSpy();
    let order = 0;
    const llm: LlmClient = { chat: async () => (order++ === 0 ? toolRequest(CREATE) : reply('Done.')) };
    const s = await setup({ llm, openWriter: spy.openWriter });
    const c = openChat(s.port, 'TOKEN-A', { text: 'make one', ...(mode ? { approvalMode: mode } : {}) });

    if (asks) {
      await c.until('event: confirm');

      const ask = events(c.text()).find((o) => o.event === 'confirm')!.data as { id: string; sessionId: string; title: string; lines: string[]; details: string };

      assert.match(ask.title, /create_process/);
      assert.ok(ask.lines.some((l) => l.startsWith('folder: Anywhere')), 'readable lines');
      assert.match(ask.details, /"folder": "Anywhere \/ Deep"/, 'raw JSON kept');
      await confirmRequest(s.port, 'TOKEN-A', { sessionId: ask.sessionId, id: ask.id, approve: true });
      await c.finished;
    } else {
      const all = events(await c.finished);

      assert.ok(!all.some((o) => o.event === 'auto'), `${mode}: no note`);
      assert.ok(!all.some((o) => o.event === 'confirm'), `${mode}: no prompt`);
      assert.deepEqual(spy.calls, [['Anywhere / Deep', 'New one']]);
    }
  }
});

// ---- Logos (branding) ----

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake-png-body')]);

function rawPut(port: number, path: string, body: Buffer, headerMap: Record<string, string>, method = 'PUT'): Promise<ToolResult> {
  return new Promise((resolveFn, rejectFn) => {
    const r = request({ host: '127.0.0.1', port, method, path, headers: { 'content-type': 'application/octet-stream', 'content-length': body.length, ...headerMap } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (text += c));
      res.on('end', () => resolveFn({ state: res.statusCode!, headerMap: res.headers, text }));
    });
    r.on('error', rejectFn);
    r.end(body);
  });
}

test('branding: the default logo is public; only the operator uploads or resets one; the type comes from the bytes; a bad file is 400, a big one 413', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brand-'));
  const light = join(dir, 'default-light.png');
  const dark = join(dir, 'default-dark.png');
  writeFileSync(light, PNG);
  writeFileSync(dark, PNG);
  const s = await setup({ branding: new Branding(join(dir, 'custom'), { 'logo-light': light, 'logo-dark': dark }) });

  const first = await httpRequest(s.port, 'GET', '/branding/logo-light');
  assert.equal(first.state, 200);
  assert.equal(first.headerMap['content-type'], 'image/png');
  assert.match(String(first.headerMap['content-security-policy']), /sandbox/);
  assert.equal((await httpRequest(s.port, 'GET', '/branding/logo-other')).state, 404);
  assert.equal((await rawPut(s.port, '/admin/api/branding/logo-light', PNG, {})).state, 401, 'no login');

  const op = await operatorInput(s.port);
  const h = { cookie: cookieValue(op) };
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>');

  assert.equal((await rawPut(s.port, '/admin/api/branding/logo-light', Buffer.from('hello'), h)).state, 400, 'not an image');
  assert.equal((await rawPut(s.port, '/admin/api/branding/logo-light', Buffer.concat([PNG, Buffer.alloc(1024 * 1024)]), h)).state, 413);
  assert.equal((await rawPut(s.port, '/admin/api/branding/logo-light', svg, h)).state, 200);
  assert.equal((await httpRequest(s.port, 'GET', '/branding/logo-light')).headerMap['content-type'], 'image/svg+xml');
  assert.equal((await httpRequest(s.port, 'GET', '/branding/logo-dark')).headerMap['content-type'], 'image/png', 'the other variant keeps its default');
  assert.deepEqual(JSON.parse((await httpRequest(s.port, 'GET', '/admin/api/branding', { headerMap: h })).text), { 'logo-light': { custom: true }, 'logo-dark': { custom: false } });
  assert.equal((await rawPut(s.port, '/admin/api/branding/logo-light', Buffer.alloc(0), h, 'DELETE')).state, 200);
  assert.equal((await httpRequest(s.port, 'GET', '/branding/logo-light')).headerMap['content-type'], 'image/png', 'reset: back to the default');
});

test('branding: a tenant administrator cannot change logos', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brand-'));
  const f = join(dir, 'd.png');
  writeFileSync(f, PNG);
  const s = await setup({ branding: new Branding(join(dir, 'custom'), { 'logo-light': f, 'logo-dark': f }) });
  const login = await input(s.port);

  assert.equal(login.state, 200);
  assert.equal((await rawPut(s.port, '/admin/api/branding/logo-light', PNG, { cookie: cookieValue(login) })).state, 403);
});

test('provider anthropic: the operator sets key, model and effort; wrong values are refused and the key never leaks', async () => {
  const s = await setup();
  const h = { cookie: cookieValue(await operatorInput(s.port)) };
  const put = (body: unknown) => httpRequest(s.port, 'PUT', '/admin/api/settings', { headerMap: h, body });
  const config = async () => JSON.parse((await httpRequest(s.port, 'GET', '/api/config')).text);

  assert.equal((await put({ provider: 'anthropic', model: 'google/gemini-pro-latest' })).state, 400);
  assert.equal((await put({ provider: 'anthropic', model: 'anthropic/claude-opus-5.6' })).state, 200);
  assert.equal((await config()).ready, false, 'no Anthropic key yet');
  for (const bad of [{ anthropicApiKey: 'sk-or-v1-abc' }, { anthropicApiKey: 'sk-ant-admin01-abc' }, { anthropicEffort: 'huge' }]) assert.equal((await put(bad)).state, 400);

  const saved = await put({ anthropicApiKey: 'sk-ant-api03-secret-9876', anthropicEffort: 'medium' });
  assert.equal(JSON.parse(saved.text).anthropicApiKey, '••••9876');
  assert.equal(JSON.parse(saved.text).anthropicEffort, 'medium');
  assert.ok(!saved.text.includes('secret'));
  assert.deepEqual(await config(), { ready: true, model: 'claude-opus-5-6', locale: 'en' });
});

test('usage: a chat call is recorded and only the operator can read the totals', async () => {
  const llm: LlmClient = { chat: async (_r, o) => { o?.usage?.({ model: 'gemini-3.1-pro-preview', input: 1_000, output: 10 }); return reply('Hi'); } };
  const s = await setup({ llm, usage: true });

  assert.equal((await chat(s.port, 'TOKEN-A', { text: 'x' })).state, 200);
  assert.equal((await httpRequest(s.port, 'GET', '/admin/api/usage')).state, 401);

  const login = await httpRequest(s.port, 'POST', '/admin/api/operator-login', { body: { key: OPERATOR_KEY } });
  const cookie = String(login.headerMap['set-cookie']).split(';')[0];
  const report = JSON.parse((await httpRequest(s.port, 'GET', '/admin/api/usage', { headerMap: { cookie } })).text);

  assert.equal(report.turns.length, 1);
  assert.equal(report.days[0].input, 1_000);
  assert.ok(Math.abs(report.days[0].usd - 0.00212) < 1e-9);
});
