import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { getContext } from './context.ts';
import { AppError, userError } from './errors.ts';

export interface Environment {
  name: string;
  /** Site root, ending with "/" (e.g. "https://example.codease.io/"). */
  address: string;
  user?: string;
  /** Folders open for writing (a name or a "Parent / Child" path). When empty, writing is off in this environment. */
  writeFolders: string[];
  /** Web assistant: writing is open in every folder (each write is approved by the user in the chat). `writeFolders` is then unused. */
  writeAll?: boolean;
}

/** Root of the config, token and work files. Overridden with CODEASE_MCP_HOME in tests. */
export function rootDir(): string {
  return getContext()?.root ?? (process.env.CODEASE_MCP_HOME || join(homedir(), '.codease-mcp'));
}

const environmentsFile = (): string => join(rootDir(), 'environments.json');
const tokensFile = (): string => join(rootDir(), 'tokens.json');

const EXAMPLE = '{ "environments": { "example": { "address": "https://example.codease.io/", "user": "first.last", "writeFolders": [] } } }';

export function normalizeAddress(name: string, raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) throw userError('address.empty', { name });

  let url: URL;

  try {
    url = new URL(raw.trim());
  } catch {
    throw userError('address.invalid', { name, value: raw });
  }

  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';

  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw userError('address.https', { name, value: raw });
  }

  if (url.username || url.password || url.search || url.hash) {
    throw userError('address.plain', { name });
  }

  // The RPC base is the site root: <root>rpc/<Service>/<method>. Anything under "/app/" returns 401.
  if (url.pathname !== '/' && url.pathname !== '') {
    throw userError('address.root', { name, origin: url.origin, path: url.pathname });
  }

  return `${url.origin}/`;
}

export function readEnvironments(): Environment[] {
  const context = getContext();

  if (context) return context.environments;

  const file = environmentsFile();

  if (!existsSync(file)) return [];

  let data: unknown;

  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new AppError(`${file} could not be read: not valid JSON (${(e as Error).message}). Example: ${EXAMPLE}`);
  }

  const environments = (data as { environments?: unknown } | null)?.environments;

  if (!environments || typeof environments !== 'object' || Array.isArray(environments)) {
    throw new AppError(`${file} has no "environments" object. Example: ${EXAMPLE}`);
  }

  return Object.entries(environments as Record<string, { address?: unknown; user?: unknown; writeFolders?: unknown } | null>).map(([name, o]) => {
    const folders = o?.writeFolders ?? [];

    if (!Array.isArray(folders) || folders.some((k) => typeof k !== 'string')) {
      throw new AppError(`The writeFolders field of environment "${name}" must be a list of folder names (${file}).`);
    }

    return {
      name,
      address: normalizeAddress(name, o?.address),
      ...(typeof o?.user === 'string' && o.user ? { user: o.user } : {}),
      writeFolders: (folders as string[]).map((k) => k.trim()).filter(Boolean),
    };
  });
}

export function findEnvironment(name: string): Environment {
  const environments = readEnvironments();

  if (environments.length === 0) {
    throw new AppError(`No environments are defined. Create ${environmentsFile()}. Example: ${EXAMPLE}`);
  }

  const wanted = name.trim().toLowerCase();
  // A model shortens "linux.codease.io" to "linux": accepted when it can only mean one environment.
  const short = environments.filter((o) => wanted !== '' && o.name.toLowerCase().startsWith(`${wanted}.`));
  const found = environments.find((o) => o.name.toLowerCase() === wanted) ?? (short.length === 1 ? short[0] : undefined);

  if (!found) throw new AppError(`There is no environment named "${name}". Defined environments: ${environments.map((o) => o.name).join(', ')}`);

  return found;
}

function readTokens(): Record<string, string> {
  const file = tokensFile();

  if (!existsSync(file)) return {};

  try {
    const data = JSON.parse(readFileSync(file, 'utf8')) as unknown;

    return data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeTokens(data: Record<string, string>): void {
  mkdirSync(rootDir(), { recursive: true, mode: 0o700 });

  const file = tokensFile();

  writeFileSync(file, JSON.stringify(data, null, 2), { mode: 0o600 });
  chmodSync(file, 0o600);
}

export function readToken(environment: string): string | null {
  const context = getContext();

  if (context) return context.token(environment);

  const token = readTokens()[environment.trim().toLowerCase()];

  return typeof token === 'string' && token ? token : null;
}

export function writeToken(environment: string, token: string): void {
  writeTokens({ ...readTokens(), [environment.trim().toLowerCase()]: token });
}

export function deleteToken(environment: string): void {
  const data = readTokens();

  delete data[environment.trim().toLowerCase()];
  writeTokens(data);
}
