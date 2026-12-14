import { AsyncLocalStorage } from 'node:async_hooks';
import type { Environment } from './config.ts';

/**
 * The working context of one (web chat) session. Code running inside a context sees it instead of files and environment
 * variables in `rootDir()`, `readEnvironments()` and `readToken()`; so sessions in the same process cannot see each other's
 * directory, token or environment list. Without a context (stdio MCP server, terminal login) the file-based behaviour applies.
 */
export interface Context {
  /** Session work root (pulled files are kept here). */
  root: string;
  /** Environments this session may see (on the web: the session's tenant). */
  environments: Environment[];
  /** CodEase token by environment name; kept in memory only, never written to disk. */
  token(environmentName: string): string | null;
  /** Directory for records that must outlive the session (audit log, push records); `root` when absent. */
  persistent?: string;
  /** User name written to the audit log. */
  user?: string;
  /** Platform knowledge file for the `platform_knowledge` tool (the default SKILL.md path when absent). */
  knowledgePath?: string;
  /** Tenant site root (`https://host/`) written to the audit log. */
  tenant?: string;
  /** The user's raw CodEase culture (e.g. "tr-TR"), sent to CodEase so platform answers are localised; null when unknown. */
  culture?: string | null;
}

const store = new AsyncLocalStorage<Context>();

export function runInContext<T>(context: Context, body: () => T): T {
  return store.run(context, body);
}

export function getContext(): Context | undefined {
  return store.getStore();
}
