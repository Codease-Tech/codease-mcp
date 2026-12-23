import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Environment } from '../config.ts';
import { userError } from '../errors.ts';
import { msg, type MessageKey } from '../i18n/index.ts';
import { normalizeOriginPattern, normalizeTenantPattern } from '../tenant-access.ts';
import { claudeModelId, EFFORTS, type Effort } from './llm/anthropic.ts';
import { DEFAULT_KNOWLEDGE_PATH } from '../platform-knowledge.ts';

export interface Tenant {
  /** Site root ending with "/" (`https://host/`), or a pattern `https://*.domain/` covering one extra label (see tenant-access.ts). */
  address: string;
  /** The assistant may write in this tenant (every write still needs the user's approval in the chat); false = read-only. */
  writeEnabled: boolean;
}

export type Provider = 'anthropic' | 'openrouter' | 'gemini';

export interface AgentSettings {
  /** Which service answers: Anthropic directly (`anthropicApiKey`), OpenRouter, or Google Gemini directly (`geminiApiKey`). */
  provider: Provider;
  openrouterApiKey: string;
  geminiApiKey: string;
  anthropicApiKey: string;
  /** How much Claude thinks per step (provider `anthropic` only). */
  anthropicEffort: Effort;
  /** Claude model id ("claude-opus-5-6"), OpenRouter model name with provider prefix, or a Gemini model name ("gemini-3.8-flash"; a leading "google/" is accepted). */
  model: string;
  tenants: Tenant[];
  /** Page origin patterns whose browsers may call the chat API (CORS), besides the origins of the allowed tenants. */
  allowedOrigins: string[];
  /** Maximum chat messages per tenant per UTC day; 0 = no limit. */
  tenantDailyMessageLimit: number;
  stepLimit: number;
  historyLimit: number;
  sessionMinutes: number;
  /** Parent directory of the per-session work directories. */
  workRoot: string;
  /** Platform knowledge file (SKILL.md) appended to the system prompt. */
  platformKnowledgePath: string;
}

export type MaskedSettings = AgentSettings;

const MASK_PREFIX = '••••';

/** Keeps the settings in a JSON file (0600, atomic write). The OpenRouter key lives only in this file and is written nowhere else. */
export class SettingsStore {
  constructor(private readonly file: string, seed: { tenants?: string[] } = {}) {
    this.seedTenants(seed.tenants ?? []);
  }

  read(): AgentSettings {
    const defaults = this.defaultSettings();

    if (!existsSync(this.file)) return defaults;

    let raw: unknown;

    try {
      raw = JSON.parse(readFileSync(this.file, 'utf8'));
    } catch {
      throw userError('settings.fileUnreadable', { file: this.file }, 500);
    }

    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw userError('settings.fileNotObject', { file: this.file }, 500);

    // Lenient on read: a list entry that the current rules reject (e.g. written by an older version) is skipped with a
    // warning instead of making the whole server unusable; saving from the panel then writes the cleaned list.
    return validate({ ...defaults, ...(raw as Partial<AgentSettings>) }, true);
  }

  write(partial: Partial<AgentSettings>): AgentSettings {
    const current = this.read();
    const keepKey = (given: string | undefined, now: string): string => (given === undefined || given === '' || (typeof given === 'string' && given.startsWith(MASK_PREFIX)) ? now : given);
    const next = validate({ ...current, ...partial, openrouterApiKey: keepKey(partial.openrouterApiKey, current.openrouterApiKey), geminiApiKey: keepKey(partial.geminiApiKey, current.geminiApiKey), anthropicApiKey: keepKey(partial.anthropicApiKey, current.anthropicApiKey) });

    mkdirSync(dirname(this.file), { recursive: true });

    const temp = `${this.file}.${process.pid}.${Date.now()}.tmp`;

    try {
      writeFileSync(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
      chmodSync(temp, 0o600);
      renameSync(temp, this.file);
    } catch (e) {
      try {
        unlinkSync(temp);
      } catch {
        // the temporary file does not exist
      }

      throw e;
    }

    return next;
  }

  masked(): MaskedSettings {
    const settings = this.read();
    const mask = (key: string): string => (!key ? '' : key.length > 8 ? `${MASK_PREFIX}${key.slice(-4)}` : MASK_PREFIX);

    return { ...settings, openrouterApiKey: mask(settings.openrouterApiKey), geminiApiKey: mask(settings.geminiApiKey), anthropicApiKey: mask(settings.anthropicApiKey) };
  }

  private defaultSettings(): AgentSettings {
    return {
      provider: 'openrouter',
      openrouterApiKey: '',
      geminiApiKey: '',
      anthropicApiKey: '',
      anthropicEffort: 'high',
      model: 'anthropic/claude-sonnet-5.5',
      tenants: [],
      allowedOrigins: [],
      tenantDailyMessageLimit: 0,
      stepLimit: 40,
      historyLimit: 40,
      sessionMinutes: 120,
      workRoot: join(dirname(this.file), 'sessions'),
      platformKnowledgePath: DEFAULT_KNOWLEDGE_PATH,
    };
  }

  /**
   * Tenant addresses given at startup (CODEASE_MCP_TENANTS): a first-run seed only, written when there is no file or no
   * tenant yet; afterwards the list is managed in /admin. A bad seed does not stop startup.
   */
  private seedTenants(addresses: string[]): void {
    if (addresses.length === 0) return;

    try {
      const current = this.read().tenants;

      if (current.length > 0) {
        const seeded = addresses.map((a) => normalizeTenantPattern(a) ?? a).sort().join(',');

        if (seeded !== current.map((k) => k.address).sort().join(',')) {
          process.stderr.write('[agent] CODEASE_MCP_TENANTS is only a first-run seed and is ignored now: the tenant list in settings.json (managed in /admin) differs from it.\n');
        }

        return;
      }

      this.write({ tenants: addresses.map((address) => ({ address, writeEnabled: true })) });
    } catch {
      // corrupt file or invalid address: the seed is skipped; the real error shows up on read()/write()
    }
  }
}

export function tenantEnvironment(tenant: Tenant): Environment {
  return { name: new URL(tenant.address).host, address: tenant.address, writeFolders: [], writeAll: tenant.writeEnabled };
}

function intInRange(field: MessageKey, value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw userError('settings.intRange', { field: msg(field), min, max }, 400);

  return value;
}

function list(field: MessageKey, value: unknown): unknown[] {
  if (!Array.isArray(value)) throw userError('settings.mustBeList', { field: msg(field) }, 400);

  return value;
}

function warnSkipped(kind: string, value: unknown): void {
  process.stderr.write(`[agent] settings: invalid ${kind} entry skipped: ${JSON.stringify(String(value)).slice(0, 200)}\n`);
}

const OPENROUTER_KEY = /^sk-or-[\x21-\x7e]+$/;
/** An admin key (sk-ant-admin…) manages the organization and cannot call the model. */
const ANTHROPIC_KEY = /^sk-ant-(?!admin)[\x21-\x7e]+$/;
/** Any key text except another provider's (sk-…). */
const GEMINI_KEY = /^(?!sk-)[\x21-\x7e]+$/;

/**
 * The panel's key field is hidden text, so a wrong paste (a paragraph, another key) is not visible to the operator: it is
 * refused on save. One already in the file counts as "no key". The value itself is never written to a message or the log.
 */
function apiKey(name: string, value: string, shape: RegExp, example: string, lenient: boolean): string {
  const key = value.trim();

  if (!key || shape.test(key)) return key;
  if (!lenient) throw userError('settings.keyInvalid', { name, example, length: key.length }, 400);

  process.stderr.write(`[agent] settings: the stored ${name} key is not an API key (${key.length} characters) and is ignored; enter it again in /admin.\n`);

  return '';
}

function validate(s: AgentSettings, lenient = false): AgentSettings {
  const text = (field: MessageKey, value: unknown): string => {
    if (typeof value !== 'string' || !value.trim()) throw userError('settings.required', { field: msg(field) }, 400);

    return value.trim();
  };

  if (typeof s.openrouterApiKey !== 'string' || typeof s.geminiApiKey !== 'string' || typeof s.anthropicApiKey !== 'string') throw userError('settings.keyMustBeText', {}, 400);
  if (s.provider !== 'anthropic' && s.provider !== 'openrouter' && s.provider !== 'gemini') throw userError('settings.providerInvalid', {}, 400);
  if (!EFFORTS.includes(s.anthropicEffort)) throw userError('settings.effortInvalid', { values: EFFORTS.join(', ') }, 400);

  const seen = new Set<string>();
  const tenants = list('field.tenants', s.tenants).flatMap((entry): Tenant[] => {
    const tenant = entry as Partial<Tenant> | null;

    if (typeof tenant !== 'object' || tenant === null) {
      if (lenient) return (warnSkipped('tenant', entry), []);

      throw userError('settings.invalidTenant', {}, 400);
    }

    const address = normalizeTenantPattern(tenant.address);

    if (!address) {
      if (lenient) return (warnSkipped('tenant', tenant.address), []);

      throw userError('settings.tenantInvalid', { value: String(tenant.address ?? '') }, 400);
    }

    if (seen.has(address)) {
      if (lenient) return (warnSkipped('tenant', tenant.address), []);

      throw userError('settings.tenantDuplicate', { value: address }, 400);
    }

    seen.add(address);

    const writeEnabled = tenant.writeEnabled ?? true;

    if (typeof writeEnabled !== 'boolean') throw userError('settings.mustBeBoolean', { field: msg('field.writeEnabled') }, 400);

    return [{ address, writeEnabled }];
  });
  const allowedOrigins = [...new Set(list('field.allowedOrigins', s.allowedOrigins).flatMap((origin) => {
    const normalized = normalizeOriginPattern(origin);

    if (normalized) return [normalized];
    if (lenient) return (warnSkipped('allowed origin', origin), []);

    throw userError('settings.originInvalid', { value: String(origin) }, 400);
  }))];

  // Gemini takes bare model names; "google/<name>" is accepted, any other provider prefix is an OpenRouter name and would fail.
  const given = text('field.model', s.model);
  const claude = s.provider === 'anthropic' ? claudeModelId(given) : null;
  const model = claude ?? given;

  if (!lenient && s.provider === 'anthropic' && !claude) throw userError('settings.modelNotAnthropic', { model }, 400);

  if (!lenient && s.provider === 'gemini' && model.includes('/') && !model.startsWith('google/')) throw userError('settings.modelNotGemini', { model }, 400);

  return {
    provider: s.provider,
    openrouterApiKey: apiKey('OpenRouter', s.openrouterApiKey, OPENROUTER_KEY, 'sk-or-…', lenient),
    geminiApiKey: apiKey('Gemini', s.geminiApiKey, GEMINI_KEY, 'AIza…', lenient),
    anthropicApiKey: apiKey('Anthropic', s.anthropicApiKey, ANTHROPIC_KEY, 'sk-ant-api…', lenient),
    anthropicEffort: s.anthropicEffort,
    model,
    tenants,
    allowedOrigins,
    tenantDailyMessageLimit: intInRange('field.tenantDailyMessageLimit', s.tenantDailyMessageLimit, 0, 1_000_000),
    stepLimit: intInRange('field.stepLimit', s.stepLimit, 1, 200),
    historyLimit: intInRange('field.historyLimit', s.historyLimit, 4, 200),
    sessionMinutes: intInRange('field.sessionMinutes', s.sessionMinutes, 5, 1440),
    workRoot: text('field.workRoot', s.workRoot),
    platformKnowledgePath: text('field.platformKnowledgePath', s.platformKnowledgePath),
  };
}
