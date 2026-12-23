import { DOMParser, XMLSerializer, type Document as XDocument, type Element as XElement } from '@xmldom/xmldom';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Environment } from '../config.ts';
import { savePulledFile, readProvenance, writeProvenance, hashOf } from '../workspace.ts';
import { readPushRecord, deletePushRecord, writePushRecord, writeAuditLog, type PushRecord } from '../audit-log.ts';
import { AppError, CodeaseError } from '../errors.ts';
import { scriptTexts, tagCounts, extractOutline, type Outline } from '../outline.ts';
import { preflight } from '../preflight.ts';
import { plain } from '../text.ts';
import type { Platform, Process, Version } from './platform.ts';
import type { RpcTransport } from './rpc.ts';

/** The part of the reader that Writer uses (goes through the read-only gate). */
export type ReadPort = Pick<Platform, 'folders' | 'processes' | 'versions' | 'findVersion' | 'readXml' | 'clearCache'>;

export interface Validation {
  type: 'Info' | 'Warning' | 'Error';
  description: string;
  object: string;
}

const COOLDOWN_MS = 5_000;
const SIZE_LIMIT = 20 * 1024 * 1024;
/** The masking format of the codease-platform repository: only asterisks inside quotes. */
const MASK = /(['"])\*{3,}\1/;
/** A form resource the server downloads from an external address and stores on save (Store). Best effort: the attribute format was not verified on a real server. */
const EXTERNAL_RESOURCE = /<Resource\b[^>]*\bStore\s*=\s*"\s*true\s*"/i;
/** How long a push record whose content we do not know (no digest) is trusted. */
const RECORD_TTL_MS = 15 * 60_000;

/** Folder path key: segments are trimmed and lower-cased; otherwise compared exactly. */
const pathKey = (path: string): string =>
  path
    .split('/')
    .map((b) => b.trim().replace(/\s+/g, ' ').toLowerCase())
    .filter(Boolean)
    .join(' / ');

export interface PushResult {
  diffs: string[];
  /** false when the content stored by the server could not be read back; "no difference" cannot be claimed and saving is refused. */
  compared: boolean;
  validation: Validation[];
  /** true when the push was rolled back on the server (the validation log was not empty); the version is not waiting in Editing. */
  rolledBack: boolean;
  notes: string[];
}

function validationOf(raw: unknown): Validation[] {
  if (!Array.isArray(raw)) return [];

  return raw.map((h) => {
    const k = (h ?? {}) as Record<string, unknown>;
    const type = String(k.Type ?? k.type ?? '').toLowerCase();

    return {
      // The server omits the default value (Information = 0) from JSON: a missing field means "Info".
      type: type === '' || type === '0' || type === 'information' ? 'Info' : type === '2' || type === 'error' ? 'Error' : 'Warning',
      description: String(k.Description ?? k.description ?? ''),
      object: String(k.ObjectName ?? k.objectName ?? ''),
    };
  });
}

export const validationLine = (d: Validation): string => `${d.type}: ${d.description}${d.object ? ` (${d.object})` : ''}`;

function listDiff(what: string, sent: string[], stored: string[], result: string[]): void {
  const remaining = [...stored];

  for (const name of sent) {
    const i = remaining.indexOf(name);

    if (i >= 0) remaining.splice(i, 1);
    else result.push(`${what} missing on the server: ${name}`);
  }

  for (const name of remaining) result.push(`${what} extra on the server: ${name}`);
}

/**
 * Compares the structure of the sent XML with what the server stored. The server turns the XML into an object model and
 * writes it again, so a text comparison is meaningless; whatever the model does not know is silently dropped. Compared:
 * pools, steps, actions, roles, forms, screens, schemas, libraries and all script texts.
 */
export function findDiffs(sent: string, stored: string): string[] {
  let a: Outline;
  let b: Outline;
  let scriptsA: string[];
  let scriptsB: string[];

  try {
    a = extractOutline(sent);
    scriptsA = scriptTexts(sent);
  } catch (e) {
    return [`The sent XML could not be read: ${(e as Error).message}`];
  }

  try {
    b = extractOutline(stored);
    scriptsB = scriptTexts(stored);
  } catch (e) {
    return [`The XML stored by the server could not be read: ${(e as Error).message}`];
  }

  const result: string[] = [];

  listDiff('Pool', a.pools.map((h) => h.name), b.pools.map((h) => h.name), result);

  for (const ha of a.pools) {
    const hb = b.pools.find((h) => h.name === ha.name);

    if (!hb) continue;

    const on = `Pool "${ha.name}":`;

    listDiff(`${on} step`, ha.steps.map((x) => x.name), hb.steps.map((x) => x.name), result);
    listDiff(`${on} role`, ha.roles.map((x) => x.name), hb.roles.map((x) => x.name), result);
    listDiff(`${on} form`, ha.forms.map((x) => x.name), hb.forms.map((x) => x.name), result);

    for (const name of ha.steps) {
      const bd = hb.steps.find((x) => x.name === name.name);

      if (!bd) continue;

      const action = (x: { caption: string; targets: string[] }): string => `${x.caption} → ${x.targets.join(', ') || '(no route)'}`;

      listDiff(`${on} step "${name.name}": action`, name.actions.map(action), bd.actions.map(action), result);

      if (name.role !== bd.role) result.push(`${on} step "${name.name}": role ${bd.role ?? '—'} instead of ${name.role ?? '—'}`);
    }
  }

  listDiff('Screen', a.screens.map((x) => x.name), b.screens.map((x) => x.name), result);
  listDiff('Schema', a.schemas.map((x) => `${x.name} (${x.tableCount} tables)`), b.schemas.map((x) => `${x.name} (${x.tableCount} tables)`), result);
  listDiff('Library operation', a.libraries.map((x) => x.name), b.libraries.map((x) => x.name), result);

  const remaining = [...scriptsB];
  let missing = 0;

  for (const text of scriptsA) {
    const i = remaining.indexOf(text);

    if (i >= 0) remaining.splice(i, 1);
    else missing++;
  }

  if (missing > 0 || remaining.length > 0) {
    result.push(`Script texts differ: ${missing} of the ${scriptsA.length} sent scripts are not on the server verbatim; the server has ${remaining.length} different scripts.`);
  }

  // What the lists above do not see (fields, relations, variables, settings…): losses per element type.
  try {
    const sb = tagCounts(stored);

    for (const [name, n] of tagCounts(sent)) {
      const m = sb.get(name) ?? 0;

      if (m < n) result.push(`<${name}> elements: sent ${n}, on the server ${m} (${n - m} missing)`);
    }
  } catch {
    // both documents were parsed above; never reached
  }

  return result;
}

const compareVersionNumbers = (x: string, y: string): number => {
  const [a, b] = [x, y].map((n) => n.split('.').map((p) => Number(p) || 0));

  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0);
  }

  return 0;
};

/**
 * The only place that writes to the server. Every operation first reads fresh state and checks it; an operation that fails
 * a check never reaches the server. Deleting versions and processes is absent here and the write gate below rejects it too.
 */
export class Writer {
  private lastWrite = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly environment: Environment,
    private readonly read: ReadPort,
    private readonly rpc: RpcTransport,
    private readonly clock: () => number = () => Date.now(),
  ) {}

  private ensureWritable(): void {
    if (!this.environment.writeAll && this.environment.writeFolders.length === 0) {
      throw new AppError(
        `Writing is disabled in environment "${this.environment.name}". To enable it, add "writeFolders": ["<folder name>"] to this environment in environments.json; only processes in those folders are written.`,
        403,
      );
    }
  }

  private ensureFolderAllowed(folderPath: string): void {
    if (this.environment.writeAll) return;

    const key = pathKey(folderPath);
    const allowed = key !== '' && this.environment.writeFolders.map(pathKey).some((k) => k !== '' && (key === k || key.startsWith(`${k} / `)));

    if (!allowed) {
      throw new AppError(
        `Folder "${folderPath || '(unknown folder)'}" is not open for writing. Folders open for writing: ${this.environment.writeFolders.join(', ')}.`,
        403,
      );
    }
  }

  private ensureCooldown(): void {
    const remaining = COOLDOWN_MS - (this.clock() - this.lastWrite);

    if (remaining > 0) throw new AppError(`To spare the server, write operations are at least 5 seconds apart; try again in ${Math.ceil(remaining / 1000)} s (wait).`, 429);
  }

  /** Called right before the first write call to the server. */
  private markWriteStart(): void {
    this.lastWrite = this.clock();
  }

  private audit(operation: string, extra: Record<string, unknown>): void {
    writeAuditLog({ time: new Date(this.clock()).toISOString(), environment: this.environment.name, operation, ...extra });
  }

  private async fresh(versionId: string): Promise<{ process: Process; version: Version }> {
    this.read.clearCache();

    return this.read.findVersion(versionId);
  }

  private async validate(processId: string, versionId: string): Promise<Validation[]> {
    return validationOf(await this.rpc.call<unknown>('ProcessVersions', 'validateForPublish', { processId: processId, versionId: versionId }));
  }

  /**
   * Creates an application folder. The path (e.g. "Test Terminal" or "Test Terminal / Hiring") must itself be open for writing:
   * a top-level folder can only be created if its own name is listed in `writeFolders` (the user pre-authorised it), a sub-folder if its parent is writable.
   * An existing folder is returned as is (idempotent); folders are never changed or deleted.
   */
  async createFolder(path: string): Promise<{ id: string; path: string; created: boolean }> {
    this.ensureWritable();

    const parts = path.split('/').map((b) => b.trim()).filter(Boolean);

    if (parts.length === 0 || parts.some((b) => b.length > 100 || /[<>]/.test(b))) throw new AppError('The folder path is empty, a part is longer than 100 characters or contains < >.');

    this.read.clearCache();

    const folders = await this.read.folders();
    const key = pathKey(path);
    const existing = folders.filter((k) => pathKey(k.path) === key);

    if (existing.length > 1) throw new AppError(`The folder path is not unique: "${path}".`, 409);
    if (existing.length === 1) {
      this.ensureFolderAllowed(existing[0].path);

      return { id: existing[0].id, path: existing[0].path, created: false };
    }

    this.ensureFolderAllowed(parts.join(' / '));

    const name = parts[parts.length - 1];
    let parentId: string | null = null;

    if (parts.length > 1) {
      const parentKey = pathKey(parts.slice(0, -1).join(' / '));
      const parents = folders.filter((k) => pathKey(k.path) === parentKey);

      if (parents.length !== 1) throw new AppError(`The parent folder was not found or is not unique: "${parts.slice(0, -1).join(' / ')}". Create it first.`, 404);

      parentId = parents[0].id;
    }

    this.ensureCooldown();
    this.markWriteStart();

    const response = await this.rpc.call<unknown>('Folders', 'create', { parentId, name, type: 'Application' });
    const id = String((response as { id?: unknown; Id?: unknown } | null)?.id ?? (response as { Id?: unknown } | null)?.Id ?? response ?? '').replace(/^"|"$/g, '');

    if (!id || id === 'null') throw new AppError('The server did not return the new folder Id; check on the platform.', 502);

    this.read.clearCache();
    this.audit('create_folder', { folder: parts.join(' / '), folderId: id });

    return { id, path: parts.join(' / '), created: true };
  }

  async createProcess(folder: string, name: string): Promise<{ process: Process; version: Version; file: string }> {
    this.ensureWritable();

    const cleanName = name.trim();

    if (!cleanName || cleanName.length > 100 || /[<>]/.test(cleanName)) throw new AppError('The process name cannot be empty, longer than 100 characters, or contain < >.');

    this.read.clearCache();

    const key = pathKey(folder);
    const found = (await this.read.folders()).filter((k) => pathKey(k.path) === key);

    if (found.length !== 1) throw new AppError(`Folder not found or not unique: "${folder}". Give the full folder path (e.g. "Parent / Child").`, 404);

    this.ensureFolderAllowed(found[0].path);

    if ((await this.read.processes(found[0].id)).some((s) => plain(s.name) === plain(cleanName))) {
      throw new AppError(`A process with the same name already exists in folder "${found[0].path}": ${cleanName}`);
    }

    this.ensureCooldown();
    this.markWriteStart();

    const response = await this.rpc.call<{ id?: unknown; Id?: unknown } | null>('Processes', 'create', { folderId: found[0].id, name: cleanName });
    const processId = String(response?.id ?? response?.Id ?? '');

    if (!processId) throw new AppError('The server created the process but did not return its Id; check on the platform.', 502);

    this.read.clearCache();

    const { process, versions } = await this.read.versions(processId);
    const version = versions[0];

    if (!version) throw new AppError(`The process was created (${processId}) but its version was not found; check on the platform.`, 502);

    const { file } = savePulledFile(this.environment, process, version, await this.read.readXml(version.id));

    this.audit('create_process', { processId, processName: cleanName, folder: found[0].path, versionId: version.id });

    return { process, version, file };
  }

  async openVersion(processId: string, description: string, sourceVersionId?: string): Promise<{ process: Process; version: Version; file: string; source: string }> {
    this.ensureWritable();
    this.read.clearCache();

    const before = await this.read.versions(processId);

    this.ensureFolderAllowed(before.process.folderPath);

    const source = sourceVersionId
      ? before.versions.find((s) => s.id.toLowerCase() === sourceVersionId.toLowerCase())
      : before.versions.find((s) => s.state === 'Active');

    if (!before.versions.some((s) => s.state === 'Active')) {
      const current = [...before.versions].sort((a, b) => compareVersionNumbers(b.number, a.number))[0];

      throw new AppError(
        `Process "${before.process.name}" has no active version. For such a process the platform treats the newest test version as current; a newly opened EMPTY version would immediately become current and the process would stop working. ` +
          (current ? `Instead of opening a new version, push to the existing test version: v${current.number} (${current.id}).` : 'Check on the platform first.'),
        409,
      );
    }

    if (!source) throw new AppError(`Source version not found${sourceVersionId ? `: ${sourceVersionId}` : ''}.`, 404);

    const xml = await this.read.readXml(source.id);

    this.ensureCooldown();
    this.markWriteStart();

    const response = await this.rpc.call<{ id?: unknown; Id?: unknown } | null>('ProcessVersions', 'createVersion', {
      processId: before.process.id,
      version: '',
      description: description.trim().slice(0, 200),
    });
    const newId = String(response?.id ?? response?.Id ?? '');

    this.read.clearCache();

    const later = await this.read.versions(processId);
    const version = later.versions.find((s) => s.id.toLowerCase() === newId.toLowerCase());

    if (!version) throw new AppError('The server opened the new version but it was not found in the list; check on the platform.', 502);

    const { file } = savePulledFile(this.environment, later.process, version, xml);

    this.audit('open_version', { processId: later.process.id, versionId: version.id, versionNumber: version.number, sourceVersionId: source.id });

    return { process: later.process, version, file, source: `v${source.number} (${source.state})` };
  }

  /** The trusted push record for this version. If the version is not Editing, the record is stale and deleted. */
  private record(version: Version): PushRecord | null {
    const g = readPushRecord(this.environment.name, version.id);

    if (!g) return null;

    if (version.state !== 'Editing') {
      deletePushRecord(this.environment.name, version.id);

      return null;
    }

    // A record whose server content we do not know (an interrupted push) counts as ours only briefly.
    if (g.storedSha === null && this.clock() - Date.parse(g.time) > RECORD_TTL_MS) return null;

    return g;
  }

  private async acquireLock(version: Version): Promise<{ lockId: unknown; graph: string | null }> {
    const response = await this.rpc.call<Record<string, unknown> | null>('ProcessVersions', 'editGraph', { versionId: version.id, format: false, readOnly: false });
    const lockId = response?.lockId ?? response?.LockId;

    if (!lockId) {
      const who = (response?.lockedBy ?? response?.LockedBy) as { caption?: unknown; name?: unknown } | string | undefined;
      const name = typeof who === 'object' && who ? String(who.caption ?? who.name ?? 'another user') : String(who ?? 'another user');

      throw new AppError(`Version v${version.number} is currently locked by ${name}; nothing was done.`, 409);
    }

    const graph = response?.graph ?? response?.Graph;

    return { lockId, graph: typeof graph === 'string' ? graph : null };
  }

  /** Tries to release the lock; returns the reason if it cannot. */
  private async releaseLock(lockId: unknown): Promise<string | null> {
    try {
      await this.rpc.call('Locks', 'release', { id: lockId });

      return null;
    } catch (e) {
      return `The lock could not be released (${(e as Error).message}); it is lifted automatically when it expires.`;
    }
  }

  /** Discards the editing copy (the version returns to TestMode, the lock is lifted) and deletes the push record; returns the reason if it cannot. */
  private async rollback(version: Version): Promise<string | null> {
    try {
      await this.rpc.call('ProcessVersions', 'discardGraph', { versionId: version.id });
      deletePushRecord(this.environment.name, version.id);

      return null;
    } catch (e) {
      return (e as Error).message;
    }
  }

  /** If the editing copy read under the lock differs from our record, someone else got in between. */
  private async ensureOurs(version: Version, g: PushRecord, lockId: unknown, graph: string | null): Promise<void> {
    if (g.storedSha === null || (graph !== null && hashOf(Buffer.from(graph, 'utf8')) === g.storedSha)) return;

    await this.releaseLock(lockId);
    deletePushRecord(this.environment.name, version.id);

    throw new AppError(
      `The server content of version v${version.number} changed on the platform after this tool's last push (someone may have edited it in the designer). ` +
        'Nothing was overwritten, saved or discarded. Check its state on the platform; when the version is TestMode again, pull and push from scratch.',
      409,
    );
  }

  async push(versionId: string, file: string): Promise<PushResult> {
    this.ensureWritable();

    // 1) Target version: read fresh and check.
    const { process, version } = await this.fresh(versionId);

    this.ensureFolderAllowed(process.folderPath);

    if (version.state === 'Active') throw new AppError(`Version v${version.number} is Active; the active version is never written. Open a new test version with open_version and push to it.`, 403);
    if (version.state !== 'TestMode' && version.state !== 'Editing') throw new AppError(`Version v${version.number} is in state ${version.state}; only a TestMode version can be written.`, 403);

    const previous = this.record(version);

    if (version.state === 'Editing' && !previous) {
      throw new AppError(`Version v${version.number} is being edited and that edit was started by someone else (or the designer on the platform); it is not overwritten.`, 409);
    }

    if (!version.editable) throw new AppError(`Version v${version.number} is closed for editing.`, 403);

    // 2) Dosya.
    const path = resolve(file);

    if (!existsSync(path)) throw new AppError(`File not found: ${path}`, 404);
    if (statSync(path).size > SIZE_LIMIT) throw new AppError('The file exceeds the 20 MB limit.');

    const provenance = readProvenance(path);

    if (!provenance) throw new AppError('This file has no provenance record: only files produced by pull_process, open_version or create_process can be pushed.', 403);
    if (provenance.environment.toLowerCase() !== this.environment.name.toLowerCase()) throw new AppError(`This file was pulled from environment "${provenance.environment}"; it cannot be pushed to environment "${this.environment.name}".`, 403);
    if (provenance.processId.toLowerCase() !== process.id.toLowerCase()) throw new AppError(`This file belongs to another process (${provenance.processName}); it cannot be pushed to process "${process.name}".`, 403);

    const allVersions = (await this.read.versions(process.id)).versions;
    const source = allVersions.find((s) => s.id.toLowerCase() === provenance.versionId.toLowerCase());

    if (source && source.lastModified !== provenance.lastModified) {
      throw new AppError(`Version v${source.number} changed on the platform after the file was pulled (${source.lastModifiedBy ?? 'unknown'}, ${source.lastModified ?? '—'}). Pull again and apply the change to the current content.`, 409);
    }

    const xml = readFileSync(path, 'utf8');
    const outline = extractOutline(xml);

    if (outline.scheduled.length > 0) {
      throw new AppError(`A process with a scheduled task is not pushed through MCP (saving would create a second scheduled job on the server): ${outline.scheduled.join('; ')}`, 403);
    }

    if (outline.events.length > 0) throw new AppError(`A process with an event listener is not pushed through MCP: ${outline.events.join('; ')}`, 403);
    if (MASK.test(xml)) throw new AppError("The file contains a masked value ('***'); pushing it would overwrite the real key on the server. Pull the file from the platform again.", 403);
    if (EXTERNAL_RESOURCE.test(xml)) throw new AppError('The file has an external form resource marked "Store"; on save the server would download and store a file from that address. This is not done through MCP.', 403);

    // Mistakes the publish validation does not see. What the saved version already has is not blamed on this change.
    const problems = preflight(xml);

    if (problems.length > 0) {
      const known = new Set(preflight(await this.read.readXml(version.id)));
      const added = problems.filter((x) => !known.has(x));

      if (added.length > 0) throw new AppError(`Not pushed: the file has ${added.length} problem(s) that would break the running process. Fix ALL of them in the file, then push once:\n${added.map((x) => `- ${x}`).join('\n')}`, 400);
    }

    this.ensureCooldown();

    const sha256 = hashOf(Buffer.from(xml, 'utf8'));
    const writeRecord = (storedSha: string | null): void =>
      writePushRecord({ environment: this.environment.name, processId: process.id, versionId: version.id, file: path, sha256, storedSha, time: new Date(this.clock()).toISOString() });

    // 3) Lock. The server sets the version to Editing on this call; the intent record is written first so the version is known to be ours even if the response is lost.
    this.markWriteStart();

    if (!previous) writeRecord(null);

    let first: { lockId: unknown; graph: string | null };

    try {
      first = await this.acquireLock(version);
    } catch (e) {
      // If the version did not become Editing, do not leave a stale intent record.
      if (!previous && (e instanceof AppError || (await this.fresh(version.id).catch(() => null))?.version.state !== 'Editing')) deletePushRecord(this.environment.name, version.id);

      throw e;
    }

    if (previous) await this.ensureOurs(version, previous, first.lockId, first.graph);

    // 4) Save (to the editing copy). Roll back on error.
    try {
      await this.rpc.call('ProcessVersions', 'saveGraph', { versionId: version.id, graph: xml, keepLocked: true });
    } catch (e) {
      const problem = await this.rollback(version);
      let rollbackNote = 'the version was rolled back (TestMode); no change remains on the server';

      if (problem !== null) {
        await this.releaseLock(first.lockId);
        writeRecord(null);
        rollbackNote = `the rollback failed too (${problem}); the version may be left in Editing. Retry with discard_push within 15 minutes or check on the platform`;
      }

      this.audit('push_process_error', { processId: process.id, versionId: version.id, error: (e as Error).message });

      throw new AppError(`Sunucu XML'i kabul etmedi: ${(e as Error).message} — ${rollbackNote}.`, e instanceof CodeaseError ? e.status : 502);
    }

    writeRecord(null);

    // 5-6) Read back what the server stored, release the lock.
    const notes: string[] = [];
    let stored: string | null = null;
    let lockId: unknown = first.lockId;

    try {
      const second = await this.acquireLock(version);

      lockId = second.lockId;
      stored = second.graph;
    } catch (e) {
      notes.push(`The content stored by the server could not be read back (${(e as Error).message}).`);
    }

    const lockProblem = await this.releaseLock(lockId);

    if (lockProblem) notes.push(lockProblem);

    // 7) Run the stored version through the rules too (the server may turn old formats into an active task), then compare.
    if (stored !== null) {
      let forbidden: string[] = [];

      try {
        const s = extractOutline(stored);

        forbidden = [...s.scheduled.map((z) => `scheduled task: ${z}`), ...s.events.map((o) => `event listener: ${o}`)];
      } catch {
        // unreadable content is reported below as a difference
      }

      if (forbidden.length > 0) {
        const problem = await this.rollback(version);

        throw new AppError(
          `The content stored by the server contains ${forbidden.join('; ')}. It is not saved through MCP; ${problem === null ? 'the push was rolled back' : `the push could NOT be rolled back (${problem}), check on the platform`}.`,
          403,
        );
      }
    }

    const diffs = stored === null ? [] : findDiffs(xml, stored);

    // 8) Platform validation (a dry run; does not touch the database).
    let validation: Validation[] = [];

    try {
      validation = await this.validate(process.id, version.id);
    } catch (e) {
      notes.push(`Platform validation could not be run (${(e as Error).message}); it will be retried before saving.`);
    }

    // Pushed content is used immediately by test flows; content that cannot be saved is not left on the server.
    let rolledBack = false;

    if (validation.length > 0) {
      const problem = await this.rollback(version);

      rolledBack = problem === null;

      if (problem !== null) notes.push(`The validation log was not empty, so the push was to be rolled back, but that failed (${problem}); retry with discard_push.`);
    }

    // 9) Record.
    if (!rolledBack) {
      writeRecord(stored === null ? null : hashOf(Buffer.from(stored, 'utf8')));

      const later = await this.fresh(version.id).catch(() => null);

      if (later && provenance.versionId.toLowerCase() === version.id.toLowerCase()) writeProvenance(path, { ...provenance, lastModified: later.version.lastModified, state: later.version.state });

      notes.push('Pushed content is used immediately by test flows of this version, even before it is saved.');

      if (!allVersions.some((s) => s.state === 'Active')) {
        notes.push('This process has no active version: the platform treats the newest test version as current, so newly started flows use the pushed content from now on.');
      }
    }

    this.audit('push_process', { processId: process.id, versionId: version.id, versionNumber: version.number, file: path, sha256, diff: diffs.length, validation: validation.length, rolledBack });

    return { diffs, compared: stored !== null, validation, rolledBack, notes };
  }

  async save(versionId: string): Promise<{ version: Version }> {
    this.ensureWritable();

    const { process, version } = await this.fresh(versionId);

    this.ensureFolderAllowed(process.folderPath);

    const pushRecord = this.record(version);

    if (!pushRecord) {
      throw new AppError(`There is no pending push made by this tool for v${version.number} (state: ${version.state}). Run push_process first.`, 409);
    }

    if (pushRecord.storedSha === null) {
      throw new AppError('At the last push the content stored by the server could not be compared with what was sent; what would be saved is unknown. Run push_process again.', 409);
    }

    if (!existsSync(pushRecord.file) || hashOf(readFileSync(pushRecord.file)) !== pushRecord.sha256) {
      throw new AppError(`The file changed after the push (${pushRecord.file}); the server content does not match the file. Run push_process again.`, 409);
    }

    this.ensureCooldown();
    this.markWriteStart();

    // Take the lock and verify under it: is the content to be saved the content we saw when pushing?
    const { lockId, graph } = await this.acquireLock(version);

    await this.ensureOurs(version, pushRecord, lockId, graph);

    let validation: Validation[];

    try {
      validation = await this.validate(process.id, version.id);
    } catch (e) {
      await this.releaseLock(lockId);

      throw e;
    }

    if (validation.length > 0) {
      await this.releaseLock(lockId);

      throw new AppError(
        `Platform validation is not empty; not saved. Saving would change the database schema or fail:\n${validation.map(validationLine).join('\n')}\n` +
          'Schema changes are not made through MCP; a person applies them on the platform with "Apply Changes". The push remains on the server; roll it back with discard_push.',
        409,
      );
    }

    const ok = await this.rpc.call<unknown>('ProcessVersions', 'commitGraph', { versionId: version.id });

    if (ok !== true) {
      await this.releaseLock(lockId);
      this.audit('save_process_error', { processId: process.id, versionId: version.id });

      throw new AppError('The server did not save the version (commitGraph returned false). The version remains in Editing; check the validation log again with push_process or roll back with discard_push.', 502);
    }

    deletePushRecord(this.environment.name, version.id);
    this.audit('save_process', { processId: process.id, versionId: version.id, versionNumber: version.number, sha256: pushRecord.sha256 });

    // The save happened; a read error after this must not report failure.
    const later = (await this.fresh(version.id).catch(() => null))?.version ?? { ...version, state: 'TestMode' as const };
    const provenance = readProvenance(pushRecord.file);

    if (provenance && provenance.versionId.toLowerCase() === version.id.toLowerCase()) {
      writeProvenance(pushRecord.file, { ...provenance, lastModified: later.lastModified, state: later.state, sha256: pushRecord.sha256 });
    }

    return { version: later };
  }

  async discard(versionId: string): Promise<void> {
    this.ensureWritable();

    const { process, version } = await this.fresh(versionId);

    this.ensureFolderAllowed(process.folderPath);

    const pushRecord = this.record(version);

    if (!pushRecord) {
      throw new AppError(`There is no pending push made by this tool for v${version.number} (state: ${version.state}); nothing to roll back.`, 409);
    }

    this.ensureCooldown();
    this.markWriteStart();

    // Before discarding, check under the lock: is the content to discard the content we pushed?
    const { lockId, graph } = await this.acquireLock(version);

    await this.ensureOurs(version, pushRecord, lockId, graph);

    const problem = await this.rollback(version);

    if (problem !== null) {
      await this.releaseLock(lockId);

      throw new AppError(`The push could not be rolled back: ${problem}`, 502);
    }

    this.read.clearCache();
    this.audit('discard_push', { processId: process.id, versionId: version.id, versionNumber: version.number });
  }

  /**
   * Activates a test (TestMode) version. The platform archives the previous active version of the process.
   * Refuses when there is a pending push, a scheduled task, an event listener or a non-empty validation log.
   */
  async activate(versionId: string): Promise<{ version: Version; previousActive: Version | null }> {
    this.ensureWritable();

    const { process, version } = await this.fresh(versionId);

    this.ensureFolderAllowed(process.folderPath);

    if (version.state === 'Active') throw new AppError(`Version v${version.number} is already active.`, 409);
    // With an unsaved push the version is in Editing; that is refused here too.
    if (version.state !== 'TestMode') throw new AppError(`Version v${version.number} is in state ${version.state}; only a saved test (TestMode) version can be activated.`, 403);

    const outline = extractOutline(await this.read.readXml(version.id));

    if (outline.scheduled.length > 0) throw new AppError(`A process with a scheduled task is not activated through MCP: ${outline.scheduled.join('; ')}`, 403);
    if (outline.events.length > 0) throw new AppError(`A process with an event listener is not activated through MCP: ${outline.events.join('; ')}`, 403);

    const previousActive = (await this.read.versions(process.id)).versions.find((s) => s.state === 'Active' && s.id !== version.id) ?? null;

    this.ensureCooldown();
    this.markWriteStart();

    const validation = await this.validate(process.id, version.id);

    if (validation.length > 0) {
      throw new AppError(`Platform validation is not empty; not activated:\n${validation.map(validationLine).join('\n')}`, 409);
    }

    await this.rpc.call<unknown>('ProcessVersions', 'changeState', { processId: process.id, versionId: version.id, state: 'Active' });

    this.audit('activate_version', { processId: process.id, versionId: version.id, versionNumber: version.number, previousActiveId: previousActive?.id ?? null });

    // Activation happened; a read error after this must not report failure.
    const later = (await this.fresh(version.id).catch(() => null))?.version ?? { ...version, state: 'Active' as const };
    const previousLater = previousActive
      ? ((await this.read.versions(process.id).catch(() => null))?.versions.find((s) => s.id === previousActive.id) ?? previousActive)
      : null;

    return { version: later, previousActive: previousLater };
  }

  /**
   * Archives an active or test (TestMode) version. Like the platform UI, it runs validation first.
   * Editing (a pending push or someone else's edit) and already archived versions are refused. There is no deletion.
   */
  async archive(versionId: string): Promise<{ version: Version; noActiveLeft: boolean }> {
    this.ensureWritable();

    const { process, version } = await this.fresh(versionId);

    this.ensureFolderAllowed(process.folderPath);

    const previousState = version.state;

    if (version.state === 'Archived') throw new AppError(`Version v${version.number} is already archived.`, 409);
    if (version.state !== 'Active' && version.state !== 'TestMode') {
      throw new AppError(`Version v${version.number} is in state ${version.state}; only an active or saved test (TestMode) version can be archived.`, 403);
    }

    this.ensureCooldown();
    this.markWriteStart();

    const validation = await this.validate(process.id, version.id);

    if (validation.length > 0) {
      throw new AppError(`Platform validation is not empty; not archived:\n${validation.map(validationLine).join('\n')}`, 409);
    }

    await this.rpc.call<unknown>('ProcessVersions', 'changeState', { processId: process.id, versionId: version.id, state: 'Archived' });

    this.audit('archive_version', { processId: process.id, versionId: version.id, versionNumber: version.number, previousState });

    // Archiving happened; a read error after this must not report failure.
    const later = (await this.fresh(version.id).catch(() => null))?.version ?? { ...version, state: 'Archived' as const };
    const remaining = await this.read.versions(process.id).catch(() => null);

    return { version: later, noActiveLeft: previousState === 'Active' && !!remaining && !remaining.versions.some((s) => s.state === 'Active') };
  }

  /**
   * Puts an active or archived version into test (TestMode) state. Like the platform UI, it runs validation first.
   * Editing versions and versions already in TestMode are refused.
   */
  async setTestMode(versionId: string): Promise<{ version: Version }> {
    this.ensureWritable();

    const { process, version } = await this.fresh(versionId);

    this.ensureFolderAllowed(process.folderPath);

    const previousState = version.state;

    if (version.state === 'TestMode') throw new AppError(`Version v${version.number} is already in test (TestMode) state.`, 409);
    if (version.state !== 'Active' && version.state !== 'Archived') {
      throw new AppError(`Version v${version.number} is in state ${version.state}; only an active or archived version can be put into test state.`, 403);
    }

    this.ensureCooldown();
    this.markWriteStart();

    const validation = await this.validate(process.id, version.id);

    if (validation.length > 0) {
      throw new AppError(`Platform validation is not empty; not put into test state:\n${validation.map(validationLine).join('\n')}`, 409);
    }

    await this.rpc.call<unknown>('ProcessVersions', 'changeState', { processId: process.id, versionId: version.id, state: 'TestMode' });

    this.audit('set_version_test', { processId: process.id, versionId: version.id, versionNumber: version.number, previousState });

    // The state changed; a read error after this must not report failure.
    const later = (await this.fresh(version.id).catch(() => null))?.version ?? { ...version, state: 'TestMode' as const };

    return { version: later };
  }

  /**
   * Starts a new work item in a process (the same call as the platform's "start" link). Startable steps come from the
   * folder's start list (getProcessStartInfo); when there are several, a step name is required. No form data is sent.
   */
  async startWorkItem(processId: string, step?: string): Promise<{ process: Process; step: string; versionId: string; testMode: boolean; workItemId: string }> {
    this.ensureWritable();

    const { process } = await this.read.versions(processId);

    this.ensureFolderAllowed(process.folderPath);

    const list = await this.rpc.call<unknown>('Domain', 'getProcessStartInfo', { folderId: process.folderId });
    const steps = (Array.isArray(list) ? list : [])
      .map((h) => (h ?? {}) as Record<string, unknown>)
      .filter((h) => String(h.processId ?? '').toLowerCase() === process.id.toLowerCase())
      .map((h) => ({ id: String(h.taskId ?? ''), name: String(h.taskName ?? ''), versionId: String(h.versionId ?? ''), testMode: h.testMode === true }));

    if (steps.length === 0) {
      throw new AppError(`Process "${process.name}" has no startable step (no current version, or the start step has no form).`, 404);
    }

    const wanted = step?.trim().toLowerCase();
    const fold = (v: string): string => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i').toLowerCase().trim();
    const exact = wanted ? steps.filter((a) => a.name.toLowerCase() === wanted || a.id.toLowerCase() === wanted) : steps;
    // accent- and case-insensitive fallback ("ayarlar" = "Ayarlar", "izin talebi" = "İzin Talebi")
    const selected = exact.length > 0 || !wanted ? exact : steps.filter((a) => fold(a.name) === fold(wanted));

    if (selected.length !== 1) {
      throw new AppError(
        `${wanted ? `Start step "${step}" not found` : 'There are several start steps; give step'}. Startable steps: ${steps.map((a) => a.name).join(', ')}.`,
        400,
      );
    }

    const target = selected[0];

    this.ensureCooldown();
    this.markWriteStart();

    const workItemId = await this.rpc.call<unknown>('Domain', 'initiateByProcess', { process: process.id, task: target.id, version: target.versionId });

    if (typeof workItemId !== 'string' || workItemId === '') throw new AppError('The server did not return a work item Id; check on the platform whether the work item started.', 502);

    this.audit('start_work_item', { processId: process.id, versionId: target.versionId, step: target.name, workItemId });

    return { process, step: target.name, versionId: target.versionId, testMode: target.testMode, workItemId };
  }

  /**
   * Writes field values into a work item's form and runs the chosen action (the same call as the platform's action button).
   * Fields are given as paths relative to the root element ("Description", "Lines/Line/Amount"); only elements already in the form are written, no new element is created.
   */
  async workItemAction(
    workItemId: string,
    action: string,
    fields: Record<string, string> = {},
    comment?: string,
    rows: RowAdd[] = [],
    deleteRows: RowDelete[] = [],
  ): Promise<{ process: Process; workItem: string; action: string; nextWorkItemCount: number | null; nextWorkItemIds: string[] }> {
    this.ensureWritable();
    this.ensureCooldown();

    const info = (await this.rpc.call<Record<string, unknown> | null>('WorkItems', 'getRenderInfo', { workItemId: workItemId })) ?? {};
    const lockId = info.lockId ?? null;
    const releaseLock = async (): Promise<void> => {
      if (lockId) await this.rpc.call('Locks', 'release', { id: lockId }).catch(() => undefined);
    };

    let ready: { process: Process; workItemName: string; actionId: string; actionName: string; xml: string };

    try {
      ready = await this.prepareWorkItem(info, action, fields, comment, rows, deleteRows);
    } catch (e) {
      await releaseLock();

      throw e;
    }

    this.markWriteStart();

    const result = await this.rpc
      .call<unknown>('WorkItems', 'commit', {
        commitInfo: { lockId: lockId ?? undefined, workItemId: workItemId, selectedActionId: ready.actionId, data: ready.xml, comments: comment ?? '' },
      })
      .catch((e: unknown) => {
        if (e instanceof CodeaseError && /No participant specified/i.test(e.message)) {
          throw new CodeaseError(`${e.message} The role of that step found no EXISTING user. First check your test data: every person value must be the Id of a real user (an invented Id gives exactly this error). Change the role only if the person values are real.`, e.httpStatus, e.code);
        }

        throw e;
      });

    this.audit('work_item_action', { processId: ready.process.id, workItemId, action: ready.actionName, fields: Object.keys(fields), rows: rows.map((r) => r.path), deletedRows: deleteRows.map((r) => `${r.path} where ${r.where.field}=${r.where.value}`) });

    return { process: ready.process, workItem: ready.workItemName, action: ready.actionName, nextWorkItemCount: Array.isArray(result) ? result.length : null, nextWorkItemIds: Array.isArray(result) ? result.filter((x): x is string => typeof x === 'string') : [] };
  }

  /**
   * Reads a work item's form (actions and the data XML below its root element) so a change can be planned. Opening a work item
   * takes an edit lock on the server; it is released again right away and nothing is written.
   */
  async inspectWorkItem(workItemId: string): Promise<{ process: Process; workItem: string; readOnly: boolean; actions: Array<{ name: string; requireComment: boolean }>; dataRoot: string; xml: string }> {
    this.ensureWritable();

    const info = (await this.rpc.call<Record<string, unknown> | null>('WorkItems', 'getRenderInfo', { workItemId: workItemId })) ?? {};
    const lockId = info.lockId ?? null;

    try {
      const versionId = String(info.processVersionId ?? '');

      if (!versionId) throw new AppError('Work item not found, or the server did not return its process.', 404);

      const { process } = await this.fresh(versionId);

      this.ensureFolderAllowed(process.folderPath);

      if (globalThis.process.env.CODEASE_MCP_DEBUG) console.error(`[render-info] keys=${Object.keys(info).join(',')} data=${Object.keys((info.data ?? {}) as object).join(',')}`);
      const workItemInfo = (info.workItem ?? {}) as Record<string, unknown>;
      const content = String(((info.data ?? {}) as Record<string, unknown>).contents ?? '');
      const rootName = String(info.dataRoot ?? '');
      const doc = new DOMParser().parseFromString(content, 'text/xml');
      const dataRoot = doc.documentElement && rootName ? childElement(doc.documentElement, rootName) : null;
      const actions = (Array.isArray(info.actions) ? info.actions : []).map((a) => (a ?? {}) as Record<string, unknown>);

      return {
        process,
        workItem: String(workItemInfo.caption ?? workItemInfo.name ?? ''),
        readOnly: info.isReadOnly === true,
        actions: actions.map((a) => ({ name: String(a.name ?? ''), requireComment: a.requireComment === true })),
        dataRoot: rootName,
        xml: dataRoot ? new XMLSerializer().serializeToString(dataRoot) : '',
      };
    } finally {
      if (lockId) await this.rpc.call('Locks', 'release', { id: lockId }).catch(() => undefined);
    }
  }

  private async prepareWorkItem(
    info: Record<string, unknown>,
    action: string,
    fields: Record<string, string>,
    comment?: string,
    rows: RowAdd[] = [],
    deleteRows: RowDelete[] = [],
  ): Promise<{ process: Process; workItemName: string; actionId: string; actionName: string; xml: string }> {
    const versionId = String(info.processVersionId ?? '');

    if (!versionId) throw new AppError('Work item not found, or the server did not return its process.', 404);

    const { process } = await this.fresh(versionId);

    this.ensureFolderAllowed(process.folderPath);

    const workItemInfo = (info.workItem ?? {}) as Record<string, unknown>;
    const workItemName = String(workItemInfo.caption ?? workItemInfo.name ?? '');

    if (info.isReadOnly === true) throw new AppError(`Work item "${workItemName}" is read-only for this user; no action can be taken.`, 403);

    const actions = (Array.isArray(info.actions) ? info.actions : []).map((a) => (a ?? {}) as Record<string, unknown>);
    const wanted = action.trim().toLowerCase();
    const selected = actions.find((a) => String(a.name ?? '').toLowerCase() === wanted || String(a.id ?? '').toLowerCase() === wanted);

    if (!selected) {
      throw new AppError(`There is no action "${action}". Actions of this work item: ${actions.map((a) => String(a.name ?? '')).join(', ') || '(none)'}.`, 400);
    }

    if (selected.requireComment === true && !comment?.trim()) throw new AppError(`Action "${String(selected.name)}" requires a comment; give comment.`, 400);

    const content = String(((info.data ?? {}) as Record<string, unknown>).contents ?? '');
    const doc = new DOMParser().parseFromString(content, 'text/xml');
    const rootName = String(info.dataRoot ?? '');
    const formRoot = doc.documentElement;
    const dataRoot = formRoot && rootName ? childElement(formRoot, rootName) : null;

    if (!dataRoot) throw new AppError(`Root element "${rootName || '(no root)'}" not found in the work item data.`, 502);

    // New table rows first, so that `fields` paths such as "Lines/Line[2]/Amount" can address them.
    for (const row of rows) addRow(doc, dataRoot, row);
    for (const row of deleteRows) markRowDeleted(dataRoot, row);

    for (const [path, value] of Object.entries(fields)) {
      const elem = findPath(dataRoot, path);

      if (!elem || elem === dataRoot) throw new AppError(`Field "${path}" is not in the work item data; only fields already in the form are written.`, 400);

      while (elem.firstChild) elem.removeChild(elem.firstChild);
      elem.appendChild(doc.createTextNode(value));
    }

    return { process, workItemName, actionId: String(selected.id), actionName: String(selected.name), xml: new XMLSerializer().serializeToString(doc) };
  }
}

/** A table row to add to a work item's form data: `path` is the repeating element ("Settings/LeaveTypes/LeaveType"), `values` its fields relative to the row. */
export interface RowAdd {
  path: string;
  values?: Array<{ field: string; value: string }>;
}

/** A table row to delete: the platform's "Delete" button marks the row `State="Deleted"` and the step's import removes it from the database. */
export interface RowDelete {
  /** The repeating element that is one table row, relative to the root element (e.g. "Companies/Company/LeaveTypes/Type"). */
  path: string;
  /** Picks the row: the field (relative to the row, e.g. "Code") whose text equals `value` (case- and accent-insensitive). */
  where: { field: string; value: string };
}

const fold = (v: string): string => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i').toLowerCase().trim();

/** Marks the one row that matches as deleted (State="Deleted"); no match or several matches is an error that says what was found. */
function markRowDeleted(dataRoot: XElement, row: RowDelete): void {
  const chunks = pathChunks(row.path ?? '');

  if (chunks.length === 0 || !row.where?.field) throw new AppError('A row to delete needs a path (the repeating element) and where.field / where.value.', 400);

  const name = chunkOf(chunks[chunks.length - 1]).name;
  const parentPath = chunks.slice(0, -1).join('/');
  const parent = parentPath ? findPath(dataRoot, parentPath) : dataRoot;

  if (!parent) throw new AppError(`Cannot delete from "${row.path}": the container "${parentPath}" is not in the work item data.`, 400);

  const candidates = childElements(parent).filter((e) => e.nodeName === name && e.getAttribute('State') !== 'Deleted');
  const valueOf = (e: XElement): string | null => findPath(e, row.where.field)?.textContent ?? null;
  const hits = candidates.filter((e) => valueOf(e) !== null && fold(valueOf(e)!) === fold(row.where.value));

  if (hits.length !== 1) {
    const sample = candidates.slice(0, 12).map((e) => valueOf(e) ?? '?').join(', ');

    throw new AppError(
      hits.length === 0
        ? `No "${name}" row has ${row.where.field} = "${row.where.value}". Rows in the form (${row.where.field}): ${sample || '(none)'}. The form may not list every database row; use get_work_item.`
        : `${hits.length} "${name}" rows have ${row.where.field} = "${row.where.value}"; use a more specific field (such as Id).`,
      400,
    );
  }

  hits[0].setAttribute('State', 'Deleted');
}

/** The `index`-th (1-based) child element of `parent` named `name`. */
function childElement(parent: XElement, name: string, index = 1): XElement | null {
  let seen = 0;

  for (let n = parent.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 1 && (n as XElement).nodeName === name && ++seen === index) return n as XElement;
  }

  return null;
}

const pathChunks = (path: string): string[] => path.split('/').map((p) => p.trim()).filter(Boolean);

/** "Name" or "Name[2]" (1-based position among same-named siblings). */
function chunkOf(chunk: string): { name: string; index: number } {
  const m = /^(.+?)\[(\d+)\]$/.exec(chunk);

  return m ? { name: m[1].trim(), index: Math.max(1, Number(m[2])) } : { name: chunk, index: 1 };
}

/** Follows a path of element names below `root` ("Lines/Line[2]/Amount"); null when any step is missing. */
function findPath(root: XElement, path: string): XElement | null {
  let elem: XElement | null = root;

  for (const chunk of pathChunks(path)) {
    const { name, index } = chunkOf(chunk);

    elem = elem ? childElement(elem, name, index) : null;
  }

  return elem;
}

const childElements = (parent: XElement): XElement[] => {
  const out: XElement[] = [];

  for (let n = parent.firstChild; n; n = n.nextSibling) if (n.nodeType === 1) out.push(n as XElement);

  return out;
};

/** Empties a copied row: text of leaf elements and attribute values are cleared; the structure stays. */
function clearRow(row: XElement): void {
  for (let i = 0; i < row.attributes.length; i++) row.attributes[i].value = '';

  const children = childElements(row);

  if (children.length === 0) {
    while (row.firstChild) row.removeChild(row.firstChild);

    return;
  }

  for (const child of children) clearRow(child);
}

/**
 * Appends a row to a repeating element. With an existing sibling the row is a structural copy of the last one (values cleared),
 * so every field the form expects is present; without one it is built from the given fields. Only here may elements be created.
 */
function addRow(doc: XDocument, dataRoot: XElement, row: RowAdd): void {
  const chunks = pathChunks(row.path ?? '');

  if (chunks.length === 0) throw new AppError('A row needs a path (the repeating element, e.g. "LeaveTypes/LeaveType").', 400);

  const name = chunkOf(chunks[chunks.length - 1]).name;
  const parentPath = chunks.slice(0, -1).join('/');
  const parent = parentPath ? findPath(dataRoot, parentPath) : dataRoot;

  if (!parent) {
    throw new AppError(
      `Cannot add a row to "${row.path}": the container "${parentPath}" is not in the work item data. Add the parent row first (rows path = its repeating element) and put this row's fields inside it as "<child>/<field>" paths (e.g. field "${chunks.slice(Math.max(chunks.length - 2, 0)).join('/')}/<field>").`,
      400,
    );
  }

  // A child row marked "@State" = "Deleted" inside a new parent row: the parent needs its real key (Id), otherwise the import would create an empty parent row.
  const values = row.values ?? [];
  const marksChild = values.some((v) => /\/@State$/.test(v.field.trim()));
  const parentId = values.find((v) => v.field.trim() === 'Id');

  if (marksChild && parentId && parentId.value.trim() === '') {
    throw new AppError(`The parent row "${row.path}" needs its real Id (and key fields): copy them from query_data of the parent table. An empty parent would create an empty row.`, 400);
  }

  const siblings = childElements(parent).filter((e) => e.nodeName === name);
  const last = siblings[siblings.length - 1];
  let created: XElement;

  if (last) {
    created = last.cloneNode(true) as XElement;
    clearRow(created);
  } else {
    created = doc.createElement(name);
  }

  for (const { field, value } of row.values ?? []) {
    let target: XElement | null = created;
    const chunks = pathChunks(field);
    // A last chunk "@State" sets an attribute of the element before it (e.g. "LeaveTypes/Type/@State" = "Deleted": the row is deleted when the step saves).
    const attribute = chunks.length > 0 && chunks[chunks.length - 1].startsWith('@') ? chunks.pop()!.slice(1) : null;

    for (const chunk of chunks) {
      const { name: part, index } = chunkOf(chunk);
      let next: XElement | null = target ? childElement(target, part, index) : null;

      if (!next && target && !last) {
        next = doc.createElement(part);
        target.appendChild(next);
      }

      target = next;
    }

    if (attribute && target) {
      if (!/^[A-Za-z][\w.-]*$/.test(attribute)) throw new AppError(`"${attribute}" is not a valid attribute name.`, 400);

      target.setAttribute(attribute, value);
      continue;
    }

    if (!target || target === created) {
      const known = childElements(created).map((e) => e.nodeName);

      throw new AppError(`Field "${field}" is not in a "${name}" row.${known.length > 0 ? ` Fields of a row: ${known.join(', ')}.` : ''}`, 400);
    }

    while (target.firstChild) target.removeChild(target.firstChild);
    target.appendChild(doc.createTextNode(value));
  }

  if (last) parent.insertBefore(created, last.nextSibling);
  else parent.appendChild(created);
}
