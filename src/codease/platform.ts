import { randomUUID } from 'node:crypto';
import { findEnvironment, readToken } from '../config.ts';
import { AppError, CodeaseError } from '../errors.ts';
import { RpcClient, type RpcTransport } from './rpc.ts';
import { ReadOnlyRpc } from './read-only.ts';

export type VersionState = 'Active' | 'TestMode' | 'Editing' | 'Archived' | 'Bilinmiyor';

export interface Folder {
  id: string;
  name: string;
  /** "Parent / Child" */
  path: string;
}

export interface Process {
  id: string;
  name: string;
  folderId: string;
  folderPath: string;
}

export interface Version {
  id: string;
  processId: string;
  number: string;
  state: VersionState;
  description: string;
  editable: boolean;
  lastModified: string | null;
  lastModifiedBy: string | null;
}

/** ProcessVersionState (Src/CodEase.Workflow/Business/ProcessVersionState.cs). */
const STATES: Record<string, VersionState> = { '0': 'Active', '1': 'TestMode', '2': 'Editing', '9': 'Archived' };
const STATE_NAMES: readonly VersionState[] = ['Active', 'TestMode', 'Editing', 'Archived'];

const CACHE_MS = 30_000;
/** The whole process index (every folder) is slow to build, so it is kept longer; clearCache() drops it. */
const INDEX_MS = 5 * 60_000;

const loginCommand = (environment: string): string => `npm run login -- ${environment}`;

function stateOf(value: unknown): VersionState {
  if (typeof value === 'number') return STATES[String(value)] ?? 'Bilinmiyor';

  if (typeof value === 'string') {
    return STATES[value] ?? STATE_NAMES.find((d) => d.toLowerCase() === value.toLowerCase()) ?? 'Bilinmiyor';
  }

  return 'Bilinmiyor';
}

function versionNumber(value: unknown): string {
  if (value && typeof value === 'object') {
    const n = value as { major?: unknown; minor?: unknown; revision?: unknown };

    return [n.major ?? 0, n.minor ?? 0, n.revision ?? 0].join('.');
  }

  return value === null || value === undefined ? '' : String(value);
}

function displayName(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;

  if (typeof value === 'object') {
    const k = value as { caption?: unknown; name?: unknown; id?: unknown };
    const name = k.caption ?? k.name ?? k.id;

    return name === null || name === undefined ? null : String(name);
  }

  return String(value);
}

const text = (value: unknown): string => (value === null || value === undefined ? '' : String(value));

interface RawFolder {
  id: unknown;
  name: unknown;
  folders?: RawFolder[] | null;
}

/** Reads the processes of an environment. Contains no writing call; the transport below rejects them as well. */
export class Platform {
  private readonly cache = new Map<string, { time: number; promise: Promise<unknown> }>();
  private index: { time: number; promise: Promise<Process[]> } | null = null;

  constructor(
    private readonly rpc: RpcTransport,
    private readonly environmentName: string,
    private readonly clock: () => number = Date.now,
  ) {}

  /** Called before and after write operations: subsequent reads come from the server. */
  clearCache(): void {
    this.cache.clear();
    this.index = null;
  }

  /** Caches the promise: identical concurrent requests collapse into one call; errors are not cached. */
  private call<T>(service: string, method: string, params: Record<string, unknown>, useCache: boolean): Promise<T> {
    if (!useCache) return this.push<T>(service, method, params);

    const key = `${service}/${method}:${JSON.stringify(params)}`;
    const cached = this.cache.get(key);

    if (cached && this.clock() - cached.time < CACHE_MS) return cached.promise as Promise<T>;

    const promise = this.push<T>(service, method, params);

    this.cache.set(key, { time: this.clock(), promise });
    promise.catch(() => {
      if (this.cache.get(key)?.promise === promise) this.cache.delete(key);
    });

    return promise;
  }

  private async push<T>(service: string, method: string, params: Record<string, unknown>): Promise<T> {
    try {
      return await this.rpc.call<T>(service, method, params);
    } catch (e) {
      if (e instanceof CodeaseError && e.httpStatus === 401) {
        throw new AppError(`The "${this.environmentName}" session is invalid or has expired. Run this in a terminal: ${loginCommand(this.environmentName)}`, 401);
      }

      throw e;
    }
  }

  async folders(): Promise<Folder[]> {
    const tree = await this.call<{ folders?: RawFolder[] | null } | null>(
      'Folders',
      'getFolderTree',
      { parentId: null, recursive: true, hideHomePage: true },
      true,
    );
    const result: Folder[] = [];

    const walk = (list: RawFolder[] | null | undefined, parent: string): void => {
      for (const k of list ?? []) {
        const path = parent ? `${parent} / ${text(k.name)}` : text(k.name);

        result.push({ id: text(k.id), name: text(k.name), path });
        walk(k.folders, path);
      }
    };

    walk(tree?.folders, '');

    return result;
  }

  async processes(folderId?: string): Promise<Process[]> {
    if (folderId) return this.processesOf(folderId);

    if (this.index && this.clock() - this.index.time < INDEX_MS) return this.index.promise;

    const promise = this.processesOf();

    this.index = { time: this.clock(), promise };
    promise.catch(() => {
      if (this.index?.promise === promise) this.index = null;
    });

    return promise;
  }

  /** Names of the steps a user can start in a process (the folder's start list); read only. */
  async startSteps(process: Process): Promise<Array<{ name: string; testMode: boolean }>> {
    const list = await this.call<unknown>('Domain', 'getProcessStartInfo', { folderId: process.folderId }, true);

    return (Array.isArray(list) ? list : [])
      .map((h) => (h ?? {}) as Record<string, unknown>)
      .filter((h) => String(h.processId ?? '').toLowerCase() === process.id.toLowerCase())
      .map((h) => ({ name: String(h.taskName ?? ''), testMode: h.testMode === true }));
  }

  private async processesOf(folderId?: string): Promise<Process[]> {
    const folders = await this.folders();
    const selected = folderId ? folders.filter((k) => k.id.toLowerCase() === folderId.toLowerCase()) : folders;

    if (folderId && selected.length === 0) throw new AppError(`Folder not found: ${folderId}`, 404);

    const result: Process[] = [];

    for (const folder of selected) {
      const list = await this.call<Array<{ id: unknown; name: unknown }> | null>('Folders', 'listProcesses', { folderId: folder.id }, true);

      for (const s of list ?? []) result.push({ id: text(s.id), name: text(s.name), folderId: folder.id, folderPath: folder.path });
    }

    return result;
  }

  async versions(processId: string): Promise<{ process: Process; versions: Version[] }> {
    const raw = await this.call<{ id: unknown; name: unknown; folderId: unknown; versions?: Array<Record<string, unknown>> | null } | null>(
      'Processes',
      'get',
      { id: processId },
      true,
    );

    if (!raw) throw new AppError(`Process not found: ${processId}`, 404);

    const folderId = text(raw.folderId);
    const folder = (await this.folders()).find((k) => k.id.toLowerCase() === folderId.toLowerCase());

    return {
      process: { id: text(raw.id), name: text(raw.name), folderId, folderPath: folder?.path ?? '' },
      versions: (raw.versions ?? []).filter((v) => v !== null && typeof v === 'object').map((v) => ({
        id: text(v.id),
        processId: text(v.processId) || text(raw.id),
        number: versionNumber(v.number),
        state: stateOf(v.state),
        description: text(v.description),
        editable: v.editAllowed !== false,
        lastModified: v.lastUpdateDate ? text(v.lastUpdateDate) : null,
        lastModifiedBy: displayName(v.lastUpdatedBy),
      })),
    };
  }

  /** Finds the process and version info from a version Id (ProcessVersions.get → Processes.get). */
  /**
   * Reads rows of a data store table (`DataStore/ExecuteQuery`; the platform runs it as a read: GetData). Referrer names a process
   * version so the platform can check the user's right to it. Returns the platform's table as it came (columns and rows).
   */
  async queryData(q: { versionId: string; schema: string; table: string; columns: string[]; where?: Array<{ column: string; comparison?: string; value: string }>; limit?: number }): Promise<unknown> {
    const esc = (v: string): string => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const name = /^[A-Za-z_][A-Za-z0-9_.]*$/;

    for (const n of [q.schema, q.table, ...q.columns, ...(q.where ?? []).map((w) => w.column)]) {
      if (!name.test(n)) throw new AppError(`"${n}" is not a valid schema, table or column name.`, 400);
    }

    // The platform's ComparisonOperator values; the usual names (NotEquals, Contains, StartsWith) are accepted and translated.
    const comparisons = new Set(['Equals', 'Different', 'LessThan', 'GreaterThan', 'LessThanOrEqualTo', 'GreaterThanOrEqualTo', 'Like']);
    const where = (q.where ?? []).map((w) => {
      let comparison = w.comparison ?? 'Equals';
      let value = w.value;

      if (comparison === 'NotEquals') comparison = 'Different';
      else if (comparison === 'Contains') { comparison = 'Like'; value = `%${value}%`; }
      else if (comparison === 'StartsWith') { comparison = 'Like'; value = `${value}%`; }

      if (!comparisons.has(comparison)) throw new AppError(`Unknown comparison "${w.comparison}"; use one of Equals, Different, LessThan, GreaterThan, LessThanOrEqualTo, GreaterThanOrEqualTo, Like (% is the wildcard), Contains, StartsWith.`, 400);

      return `<Criteria Name="${esc(w.column)}" Comparison="${comparison}" Condition="And"><Value>${esc(value)}</Value></Criteria>`;
    });
    const limit = Math.min(Math.max(Math.trunc(q.limit ?? 50), 1), 200);
    const xml =
      `<Query Id="${randomUUID()}" MaxLength="${limit}">` +
      `<Parameters><TargetSchema>${esc(q.schema)}</TargetSchema><TargetTable>${esc(q.table)}</TargetTable><Referrer>processVersion/${esc(q.versionId)}</Referrer></Parameters>` +
      `<Columns>${q.columns.map((c) => `<Column Name="${esc(c)}"/>`).join('')}</Columns>` +
      (where.length > 0 ? `<Where><Criteria>${where.join('')}</Criteria></Where>` : '') +
      '</Query>';

    return this.call<unknown>('DataStore', 'executeQuery', { queryXml: xml }, false);
  }

  async findVersion(versionId: string): Promise<{ process: Process; version: Version }> {
    const raw = await this.call<{ processId?: unknown } | null>('ProcessVersions', 'get', { id: versionId }, true);

    if (!raw || !raw.processId) throw new AppError(`Version not found: ${versionId}`, 404);

    const { process, versions } = await this.versions(text(raw.processId));
    const version = versions.find((s) => s.id.toLowerCase() === versionId.toLowerCase());

    if (!version) throw new AppError(`Version not found: ${versionId} (not among the versions of process "${process.name}").`, 404);

    return { process, version };
  }

  /**
   * The saved XML of the version. With `readOnly: true` no lock is taken and the version state does not change
   * (ProcessVersionManager.EditGraph). The server still requires write permission and EditAllowed.
   */
  async readXml(versionId: string): Promise<string> {
    let response: { graph?: unknown; Graph?: unknown } | null;

    try {
      response = await this.call<{ graph?: unknown; Graph?: unknown } | null>(
        'ProcessVersions',
        'editGraph',
        { versionId: versionId, format: true, readOnly: true },
        false,
      );
    } catch (e) {
      if (e instanceof CodeaseError) {
        throw new AppError(
          `${e.message} — Note: reading a process also requires write permission on it, and the version must be open for editing.`,
          e.status,
        );
      }

      throw e;
    }

    const xml = response?.graph ?? response?.Graph;

    if (typeof xml !== 'string' || !xml.trim()) throw new AppError(`The server returned empty content for version ${versionId}.`, 502);

    return xml;
  }
}

/** Environment name → a Platform using the stored token, behind the read-only gate. Never tries to log in by itself. */
export function openPlatform(environmentName: string, fetchImpl?: typeof fetch): Platform {
  const environment = findEnvironment(environmentName);
  const token = readToken(environment.name);

  if (!token) throw new AppError(`Not logged in to "${environment.name}". Run this in a terminal: ${loginCommand(environment.name)}`, 401);

  const client = new RpcClient({ baseUrl: environment.address, token, ...(fetchImpl ? { fetchImpl } : {}) });

  return new Platform(new ReadOnlyRpc(client), environment.name);
}
