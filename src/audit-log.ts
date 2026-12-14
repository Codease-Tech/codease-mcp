import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rootDir } from './config.ts';
import { getContext } from './context.ts';
import { safeName } from './workspace.ts';

/** Root of the audit log and push records: in a web session a persistent directory independent of the session, otherwise the data root. */
const recordsRoot = (): string => getContext()?.persistent ?? rootDir();

/** Local audit log of write operations: <root>/audit.jsonl, one line per operation. XML content is never written. */
export function writeAuditLog(record: Record<string, unknown>): void {
  mkdirSync(recordsRoot(), { recursive: true, mode: 0o700 });
  const context = getContext();
  const who = { ...(context?.tenant ? { tenant: context.tenant } : {}), ...(context?.user ? { user: context.user } : {}) };

  appendFileSync(join(recordsRoot(), 'audit.jsonl'), JSON.stringify({ ...who, ...record }) + '\n', { encoding: 'utf8', mode: 0o600 });
}

/** A push this tool made to a version that is not saved yet. Proof that we are the ones who put the version into Editing. */
export interface PushRecord {
  environment: string;
  processId: string;
  versionId: string;
  file: string;
  /** Hash of the pushed file. */
  sha256: string;
  /** Hash of the content we know is in the server-side edit copy; null when unknown. */
  storedSha: string | null;
  time: string;
}

const pushRecordPath = (environment: string, versionId: string): string =>
  join(recordsRoot(), 'pushes', safeName(environment), `${versionId.toLowerCase().replace(/[^a-z0-9-]/g, '') || '0'}.json`);

export function readPushRecord(environment: string, versionId: string): PushRecord | null {
  const path = pushRecordPath(environment, versionId);

  if (!existsSync(path)) return null;

  try {
    const data = JSON.parse(readFileSync(path, 'utf8')) as PushRecord;

    return data && typeof data.sha256 === 'string' && typeof data.file === 'string'
      ? { ...data, storedSha: typeof data.storedSha === 'string' ? data.storedSha : null }
      : null;
  } catch {
    return null;
  }
}

export function writePushRecord(record: PushRecord): void {
  const path = pushRecordPath(record.environment, record.versionId);

  mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify(record, null, 2), { encoding: 'utf8', mode: 0o600 });
}

export function deletePushRecord(environment: string, versionId: string): void {
  rmSync(pushRecordPath(environment, versionId), { force: true });
}
