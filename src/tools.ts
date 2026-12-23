import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { tool, type ToolRegistrar } from './tool-registry.ts';
import { registerFileTools } from './file-tools.ts';
import { registerInfoTools } from './info-tools.ts';

export { tool };
import { getContext } from './context.ts';
import { resolveInside } from './paths.ts';
import { rootDir, findEnvironment, readEnvironments, readToken } from './config.ts';
import { savePulledFile, readProvenance } from './workspace.ts';
import { openConnection } from './connection.ts';
import type { Platform, Process } from './codease/platform.ts';
import { validationLine, type RowAdd, type RowDelete, type Writer } from './codease/writer.ts';
import { AppError } from './errors.ts';
import { searchKey, plain } from './text.ts';
import { extractOutline, outlineText } from './outline.ts';
import { describeForm } from './describe-form.ts';
import { registerBuilderTools } from './builder-tools.ts';
import { looksTurkish } from './localization.ts';

/** The part of the platform the tools use; tests pass a fake. */
export type PlatformPort = Pick<Platform, 'folders' | 'processes' | 'versions' | 'findVersion' | 'readXml' | 'queryData' | 'startSteps'>;

/** The part of the writer the write tools use; all checks live in Writer. */
export type WriterPort = Pick<Writer, 'createFolder' | 'createProcess' | 'openVersion' | 'push' | 'save' | 'discard' | 'activate' | 'archive' | 'setTestMode' | 'startWorkItem' | 'workItemAction' | 'inspectWorkItem'>;

export interface Dependencies {
  /** For tests: when neither is given, a real connection is opened. */
  openPlatform?: (environmentName: string) => PlatformPort;
  openWriter?: (environmentName: string) => WriterPort;
}

const LIST_LIMIT = 200;

/** In a web session (a context exists) file paths resolve only inside the session's work folder; in stdio mode any path is allowed (previous behaviour). */
function filePathFor(file: string): string {
  return getContext() ? resolveInside(join(rootDir(), 'work'), file) : resolve(file);
}
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true } as const;
const WRITES = { readOnlyHint: false, destructiveHint: false, idempotentHint: false } as const;
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false } as const;

async function findProcess(platform: PlatformPort, wanted: string): Promise<string> {
  if (GUID.test(wanted.trim())) return wanted.trim();

  const key = searchKey(wanted, 'process');
  const all = await platform.processes();
  const byId = all.find((s) => s.id.toLowerCase() === wanted.trim().toLowerCase());

  if (byId) return byId.id;

  const full = all.filter((s) => plain(s.name) === key);
  const candidates = full.length > 0 ? full : all.filter((s) => plain(s.name).includes(key));

  if (candidates.length === 1) return candidates[0].id;

  if (candidates.length === 0) throw new AppError(`No process named "${wanted}" was found. Check with list_processes.`, 404);

  throw new AppError(
    `"${wanted}" matches more than one process; try again with the process Id:\n${candidates
      .slice(0, 20)
      .map(processLine)
      .join('\n')}`,
  );
}

const processLine = (s: Process): string => `${s.folderPath || '—'} · ${s.name} · ${s.id}`;

export function buildServer(deps?: Dependencies): McpServer;
export function buildServer<K extends ToolRegistrar>(deps: Dependencies, record: K): K;
export function buildServer(deps: Dependencies = {}, record?: ToolRegistrar): McpServer | ToolRegistrar {
  const fake = deps.openPlatform !== undefined || deps.openWriter !== undefined;
  const noWriter = (): never => {
    throw new AppError('The write side was not opened.', 500);
  };
  const makeConnection = (environmentName: string): { platform: PlatformPort; writer: () => WriterPort } => {
    if (!fake) {
      const b = openConnection(environmentName);

      return { platform: b.platform, writer: () => b.writer };
    }

    let writer: WriterPort | undefined;

    return {
      platform: deps.openPlatform ? deps.openPlatform(environmentName) : (noWriter() as PlatformPort),
      writer: () => (writer ??= deps.openWriter ? deps.openWriter(environmentName) : noWriter()),
    };
  };
  /**
   * One connection per environment: the cache, the "one request at a time" queue and the delay between writes are shared
   * between tool calls. When the token changes (a new login) the connection is reopened.
   */
  const openConnections = new Map<string, { token: string | null; connection: ReturnType<typeof makeConnection> }>();
  /** Validates the environment name (no connection is opened for an unknown environment), then opens the connection. */
  const open = (environmentName: string): { environment: ReturnType<typeof findEnvironment>; platform: PlatformPort; writer: () => WriterPort } => {
    const environment = findEnvironment(environmentName);
    const token = readToken(environment.name);
    const cached = openConnections.get(environment.name);

    // The configuration is part of the key too: if writeFolders changes (e.g. writing is turned off) the old connection is not reused.
    const key = `${token ?? ''}\n${JSON.stringify(environment)}`;

    if (cached && cached.token === key) return { environment, ...cached.connection };

    const connection = makeConnection(environment.name);

    openConnections.set(environment.name, { token: key, connection });

    return { environment, ...connection };
  };

  // ToolCollector accepts the same registerTool shape as McpServer; tool bodies are type-checked against McpServer.
  const server = (record ?? new McpServer({ name: 'codease', version: '0.2.0' })) as McpServer;

  server.registerTool(
    'list_environments',
    { description: 'Lists the configured CodEase environments and their login state.', annotations: READ_ONLY },
    tool<unknown>(() => {
      const environments = readEnvironments();

      if (environments.length === 0) {
        return `No environments are defined. Create ${join(rootDir(), 'environments.json')}. Example:\n{ "environments": { "example": { "address": "https://example.codease.io/", "user": "first.last", "writeFolders": [] } } }`;
      }

      return environments
        .map((o) => `${o.name} · ${o.address} · ${readToken(o.name) ? 'logged in' : `not logged in (in a terminal: npm run login -- ${o.name})`}`)
        .join('\n');
    }),
  );

  server.registerTool(
    'list_processes',
    {
      description: 'Lists the processes of an environment with folder path, name and Id. With many results, narrow down with folder or search.',
      inputSchema: {
        environment: z.string().describe('Environment name (see list_environments)'),
        folder: z.string().optional().describe('Folder name or part of its path'),
        search: z.string().optional().describe('Text to search for in the process name'),
      },
      annotations: READ_ONLY,
    },
    tool<{ environment: string; folder?: string; search?: string }>(async ({ environment, folder, search }) => {
      const { platform } = open(environment);
      let processes: Process[];

      if (folder?.trim()) {
        const key = searchKey(folder, 'folder');
        const folders = (await platform.folders()).filter((k) => plain(k.path).includes(key));

        if (folders.length === 0) return `No folder matches "${folder}".`;

        processes = [];

        for (const k of folders) processes.push(...(await platform.processes(k.id)));
      } else {
        processes = await platform.processes();
      }

      if (search?.trim()) {
        const key = searchKey(search, 'search');

        processes = processes.filter((s) => plain(s.name).includes(key));
      }

      if (processes.length === 0) return 'No processes found.';

      const lines = processes.slice(0, LIST_LIMIT).map(processLine);

      if (processes.length > LIST_LIMIT) {
        lines.push(`… showing the first ${LIST_LIMIT} of ${processes.length} processes. Narrow down with folder or search.`);
      }

      return ['Folder · Process · Process Id', ...lines].join('\n');
    }),
  );

  server.registerTool(
    'list_versions',
    {
      description: 'Lists the versions of a process: number, state (Active/TestMode/Editing/Archived), last modified by, version Id.',
      inputSchema: {
        environment: z.string().describe('Environment name'),
        process: z.string().describe('Process Id or process name'),
      },
      annotations: READ_ONLY,
    },
    tool<{ environment: string; process: string }>(async ({ environment, process }) => {
      const { platform } = open(environment);
      const result = await platform.versions(await findProcess(platform, process));

      if (result.versions.length === 0) return `Process "${result.process.name}" has no versions.`;

      return [
        `Process: ${result.process.name} (${result.process.folderPath || '—'}) · ${result.process.id}`,
        'Version · State · Description · Last modified by · Date · Version Id',
        ...result.versions.map((s) =>
          [`v${s.number}`, s.state + (s.editable ? '' : ' (not editable)'), s.description || '—', s.lastModifiedBy ?? '—', s.lastModified ?? '—', s.id].join(' · '),
        ),
      ].join('\n');
    }),
  );

  server.registerTool(
    'pull_process',
    {
      description:
        'Downloads the XML of a version into the local work folder (changes nothing on the server) and returns its outline. ' +
        'The XML is not put in the response; read it from the file path. The file may contain real API keys: do not copy it into a git repository.',
      inputSchema: {
        environment: z.string().describe('Environment name'),
        version: z.string().describe('Version Id (see list_versions)'),
      },
      annotations: READ_ONLY,
    },
    tool<{ environment: string; version: string }>(async ({ environment: environmentName, version: versionId }) => {
      const { environment, platform } = open(environmentName);
      const { process, version } = await platform.findVersion(versionId.trim());
      const xml = await platform.readXml(version.id);
      const record = savePulledFile(environment, process, version, xml);
      let outline: string;

      try {
        outline = outlineText(extractOutline(xml));
      } catch (e) {
        outline = `Could not extract the outline: ${(e as Error).message}`;
      }

      return [
        `File: ${record.file}`,
        `Source: ${environment.name} · ${process.name} · v${version.number} · ${version.state}${version.state === 'Active' ? ' (active version; only read, nothing changed on the server)' : ''}`,
        ...(record.note ? [`Note: ${record.note}`] : []),
        'Warning: the file may contain real keys; do not copy it into a repository.',
        '',
        outline,
      ].join('\n');
    }),
  );

  server.registerTool(
    'process_outline',
    {
      description:
        'Extracts the outline of a local process XML file: pools, steps, actions and their targets, roles, forms, where scripts are (with line numbers). ' +
        'For a large process, pass a pool name to get the details of a single pool.',
      inputSchema: {
        file: z.string().describe('Full path of the XML file'),
        pool: z.string().optional().describe('Details of this pool only'),
      },
      annotations: READ_ONLY,
    },
    tool<{ file: string; pool?: string }>(({ file, pool }) => {
      const path = filePathFor(file);

      if (!existsSync(path)) throw new AppError(`File not found: ${path}`, 404);

      const provenance = readProvenance(path);
      const source = provenance
        ? `Source: ${provenance.environment} · ${provenance.processName} · v${provenance.versionNumber} · ${provenance.state} · pulled ${provenance.pulledAt}`
        : 'Source: no provenance (this file was not pulled with pull_process).';

      return [source, '', outlineText(extractOutline(readFileSync(path, 'utf8')), pool?.trim() ? { pool } : {})].join('\n');
    }),
  );

  // --- Write tools. All go through Writer; when the environment has no writeFolders, all are rejected. ---

  const RULES =
    'Works only on processes in the folders of the environment that are open for writing (environments.json → writeFolders). These tools cannot delete; state changes only through activate_version, archive_version and set_version_test.';

  server.registerTool(
    'create_folder',
    {
      description: `Creates an application folder (e.g. "Test Terminal" or "Test Terminal / Hiring") and returns its path and Id; an existing folder is returned unchanged. The path must be open for writing: a top-level folder can only be created if its name is listed in writeFolders. ${RULES}`,
      inputSchema: {
        environment: z.string().describe('Environment name'),
        folder: z.string().describe('Full path of the folder to create, parent first (e.g. "Test Terminal / Hiring")'),
      },
      annotations: WRITES,
    },
    tool<{ environment: string; folder: string }>(async ({ environment, folder }) => {
      const result = await open(environment).writer().createFolder(folder);

      return `${result.created ? 'Folder created' : 'Folder already exists'}: ${result.path} · ${result.id}`;
    }),
  );

  server.registerTool(
    'create_process',
    {
      description: `Creates a new, empty process in a folder open for writing (the platform opens the first test version itself) and downloads that version's file into the work folder. The name is ENGLISH, also when the user writes Turkish ("İşe Alım ve İşten Çıkış Yönetimi" → "Recruitment and Offboarding"); the platform does not translate process names and rejects non-ASCII letters. ${RULES}`,
      inputSchema: {
        environment: z.string().describe('Environment name'),
        folder: z.string().describe('Full path of the folder (e.g. "MCP Test" or "MCP Test / Sub")'),
        name: z.string().describe('English name of the new process'),
      },
      annotations: WRITES,
    },
    tool<{ environment: string; folder: string; name: string }>(async ({ environment, folder, name }) => {
      if (looksTurkish(name)) throw new AppError(`The process name "${name}" is Turkish; process names are English on this platform. Call create_process again with the English name.`, 400);

      const result = await open(environment).writer().createProcess(folder, name);

      return [
        `Process created: ${result.process.name} (${result.process.folderPath || '—'}) · ${result.process.id}`,
        `Version: v${result.version.number} · ${result.version.state} · ${result.version.id}`,
        `File: ${result.file}`,
        'Next step: edit the file, then send it to this version with push_process.',
      ].join('\n');
    }),
  );

  server.registerTool(
    'open_version',
    {
      description:
        'Opens a new test (TestMode) version of a process and writes the XML of the source version into the work folder as the new version\'s file. ' +
        `Existing versions are not touched. Without a source, the active version is used, or the highest-numbered version when there is none. ${RULES}`,
      inputSchema: {
        environment: z.string().describe('Environment name'),
        process: z.string().describe('Process Id or process name'),
        description: z.string().describe('Version description (what it is opened for)'),
        sourceVersion: z.string().optional().describe('Id of the version whose content is copied'),
      },
      annotations: WRITES,
    },
    tool<{ environment: string; process: string; description: string; sourceVersion?: string }>(async ({ environment, process, description, sourceVersion }) => {
      const { platform, writer } = open(environment);
      const result = await writer().openVersion(await findProcess(platform, process), description, sourceVersion?.trim() || undefined);

      return [
        `New version opened: ${result.process.name} · v${result.version.number} · ${result.version.state} · ${result.version.id}`,
        `Content source: ${result.source}`,
        `File: ${result.file}`,
        'Note: the new version is empty on the platform for now; the content is only in this file. Edit the file, then send it to this version with push_process.',
        'Warning: the file may contain real keys; do not copy it into a repository.',
      ].join('\n');
    }),
  );

  server.registerTool(
    'push_process',
    {
      description:
        'Sends the edited XML file from the work folder to the edit copy of a test version, compares it with what the server stored and runs the platform\'s publish validation. ' +
        `Does NOT save: the version waits in the "Editing" state; it is saved with save_process or undone with discard_push. Never pushes to an active/archived version or to a process with scheduled tasks or event listeners. ${RULES}`,
      inputSchema: {
        environment: z.string().describe('Environment name'),
        version: z.string().describe('Id of the target version (must be TestMode)'),
        file: z.string().describe('Full path of the XML file to push (a work file with provenance)'),
      },
      annotations: WRITES,
    },
    tool<{ environment: string; version: string; file: string }>(async ({ environment, version, file }) => {
      const result = await open(environment).writer().push(version.trim(), filePathFor(file));
      const clean = result.validation.length === 0;
      const comparison = !result.compared
        ? 'Comparison: what the server stored could not be read back, so it was not compared with what was sent.'
        : result.diffs.length === 0
          ? 'Comparison: no structural difference between what was sent and what the server stored (attribute values are not compared one by one).'
          : `Comparison: what the server stored DIFFERS from what was sent (${result.diffs.length}):\n${result.diffs.map((f) => `- ${f}`).join('\n')}`;

      return [
        result.rolledBack
          ? 'Pushed, failed platform validation and was rolled back: no change remains on the server (version is TestMode).'
          : 'Pushed; not saved yet (the version is waiting in the Editing state).',
        '',
        comparison,
        '',
        clean ? 'Platform validation: log is empty (no schema changes and no errors).' : `Platform validation (${result.validation.length}):\n${result.validation.map((d) => `- ${validationLine(d)}`).join('\n')}`,
        ...(result.notes.length > 0 ? ['', ...result.notes.map((n) => `Note: ${n}`)] : []),
        '',
        result.rolledBack
          ? 'Content with a non-empty validation log is not saved through MCP (a human makes schema changes in the platform). Fix the file and push again.'
          : !clean
            ? 'The validation log is not empty and the push could not be rolled back: undo it with discard_push.'
            : !result.compared
              ? 'Next step: push_process again (save_process refuses without a comparison) or discard_push.'
              : 'Next step: show the differences to the user; if they approve, save_process; if not, discard_push.',
      ].join('\n');
    }),
  );

  server.registerTool(
    'save_process',
    {
      description:
        'Permanently saves a change sent with push_process (the version returns to TestMode). Does NOT activate it. Refuses when the platform validation is not empty, ' +
        `when the file changed after the push or when the push was not made by this tool. Do not call without the user's explicit approval. ${RULES}`,
      inputSchema: {
        environment: z.string().describe('Environment name'),
        version: z.string().describe('Version Id'),
      },
      annotations: DESTRUCTIVE,
    },
    tool<{ environment: string; version: string }>(async ({ environment, version }) => {
      const { version: s } = await open(environment).writer().save(version.trim());

      return `Saved: v${s.number} · ${s.state} · ${s.id}. The version was not activated; if the user wants, activate it with activate_version.`;
    }),
  );

  server.registerTool(
    'activate_version',
    {
      description:
        'Activates a saved test (TestMode) version; the platform archives the process\'s previous active version. ' +
        'Runs the platform validation first; refuses when the log is not empty, when a push is pending, or when the process has scheduled tasks or event listeners. ' +
        `Makes no other state change (use archive_version to archive). Do not call unless the user explicitly asks. ${RULES}`,
      inputSchema: {
        environment: z.string().describe('Environment name'),
        version: z.string().describe('Id of the version to activate (must be TestMode)'),
      },
      annotations: DESTRUCTIVE,
    },
    tool<{ environment: string; version: string }>(async ({ environment, version }) => {
      const { version: s, previousActive } = await open(environment).writer().activate(version.trim());

      return [
        `Activated: v${s.number} · ${s.state} · ${s.id}.`,
        previousActive ? `The previous active version v${previousActive.number} (${previousActive.id}) is now: ${previousActive.state}.` : 'The process had no previous active version.',
      ].join('\n');
    }),
  );

  server.registerTool(
    'archive_version',
    {
      description:
        'Archives an active or saved test (TestMode) version. Runs the platform validation first; refuses when the log is not empty or the version is Editing. ' +
        `Does not delete. After archiving the active version the process may have no active version. Do not call unless the user explicitly asks. ${RULES}`,
      inputSchema: {
        environment: z.string().describe('Environment name'),
        version: z.string().describe('Id of the version to archive (must be Active or TestMode)'),
      },
      annotations: DESTRUCTIVE,
    },
    tool<{ environment: string; version: string }>(async ({ environment, version }) => {
      const { version: s, noActiveLeft } = await open(environment).writer().archive(version.trim());

      return [
        `Archived: v${s.number} · ${s.state} · ${s.id}.`,
        ...(noActiveLeft ? ['Note: the process has no active version now; the platform treats the latest test version as current (with no test version, new flows may not start).'] : []),
      ].join('\n');
    }),
  );

  server.registerTool(
    'set_version_test',
    {
      description:
        'Puts an active or archived version into the test (TestMode) state. Runs the platform validation first; refuses when the log is not empty or the version is Editing. ' +
        `After moving the active version to test the process may have no active version. Do not call unless the user explicitly asks. ${RULES}`,
      inputSchema: {
        environment: z.string().describe('Environment name'),
        version: z.string().describe('Id of the version to move to test (must be Active or Archived)'),
      },
      annotations: DESTRUCTIVE,
    },
    tool<{ environment: string; version: string }>(async ({ environment, version }) => {
      const { version: s } = await open(environment).writer().setTestMode(version.trim());

      return `Moved to test: v${s.number} · ${s.state} · ${s.id}.`;
    }),
  );

  server.registerTool(
    'describe_form',
    {
      description:
        'Describes one pool (a startable form such as Settings) of a process version in one call, deterministically and without losing anything: its tasks with actions and script sizes, ' +
        'every $Database call of the PreWork/PostWork scripts (ImportFromXml arguments whole: target table, XPaths, columns, sub-queries), the form\'s XPath bindings and the data model ' +
        '(element tree from the XSD with repeating elements and types). The complete lossless JSON (all scripts verbatim, forms, schema types) is written to a file in the work folder; ' +
        'use search_file/read_file on it only for details the digest does not show. Use it instead of reading the process XML piece by piece. ' + RULES,
      inputSchema: {
        environment: z.string().describe('Environment name'),
        version: z.string().describe('Version Id (see list_versions)'),
        pool: z.string().optional().describe('Pool name, Id or root element (required when the process has several pools; the error lists them)'),
      },
      annotations: READ_ONLY,
    },
    tool<{ environment: string; version: string; pool?: string }>(async ({ environment: environmentName, version: versionId, pool }) => {
      const { environment, platform } = open(environmentName);
      const { process, version } = await platform.findVersion(versionId.trim());
      const xml = await platform.readXml(version.id);
      const { full, digest } = describeForm(xml, pool);
      const record = savePulledFile(environment, process, version, xml);
      const poolName = String((digest.pool as { name?: string }).name ?? 'pool').replace(/[^A-Za-z0-9._-]+/g, '_');
      const fullFile = record.file.replace(/\.xml$/, '') + `.describe-${poolName}.json`;

      writeFileSync(fullFile, JSON.stringify(full, null, 1), { encoding: 'utf8', mode: 0o600 });

      const text = JSON.stringify(digest, null, 1);

      return [
        `Process: ${process.name} · v${version.number} · ${version.state}`,
        `Full lossless JSON (scripts verbatim, forms, schema types): ${fullFile}`,
        text.length > 18_000 ? `${text.slice(0, 18_000)}… (digest truncated; the rest is in the full file)` : text,
      ].join('\n');
    }),
  );

  server.registerTool(
    'list_start_steps',
    {
      description:
        'Lists the steps a user can start in a process (the names to give start_work_item as step). Names are in the process\'s own language (e.g. "Ayarlar", not "Settings"); never guess one, call this first. ' + RULES,
      inputSchema: {
        environment: z.string().describe('Environment name'),
        process: z.string().describe('Process Id or process name'),
      },
      annotations: READ_ONLY,
    },
    tool<{ environment: string; process: string }>(async ({ environment, process }) => {
      const { platform } = open(environment);
      const id = await findProcess(platform, process);
      const { process: found } = await platform.versions(id);
      const steps = await platform.startSteps(found);

      if (steps.length === 0) return `Process "${found.name}" has no startable step (no current version, or the start step has no form).`;

      return [`Process: ${found.name} · ${found.id}`, 'Startable steps:', ...steps.map((s) => `- ${s.name}${s.testMode ? ' (test version)' : ''}`)].join('\n');
    }),
  );

  server.registerTool(
    'query_data',
    {
      description:
        'Reads rows from a data store table (schema + table, e.g. HR.LeaveTypes) with the same query the platform\'s forms use; read-only. ' +
        'version = a Version Id of a process you may edit (the platform checks your right to it). Use it to see what a form loads from the database ' +
        '(for example the existing rows of a settings table) before changing it. Returns at most 200 rows. ' +
        'On PostgreSQL environments Equals on a text column is a case-insensitive pattern match: escape \\ % _ in the value with a backslash (\\\\ \\% \\_), otherwise _ and % act as wildcards and a value with \\ is never found. On SQL Server do not escape. ' + RULES,
      inputSchema: {
        environment: z.string().describe('Environment name'),
        version: z.string().describe('Version Id of a process (see list_versions)'),
        schema: z.string().describe('Schema name, e.g. "HR"'),
        table: z.string().describe('Table name, e.g. "LeaveTypes"'),
        columns: z.array(z.string()).min(1).describe('Column names to return'),
        where: z
          .array(z.object({ column: z.string(), comparison: z.string().optional().describe('Equals (default), Different, LessThan, GreaterThan, LessThanOrEqualTo, GreaterThanOrEqualTo, Like (% wildcard), Contains, StartsWith'), value: z.string() }))
          .optional()
          .describe('Conditions, all required (AND)'),
        limit: z.number().optional().describe('Maximum rows (default 50, at most 200)'),
      },
      annotations: READ_ONLY,
    },
    tool<{ environment: string; version: string; schema: string; table: string; columns: string[]; where?: Array<{ column: string; comparison?: string; value: string }>; limit?: number }>(
      async ({ environment, version, schema, table, columns, where, limit }) => {
        const result = await open(environment).platform.queryData({ versionId: version.trim(), schema, table, columns, where, limit });
        const text = JSON.stringify(result);

        return text.length > 20_000 ? `${text.slice(0, 20_000)}… (truncated, ${text.length - 20_000} more characters)` : text;
      },
    ),
  );

  server.registerTool(
    'start_work_item',
    {
      description:
        'Starts a new work item (flow) in a process in a folder open for writing; same as the platform\'s "start" link and uses the process\'s current version. ' +
        'When there is more than one start step, step must be given. No form data is sent; the start step\'s PreWork script runs. ' +
        `Creates a real work item record that cannot be deleted. Do not call unless the user explicitly asks (testing a process you were just asked to build counts as asked). ${RULES}`,
      inputSchema: {
        environment: z.string().describe('Environment name'),
        process: z.string().describe('Process Id or process name'),
        step: z.string().optional().describe('Name or Id of the start step (required when there is more than one start step)'),
      },
      annotations: DESTRUCTIVE,
    },
    tool<{ environment: string; process: string; step?: string }>(async ({ environment, process, step }) => {
      const { environment: o, platform, writer } = open(environment);
      const result = await writer().startWorkItem(await findProcess(platform, process), step);

      return [
        `Work item started: ${result.process.name} · step "${result.step}"${result.testMode ? ' · with the test version' : ''} · work item Id ${result.workItemId}`,
        `In the platform: ${o.address}app/#/workitem/${result.workItemId}`,
      ].join('\n');
    }),
  );

  server.registerTool(
    'work_item_action',
    {
      description:
        'Writes field values to a work item (work item Id) of a process in a folder open for writing and runs the chosen action; same as the platform\'s action button. ' +
        'fields maps paths relative to the root element to values (e.g. {"Description": "text"}; "Lines/Line[2]/Amount" addresses the second row); only fields that exist in the work item data are written. ' +
        'rows appends new table rows (the platform\'s "Add" button) before the fields are written; deleteRows deletes table rows (the "Delete" button; the step\'s save removes them from the database). Use get_work_item first to see the form data and the action names. ' +
        'The form\'s required-field and validation rules run only in the browser, so this call bypasses them: required fields carry RequiredForGroup in the JSON file describe_form writes (find them with one search_file); fill them all, and ask the user for a missing value instead of submitting it empty. ' +
        `The step\'s PostWork script runs and the flow moves on; this cannot be undone. Do not call unless the user explicitly asks (testing a process you were just asked to build counts as asked). ${RULES}`,
      inputSchema: {
        environment: z.string().describe('Environment name'),
        workItem: z.string().describe('Work item Id'),
        action: z.string().describe('Action name or Id (e.g. "Save")'),
        fields: z.record(z.string(), z.string()).optional().describe('Fields to write: path → value'),
        rows: z
          .array(
            z.object({
              path: z.string().describe('The repeating element that is one table row, relative to the root element (e.g. "LeaveTypes/LeaveType")'),
              values: z.array(z.object({ field: z.string().describe('Field path relative to the row; a last part "@Name" sets an attribute, e.g. "LeaveTypes/Type/@State" = "Deleted" deletes that nested row'), value: z.string() })).optional().describe('Values of the new row'),
            }),
          )
          .optional()
          .describe('New table rows to append (an "Add" button press): the last existing row is copied structurally and its values are replaced'),
        deleteRows: z
          .array(
            z.object({
              path: z.string().describe('The repeating element that is one table row (e.g. "Companies/Company/LeaveTypes/Type")'),
              where: z.object({ field: z.string().describe('Field of the row, e.g. "Code" or "Id"'), value: z.string() }).describe('Picks the row to delete: exactly one row must match'),
            }),
          )
          .optional()
          .describe('Table rows to delete (a "Delete" button press)'),
        comment: z.string().optional().describe('Action comment (required for actions that ask for a comment)'),
      },
      annotations: DESTRUCTIVE,
    },
    tool<{ environment: string; workItem: string; action: string; fields?: Record<string, string>; rows?: RowAdd[]; deleteRows?: RowDelete[]; comment?: string }>(async ({ environment, workItem, action, fields, rows, deleteRows, comment }) => {
      const result = await open(environment).writer().workItemAction(workItem.trim(), action, fields ?? {}, comment, rows ?? [], deleteRows ?? []);

      return [
        `Action ran: ${result.process.name} · work item "${result.workItem}" · "${result.action}".`,
        ...(result.nextWorkItemCount !== null ? [`Number of next work items opened for this user: ${result.nextWorkItemCount}.`] : []),
        ...(result.nextWorkItemIds.length > 0 ? [`Next work item Id(s) (pass to get_work_item / work_item_action to continue the flow): ${result.nextWorkItemIds.join(', ')}`] : []),
      ].join('\n');
    }),
  );

  server.registerTool(
    'get_work_item',
    {
      description:
        'Shows a work item\'s form: its actions (action names for work_item_action) and the data XML below the root element, so you can see which fields and table rows exist before changing them. ' +
        'Changes nothing (the edit lock taken to read the form is released at once). Start a work item with start_work_item first. ' + RULES,
      inputSchema: {
        environment: z.string().describe('Environment name'),
        workItem: z.string().describe('Work item Id'),
      },
      annotations: READ_ONLY,
    },
    tool<{ environment: string; workItem: string }>(async ({ environment, workItem }) => {
      const r = await open(environment).writer().inspectWorkItem(workItem.trim());
      const xml = r.xml.length > 15_000 ? `${r.xml.slice(0, 15_000)}… (truncated, ${r.xml.length - 15_000} more characters)` : r.xml;

      return [
        `${r.process.name} · work item "${r.workItem}"${r.readOnly ? ' · READ-ONLY for this user' : ''}`,
        `Actions: ${r.actions.map((a) => `${a.name}${a.requireComment ? ' (needs a comment)' : ''}`).join(', ') || '(none)'}`,
        `Data (below root element "${r.dataRoot}"):`,
        xml || '(empty)',
      ].join('\n');
    }),
  );

  server.registerTool(
    'discard_push',
    {
      description: `Discards from the server a change sent with push_process that is not saved yet; the version returns to its last saved state (TestMode). The local file is not touched. ${RULES}`,
      inputSchema: {
        environment: z.string().describe('Environment name'),
        version: z.string().describe('Version Id'),
      },
      annotations: DESTRUCTIVE,
    },
    tool<{ environment: string; version: string }>(async ({ environment, version }) => {
      await open(environment).writer().discard(version.trim());

      return 'The push was discarded; the version is back to its last saved state. Your local file is kept.';
    }),
  );

  // Shared by both entry points (stdio and web chat): work-folder file tools and read-only information tools.
  registerFileTools(server as unknown as ToolRegistrar);
  registerInfoTools(server as unknown as ToolRegistrar);
  registerBuilderTools(server as unknown as ToolRegistrar, filePathFor);

  return server;
}
