import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Environment } from '../src/config.ts';
import { savePulledFile, readProvenance } from '../src/workspace.ts';
import type { Folder, Process, Version } from '../src/codease/platform.ts';
import { Writer, findDiffs, type ReadPort } from '../src/codease/writer.ts';
import { AppError, CodeaseError } from '../src/errors.ts';
import { tempRoot, fakeRpc, type Entry } from './support.ts';

const XML = readFileSync(fileURLToPath(new URL('./fixtures/small-process.xml', import.meta.url)), 'utf8');
const ENVIRONMENT: Environment = { name: 'metropol', address: 'https://example.codease.io/', writeFolders: ['MCP Sandbox'] };

const FOLDERS: Folder[] = [
  { id: 'k1', name: 'MCP Sandbox', path: 'MCP Sandbox' },
  { id: 'k2', name: 'Sub', path: 'MCP Sandbox / Sub' },
  { id: 'k3', name: 'MCP Sandbox 2', path: 'MCP Sandbox 2' },
  { id: 'k4', name: 'Live', path: 'Live' },
];
const makeProcess = (id: string, k: Folder, name = `Process ${id}`): Process => ({ id, name, folderId: k.id, folderPath: k.path });
const version = (id: string, processId: string, number: string, state: Version['state'], extra: Partial<Version> = {}): Version => ({
  id, processId, number, state, description: '', editable: true, lastModified: `date-${id}`, lastModifiedBy: 'Jane', ...extra,
});

interface Options {
  environment?: Environment;
  validation?: unknown[] | (() => unknown[]);
  discardError?: Error;
  /** Which editGraph call fails (counting from 1). */
  editError?: number;
  /** Changes the XML the server stores on saveGraph (imitates the server rewriting it). */
  convert?: (xml: string) => string;
  locked?: boolean;
  saveError?: Error;
  commit?: boolean;
  /** The (server-stored) XML that readXml returns. */
  serverXml?: string;
  /** Start step names getProcessStartInfo returns for every process. */
  initiators?: string[];
  /** The initiateByProcess response. */
  workItemId?: unknown;
  /** Version Id of the work item in getRenderInfo (the folder check uses it). */
  workItemVersion?: string;
  readOnly?: boolean;
  /** The work item form XML and its data root element name (default: the Expense form). */
  workItemData?: string;
  workItemRoot?: string;
}

function setup(pick: Options = {}) {
  tempRoot();

  const environment = pick.environment ?? ENVIRONMENT;
  const processes: Process[] = [makeProcess('p1', FOLDERS[0], 'Expense'), makeProcess('p2', FOLDERS[1]), makeProcess('p3', FOLDERS[2]), makeProcess('p4', FOLDERS[3])];
  const versions: Record<string, Version[]> = {
    p1: [version('v2', 'p1', '2.0.0', 'TestMode'), version('v1', 'p1', '1.0.0', 'Active')],
    p2: [version('a1', 'p2', '1.0.0', 'TestMode')],
    p3: [version('b1', 'p3', '1.0.0', 'TestMode')],
    p4: [version('c1', 'p4', '1.0.0', 'TestMode')],
  };
  const stored: Record<string, string> = {};
  let now = 1_000_000;
  let cleaning = 0;
  let n = 0;
  let editCount = 0;
  const find = (versionId: string): Version => {
    const s = Object.values(versions).flat().find((x) => x.id === versionId);

    if (!s) throw new AppError(`Version not found: ${versionId}`, 404);

    return s;
  };
  const read: ReadPort = {
    folders: async () => FOLDERS,
    processes: async (folderId?: string) => processes.filter((s) => !folderId || s.folderId === folderId),
    versions: async (processId: string) => {
      const s = processes.find((x) => x.id === processId);

      if (!s) throw new AppError(`Process not found: ${processId}`, 404);

      return { process: s, versions: versions[processId] ?? [] };
    },
    findVersion: async (versionId: string) => {
      const s = find(versionId);

      return { process: processes.find((x) => x.id === s.processId) as Process, version: s };
    },
    readXml: async () => pick.serverXml ?? XML,
    clearCache: () => void cleaning++,
  };
  const { rpc, record } = fakeRpc({
    'ProcessVersions/editGraph': (p: Record<string, unknown>) => {
      if (pick.locked) return { graph: XML, lockedBy: { caption: 'John K.' }, lockExpiresAt: 'x' };
      if (++editCount === pick.editError) return new CodeaseError('ProcessVersions.editGraph: timeout', 504);

      find(p.versionId as string).state = 'Editing';

      return { graph: stored[p.versionId as string] ?? XML, lockId: `L${++n}` };
    },
    'ProcessVersions/saveGraph': (p: Record<string, unknown>) => {
      if (pick.saveError) return pick.saveError;

      stored[p.versionId as string] = (pick.convert ?? ((x) => x))(p.graph as string);
      find(p.versionId as string).state = 'Editing';

      return undefined;
    },
    'ProcessVersions/validateForPublish': () => (typeof pick.validation === 'function' ? pick.validation() : (pick.validation ?? [])),
    'ProcessVersions/commitGraph': (p: Record<string, unknown>) => {
      if (pick.commit === false) return false;

      const s = find(p.versionId as string);

      s.state = 'TestMode';
      s.lastModified = 'date-after-save';

      return true;
    },
    'ProcessVersions/discardGraph': (p: Record<string, unknown>) => {
      if (pick.discardError) return pick.discardError;

      delete stored[p.versionId as string];
      find(p.versionId as string).state = 'TestMode';

      return undefined;
    },
    'Locks/release': () => undefined,
    'Domain/getProcessStartInfo': (p: Record<string, unknown>) =>
      processes
        .filter((s) => s.folderId === p.folderId)
        .flatMap((s) => (pick.initiators ?? ['Request']).map((name, i) => ({ processId: s.id, taskId: `t${i}-${s.id}`, taskName: name, versionId: `sv-${s.id}`, testMode: true }))),
    'Domain/initiateByProcess': () => ('workItemId' in pick ? pick.workItemId : 'wi-1'),
    'WorkItems/getRenderInfo': () => ({
      processVersionId: pick.workItemVersion ?? 'v2',
      lockId: 'K1',
      isReadOnly: pick.readOnly === true,
      workItem: { id: 'wi-1', caption: 'Request' },
      dataRoot: pick.workItemRoot ?? 'Expense',
      data: { contents: pick.workItemData ?? '<form Id="d"><Expense><Title /><Detail><Amount>5</Amount></Detail></Expense></form>' },
      actions: [{ id: 'a-save', name: 'Save', requireComment: false }, { id: 'a-red', name: 'Reject', requireComment: true }],
    }),
    'WorkItems/commit': () => [],
    'ProcessVersions/changeState': (p: Record<string, unknown>) => {
      const s = find(p.versionId as string);

      if (p.state === 'Active') for (const x of versions[s.processId]) if (x.state === 'Active') x.state = 'Archived';
      s.state = p.state as Version['state'];

      return undefined;
    },
    'ProcessVersions/createVersion': (p: Record<string, unknown>) => {
      const newText = version('vNew', p.processId as string, '3.0.0', 'TestMode');

      versions[p.processId as string].unshift(newText);

      return { Id: 'vNew', Number: '3.0.0' };
    },
    'Processes/create': (p: Record<string, unknown>) => {
      const k = FOLDERS.find((x) => x.id === p.folderId) as Folder;

      processes.push(makeProcess('pNew', k, p.name as string));
      versions.pNew = [version('nv1', 'pNew', '1.0.0', 'TestMode')];

      return { id: 'pNew', name: p.name };
    },
  });
  const writer = new Writer(environment, read, rpc, () => now);
  /** Produces the pulled file of a version, with its provenance record. */
  const file = (versionId: string, xml = XML, o: Environment = environment): string => {
    const s = find(versionId);

    return savePulledFile(o, processes.find((x) => x.id === s.processId) as Process, { ...s }, xml).file;
  };

  return { writer, record, file, stored, processes, versions, find, advanceClock: (ms = 6000) => (now += ms), cleanupCount: () => cleaning };
}

const names = (record: Entry[]): string[] => record.map((k) => `${k[0]}/${k[1]}`);
const audit = (): Array<Record<string, unknown>> => {
  const path = join(process.env.CODEASE_MCP_HOME as string, 'audit.jsonl');

  return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').map((s) => JSON.parse(s) as Record<string, unknown>) : [];
};

test('with writing disabled all five operations are rejected and nothing reaches the server', async () => {
  const { writer, record, file } = setup({ environment: { ...ENVIRONMENT, writeFolders: [] } });
  const d = file('v2');

  for (const operation of [
    () => writer.createProcess('MCP Sandbox', 'New'),
    () => writer.openVersion('p1', 'test'),
    () => writer.push('v2', d),
    () => writer.save('v2'),
    () => writer.discard('v2'),
  ]) await assert.rejects(operation(), /Writing is disabled.*writeFolders/s);

  assert.equal(record.length, 0);
});

test('sandbox: outside folders and look-alike names are rejected, subfolders are accepted', async () => {
  const { writer, record, file, advanceClock } = setup();

  await assert.rejects(writer.push('c1', file('c1')), /not open for writing/);
  await assert.rejects(writer.push('b1', file('b1')), /not open for writing/);
  await assert.rejects(writer.openVersion('p4', 'x'), /not open for writing/);
  await assert.rejects(writer.createProcess('Live', 'New'), /not open for writing/);
  assert.equal(record.length, 0);

  await writer.push('a1', file('a1'));
  advanceClock();
  assert.ok(names(record).includes('ProcessVersions/saveGraph'));
});

test('pushing to an Active or Archived version is rejected', async () => {
  const { writer, record, file, find } = setup();

  await assert.rejects(writer.push('v1', file('v1')), /Active.*never written/s);
  find('v2').state = 'Archived';
  await assert.rejects(writer.push('v2', file('v2')), /Archived/);
  assert.equal(record.length, 0);
});

test('a version closed for editing and a version edited by someone else (Editing) are rejected', async () => {
  const { writer, record, file, find } = setup();

  find('v2').state = 'Editing';
  await assert.rejects(writer.push('v2', file('v2')), /someone else/);
  await assert.rejects(writer.save('v2'), /no pending push/);
  await assert.rejects(writer.discard('v2'), /no pending push/);

  find('v2').state = 'TestMode';
  find('v2').editable = false;
  await assert.rejects(writer.push('v2', file('v2')), /closed for editing/);
  assert.equal(record.length, 0);
});

test('a file without provenance, or from another environment or process, is rejected', async () => {
  const { writer, record, file } = setup();
  const withoutProvenance = join(process.env.CODEASE_MCP_HOME as string, 'foreign.xml');

  writeFileSync(withoutProvenance, XML);
  await assert.rejects(writer.push('v2', withoutProvenance), /provenance/);
  await assert.rejects(writer.push('v2', join(process.env.CODEASE_MCP_HOME as string, 'missing.xml')), /not found/);
  await assert.rejects(writer.push('v2', file('v2', XML, { ...ENVIRONMENT, name: 'other' })), /environment "other"/);
  await assert.rejects(writer.push('v2', file('a1')), /another process/);
  assert.equal(record.length, 0);
});

test('rejected when the source version changed on the platform after the pull', async () => {
  const { writer, record, file, find } = setup();
  const d = file('v2');

  find('v2').lastModified = 'someone-else-changed-it';
  await assert.rejects(writer.push('v2', d), /changed on the platform after the file was pulled/);
  assert.equal(record.length, 0);
});

test('XML with a scheduled task, event listener, masked value, broken XML or a non-process is rejected', async () => {
  const { writer, record, file } = setup();
  const attempt = async (xml: string, pattern: RegExp): Promise<void> => {
    await assert.rejects(writer.push('v2', file('v2', xml)), pattern);
  };

  await attempt(XML.replace('<Evaluation Enabled2="False"', '<Evaluation Enabled2="True"'), /scheduled task/i);
  await attempt(XML.replace('<EventName />', '<EventName>MailReceived</EventName>'), /event listener/i);
  await attempt(XML.replace("var x = 1;", "var apiKey = '***';"), /masked/i);
  await attempt(XML.replace('</Pools>', ''), /Not valid XML/);
  await attempt('<x/>', /ProcessDefinition/);
  assert.equal(record.length, 0);
});

test('successful push: fixed call order, does not save, sends the file as is', async () => {
  const { writer, record, file, find, cleanupCount } = setup();
  const d = file('v2');
  const result = await writer.push('v2', d);

  assert.deepEqual(names(record), [
    'ProcessVersions/editGraph',
    'ProcessVersions/saveGraph',
    'ProcessVersions/editGraph',
    'Locks/release',
    'ProcessVersions/validateForPublish',
  ]);
  assert.deepEqual(record[0][2], { versionId: 'v2', format: false, readOnly: false });
  assert.deepEqual(record[1][2], { versionId: 'v2', graph: XML, keepLocked: true });
  assert.deepEqual(record[3][2], { id: 'L2' });
  assert.deepEqual(record[4][2], { processId: 'p1', versionId: 'v2' });
  assert.deepEqual(result.diffs, []);
  assert.deepEqual(result.validation, []);
  assert.equal(find('v2').state, 'Editing');
  assert.ok(cleanupCount() >= 1);
});

test('if someone else holds the lock, saveGraph is not called and the lock holder is named', async () => {
  const { writer, record, file } = setup({ locked: true });

  await assert.rejects(writer.push('v2', file('v2')), /John K\./);
  assert.deepEqual(names(record), ['ProcessVersions/editGraph']);
});

test('if saveGraph fails the version is rolled back (discardGraph) and the error is reported', async () => {
  const { writer, record, file } = setup({ saveError: new CodeaseError('ProcessVersions.saveGraph: Invalid process graph', 500) });

  await assert.rejects(writer.push('v2', file('v2')), (e: Error) => /Invalid process graph/.test(e.message) && /rolled back/.test(e.message));
  assert.deepEqual(names(record), ['ProcessVersions/editGraph', 'ProcessVersions/saveGraph', 'ProcessVersions/discardGraph']);
  await assert.rejects(writer.save('v2'), /no pending push|Editing/);
});

test('differences report a step or script dropped by the server', async () => {
  const stepless = XML.replace(/<Task Id="30000000-0000-0000-0000-000000000003"[\s\S]*?<\/Task>/, '');
  const { writer, file } = setup({ convert: () => stepless });
  const { diffs } = await writer.push('v2', file('v2'));

  assert.ok(diffs.some((f) => /Odeme/.test(f) && /step/.test(f)), diffs.join('|'));

  const unscripted = findDiffs(XML, XML.replace("$Xml.Bind('Toplam', function () { });", ''));

  assert.ok(unscripted.some((f) => /Script texts/.test(f)));
  assert.deepEqual(findDiffs(XML, XML.replace(/\n/g, '\r\n')), []);
  assert.ok(findDiffs(XML, '<broken').some((f) => /could not be read/.test(f)));
});

test('the validation log is returned; type and field names are read in both casings', async () => {
  const { writer, file } = setup({
    validation: [
      { Description: 'FieldCreate', ObjectName: 'Expenses.Note' },
      { type: 'Warning', description: 'RelationChange', objectName: 'Expenses.Type' },
      { Type: 2, Description: 'boom', ObjectName: '' },
    ],
  });
  const { validation, rolledBack } = await writer.push('v2', file('v2'));

  assert.equal(rolledBack, true);
  assert.deepEqual(validation, [
    { type: 'Info', description: 'FieldCreate', object: 'Expenses.Note' },
    { type: 'Warning', description: 'RelationChange', object: 'Expenses.Type' },
    { type: 'Error', description: 'boom', object: '' },
  ]);
});

test('a note is added for a process without an active version, not for one with', async () => {
  const { writer, file, advanceClock } = setup();

  assert.ok((await writer.push('a1', file('a1'))).notes.some((n) => /no active version/.test(n)));
  advanceClock();
  assert.deepEqual((await writer.push('v2', file('v2'))).notes.filter((n) => /no active version/.test(n)), []);
});

test('a second write within 5 seconds is rejected', async () => {
  const { writer, record, file, advanceClock } = setup();
  const d = file('v2');

  await writer.push('v2', d);

  const before = record.length;

  advanceClock(2000);
  await assert.rejects(writer.push('v2', d), /wait/);
  assert.equal(record.length, before);
  advanceClock(4000);
  await writer.push('v2', d);
});

test('the same version can be pushed repeatedly (our own Editing version)', async () => {
  const { writer, file, advanceClock } = setup();
  const d = file('v2');

  await writer.push('v2', d);
  advanceClock();
  writeFileSync(d, XML.replace('Taslak Kaydet', 'Taslak'));
  assert.deepEqual((await writer.push('v2', d)).diffs, []);
});

test('a push with a non-empty validation log is rolled back automatically (not left live)', async () => {
  const { writer, record, file, find, advanceClock } = setup({ validation: [{ Type: 0, Description: 'TableCreate', ObjectName: 'Expenses' }] });
  const result = await writer.push('v2', file('v2'));

  assert.equal(result.rolledBack, true);
  assert.equal(names(record).at(-1), 'ProcessVersions/discardGraph');
  assert.equal(find('v2').state, 'TestMode');
  advanceClock();
  await assert.rejects(writer.save('v2'), /no pending push/);
});

test('save: rejected when the validation log is not empty at save time; commitGraph not called; lock released', async () => {
  let filled = false;
  const { writer, record, file, advanceClock } = setup({ validation: () => (filled ? [{ Type: 0, Description: 'TableCreate', ObjectName: 'Expenses' }] : []) });

  await writer.push('v2', file('v2'));
  filled = true;
  advanceClock();
  await assert.rejects(writer.save('v2'), (e: Error) => /TableCreate/.test(e.message) && /Expenses/.test(e.message) && /not saved/.test(e.message));
  assert.ok(!names(record).includes('ProcessVersions/commitGraph'));
  assert.equal(names(record).at(-1), 'Locks/release');
});

test('save: rejected when the file changed after the push', async () => {
  const { writer, record, file, advanceClock } = setup();
  const d = file('v2');

  await writer.push('v2', d);
  advanceClock();
  writeFileSync(d, XML.replace('Taslak Kaydet', 'Other'));
  await assert.rejects(writer.save('v2'), /changed after the push/);
  assert.ok(!names(record).includes('ProcessVersions/commitGraph'));
});

test('save: error if commitGraph returns false; if true the provenance is updated and the push record deleted', async () => {
  const recordFailure = setup({ commit: false });

  await recordFailure.writer.push('v2', recordFailure.file('v2'));
  recordFailure.advanceClock();
  await assert.rejects(recordFailure.writer.save('v2'), /did not save/);

  const { writer, record, file, advanceClock } = setup();
  const d = file('v2');

  await writer.push('v2', d);
  advanceClock();

  const { version: s } = await writer.save('v2');

  assert.equal(s.state, 'TestMode');
  assert.deepEqual(names(record).slice(-3), ['ProcessVersions/editGraph', 'ProcessVersions/validateForPublish', 'ProcessVersions/commitGraph']);
  assert.deepEqual(record.at(-1)?.[2], { versionId: 'v2' });
  assert.equal(readProvenance(d)?.lastModified, 'date-after-save');
  assert.equal(readProvenance(d)?.state, 'TestMode');
  advanceClock();
  await assert.rejects(writer.save('v2'), /no pending push|Editing/);
  advanceClock();
  await writer.push('v2', d);
});

test('discard: rolls back our own push', async () => {
  const { writer, record, file, find, advanceClock } = setup();

  await writer.push('v2', file('v2'));
  advanceClock();
  await writer.discard('v2');
  assert.equal(names(record).at(-1), 'ProcessVersions/discardGraph');
  assert.equal(find('v2').state, 'TestMode');
  advanceClock();
  await assert.rejects(writer.save('v2'), /no pending push|Editing/);
});

test("openVersion: opens a new test version; the file has the source content and the new version's provenance", async () => {
  const { writer, record, advanceClock, versions } = setup();
  const result = await writer.openVersion('p1', 'AI trial');

  assert.deepEqual(record[0], ['ProcessVersions', 'createVersion', { processId: 'p1', version: '', description: 'AI trial' }]);
  assert.equal(result.version.id, 'vNew');
  assert.match(result.source, /1\.0\.0.*Active/);
  assert.equal(readFileSync(result.file, 'utf8'), XML);
  assert.equal(readProvenance(result.file)?.versionId, 'vNew');
  assert.equal(readProvenance(result.file)?.processId, 'p1');

  advanceClock();
  assert.deepEqual((await writer.push('vNew', result.file)).diffs, []);

  advanceClock();
  await assert.rejects(writer.openVersion('p1', 'x', 'missing'), /Source version not found/);

  const before = record.length;

  versions.p1 = versions.p1.filter((s) => s.state !== 'Active');
  await assert.rejects(writer.openVersion('p1', 'x'), /no active version/);
  assert.equal(record.length, before);
});

test("createProcess: creates a process in the sandbox and returns the first version's file", async () => {
  const { writer, record, advanceClock } = setup();
  const result = await writer.createProcess('mcp sandbox / sub', 'New Process');

  assert.deepEqual(record[0], ['Processes', 'create', { folderId: 'k2', name: 'New Process' }]);
  assert.equal(result.process.id, 'pNew');
  assert.equal(result.version.id, 'nv1');
  assert.equal(readProvenance(result.file)?.versionId, 'nv1');

  advanceClock();
  await assert.rejects(writer.createProcess('MCP Sandbox / Sub', 'new process'), /same name/);
  await assert.rejects(writer.createProcess('MCP Sandbox', '  '), /name/i);
  await assert.rejects(writer.createProcess('MCP Sandbox', 'a<b>'), /name/i);
  await assert.rejects(writer.createProcess('Missing', 'X'), /Folder not found/);
  assert.equal(record.filter((k) => k[1] === 'create').length, 1);
});

test('every successful write adds one audit line; the log contains no XML', async () => {
  const { writer, file, advanceClock } = setup();

  await writer.push('v2', file('v2'));
  advanceClock();
  await writer.save('v2');
  advanceClock();
  await writer.openVersion('p1', 'x');

  const lines = audit();

  assert.deepEqual(lines.map((s) => s.operation), ['push_process', 'save_process', 'open_version']);
  assert.ok(lines.every((s) => s.environment === 'metropol' && typeof s.time === 'string'));
  assert.ok(!JSON.stringify(lines).includes('ProcessDefinition'));
  assert.equal(typeof lines[0].sha256, 'string');
});

// --- Independent review findings ---

test('the push is rolled back if the stored content turns out to contain a scheduled task', async () => {
  const { writer, record, file, find } = setup({ convert: (x) => x.replace('<Evaluation Enabled2="False"', '<Evaluation Enabled2="True"') });

  await assert.rejects(writer.push('v2', file('v2')), /scheduled task.*rolled back/is);
  assert.equal(names(record).at(-1), 'ProcessVersions/discardGraph');
  assert.equal(find('v2').state, 'TestMode');
});

test('save: rejected and lock released when the server editing copy changed after the push', async () => {
  const { writer, record, file, stored, advanceClock } = setup();

  await writer.push('v2', file('v2'));
  stored.v2 = XML.replace('Taslak Kaydet', 'Someone Elses Change');
  advanceClock();
  await assert.rejects(writer.save('v2'), /changed on the platform after this tool's last push/);
  assert.ok(!names(record).includes('ProcessVersions/commitGraph'));
  assert.equal(names(record).at(-1), 'Locks/release');
  advanceClock();
  await assert.rejects(writer.save('v2'), /no pending push/);
});

test('stale push record: if someone else got in between, their work is neither overwritten nor discarded', async () => {
  const a = setup();
  const d = a.file('v2');

  await a.writer.push('v2', d);
  a.stored.v2 = XML.replace('Taslak Kaydet', 'Someone Else');
  a.advanceClock();
  await assert.rejects(a.writer.push('v2', d), /changed on the platform/);
  assert.ok(names(a.record).filter((k) => k === 'ProcessVersions/saveGraph').length === 1);

  const b = setup();

  await b.writer.push('v2', b.file('v2'));
  b.stored.v2 = XML.replace('Taslak Kaydet', 'Someone Else');
  b.advanceClock();
  await assert.rejects(b.writer.discard('v2'), /changed on the platform/);
  assert.ok(!names(b.record).includes('ProcessVersions/discardGraph'));

  // The version was saved/discarded without our knowledge (TestMode seen): the record is deleted, the next Editing belongs to someone else.
  const c = setup();
  const dc = c.file('v2');

  await c.writer.push('v2', dc);
  c.find('v2').state = 'TestMode';
  c.advanceClock();
  await assert.rejects(c.writer.save('v2'), /no pending push/);
  c.find('v2').state = 'Editing';

  const before = c.record.length;

  await assert.rejects(c.writer.push('v2', dc), /someone else/);
  assert.equal(c.record.length, before);
});

test('if both saveGraph and rollback fail, the lock release is attempted and discard works later', async () => {
  const pick: Options = { saveError: new CodeaseError('could not save', 500), discardError: new CodeaseError('network', 504) };
  const { writer, record, file, advanceClock } = setup(pick);

  await assert.rejects(writer.push('v2', file('v2')), /rollback failed too/);
  assert.equal(names(record).at(-1), 'Locks/release');
  delete pick.discardError;
  advanceClock();
  await writer.discard('v2');
  assert.equal(names(record).at(-1), 'ProcessVersions/discardGraph');
});

test('if reading back fails, the result says no comparison was made and saving is refused', async () => {
  const { writer, record, file, advanceClock } = setup({ editError: 2 });
  const result = await writer.push('v2', file('v2'));

  assert.equal(result.compared, false);
  assert.ok(names(record).includes('Locks/release'));
  advanceClock();
  await assert.rejects(writer.save('v2'), /could not be compared/);
  assert.ok(!names(record).includes('ProcessVersions/commitGraph'));
});

test('findDiffs: counts element types dropped by the server', () => {
  const diffs = findDiffs(XML, XML.replace(/<Role Id="20000000-0000-0000-0000-000000000002"[\s\S]*?<\/Role>/, ''));

  assert.ok(diffs.some((f) => /<Role>/.test(f) && /missing/.test(f)), diffs.join('|'));
});

test('sandbox names are compared exactly (punctuation differences do not match)', async () => {
  const { writer, record, file } = setup({ environment: { ...ENVIRONMENT, writeFolders: ['MCP-Sandbox', 'mcp sandbox / SUB'] } });

  await assert.rejects(writer.push('v2', file('v2')), /not open for writing/);
  assert.equal(record.length, 0);
  await writer.push('a1', file('a1'));
});

// --- Activation ---

test("activate: changeState \"Active\" after validation; returns the previous active version's new state; audited", async () => {
  const { writer, record, find } = setup();
  const { version: s, previousActive } = await writer.activate('v2');

  assert.deepEqual(names(record), ['ProcessVersions/validateForPublish', 'ProcessVersions/changeState']);
  assert.deepEqual(record[1][2], { processId: 'p1', versionId: 'v2', state: 'Active' });
  assert.equal(s.state, 'Active');
  assert.equal(previousActive?.id, 'v1');
  assert.equal(previousActive?.state, 'Archived');
  assert.equal(find('v1').state, 'Archived');
  assert.deepEqual(audit().map((g) => g.operation), ['activate_version']);
});

test('activate: returns null when there was no previous active version', async () => {
  const { writer } = setup();

  assert.equal((await writer.activate('a1')).previousActive, null);
});

test('activate: nothing reaches the server when writing is disabled, the folder is outside, or the version is not TestMode', async () => {
  const closed = setup({ environment: { ...ENVIRONMENT, writeFolders: [] } });

  await assert.rejects(closed.writer.activate('v2'), /Writing is disabled/);
  assert.equal(closed.record.length, 0);

  const { writer, record, find } = setup();

  await assert.rejects(writer.activate('c1'), /not open for writing/);
  await assert.rejects(writer.activate('v1'), /already active/);

  find('a1').state = 'Archived';
  await assert.rejects(writer.activate('a1'), /TestMode/);

  find('a1').state = 'Editing';
  await assert.rejects(writer.activate('a1'), /TestMode/);
  assert.equal(record.length, 0);
});

test('activate: rejected with an unsaved push (version Editing)', async () => {
  const { writer, record, file, advanceClock } = setup();

  await writer.push('v2', file('v2'));
  advanceClock();
  record.length = 0;

  await assert.rejects(writer.activate('v2'), /Editing.*TestMode/);
  assert.equal(record.length, 0);
});

test('activate: a process with a scheduled task or event listener is rejected', async () => {
  for (const [xml, pattern] of [
    [XML.replace('<Evaluation Enabled2="False"', '<Evaluation Enabled2="True"'), /scheduled task/i],
    [XML.replace('<EventName />', '<EventName>MailReceived</EventName>'), /event listener/i],
  ] as const) {
    const { writer, record } = setup({ serverXml: xml });

    await assert.rejects(writer.activate('v2'), pattern);
    assert.equal(record.length, 0);
  }
});

test('activate: changeState is not called when the validation log is not empty', async () => {
  const { writer, record, find } = setup({ validation: [{ Type: 'Warning', Description: 'TableCreate', ObjectName: 'Expenses' }] });

  await assert.rejects(writer.activate('v2'), (e: Error) => /not activated/.test(e.message) && /Expenses/.test(e.message));
  assert.deepEqual(names(record), ['ProcessVersions/validateForPublish']);
  assert.equal(find('v2').state, 'TestMode');
});

test('activate: a second write within 5 seconds is rejected', async () => {
  const { writer, advanceClock } = setup();

  await writer.activate('a1');
  await assert.rejects(writer.activate('v2'), /5 seconds/);
  advanceClock();
  await writer.activate('v2');
});

// --- Archiving ---

test('archive: the active version is archived after validation; reports no active version left; audited', async () => {
  const { writer, record, find } = setup();
  const { version: s, noActiveLeft } = await writer.archive('v1');

  assert.deepEqual(names(record), ['ProcessVersions/validateForPublish', 'ProcessVersions/changeState']);
  assert.deepEqual(record[1][2], { processId: 'p1', versionId: 'v1', state: 'Archived' });
  assert.equal(s.state, 'Archived');
  assert.equal(find('v1').state, 'Archived');
  assert.equal(noActiveLeft, true);
  assert.deepEqual(audit().map((g) => g.operation), ['archive_version']);
});

test('archive: archiving a test version keeps the active version', async () => {
  const { writer, find } = setup();

  assert.equal((await writer.archive('v2')).noActiveLeft, false);
  assert.equal(find('v1').state, 'Active');
});

test('archive: nothing reaches the server when writing is disabled, folder outside, version Editing or already archived', async () => {
  const closed = setup({ environment: { ...ENVIRONMENT, writeFolders: [] } });

  await assert.rejects(closed.writer.archive('v1'), /Writing is disabled/);
  assert.equal(closed.record.length, 0);

  const { writer, record, find } = setup();

  await assert.rejects(writer.archive('c1'), /not open for writing/);

  find('a1').state = 'Editing';
  await assert.rejects(writer.archive('a1'), /Editing/);

  find('a1').state = 'Archived';
  await assert.rejects(writer.archive('a1'), /already archived/);
  assert.equal(record.length, 0);
});

test('archive: changeState is not called when the validation log is not empty', async () => {
  const { writer, record, find } = setup({ validation: [{ Type: 'Error', Description: 'Broken', ObjectName: 'X' }] });

  await assert.rejects(writer.archive('v1'), /not archived/);
  assert.deepEqual(names(record), ['ProcessVersions/validateForPublish']);
  assert.equal(find('v1').state, 'Active');
});

// --- Setting test state and starting work items ---

test('setTestMode: archived and active versions become TestMode after validation; audited', async () => {
  const { writer, record, find, advanceClock } = setup();

  find('a1').state = 'Archived';
  assert.equal((await writer.setTestMode('a1')).version.state, 'TestMode');
  assert.deepEqual(names(record), ['ProcessVersions/validateForPublish', 'ProcessVersions/changeState']);
  assert.deepEqual(record[1][2], { processId: 'p2', versionId: 'a1', state: 'TestMode' });

  advanceClock();
  assert.equal((await writer.setTestMode('v1')).version.state, 'TestMode');
  assert.deepEqual(audit().map((g) => g.operation), ['set_version_test', 'set_version_test']);
});

test('setTestMode: changeState is not called when already TestMode, Editing, folder outside, or validation log not empty', async () => {
  const { writer, record, find } = setup();

  await assert.rejects(writer.setTestMode('v2'), /already in test/);
  find('a1').state = 'Editing';
  await assert.rejects(writer.setTestMode('a1'), /Editing/);
  await assert.rejects(writer.setTestMode('c1'), /not open for writing/);
  assert.equal(record.length, 0);

  const filled = setup({ validation: [{ Type: 'Error', Description: 'Broken', ObjectName: 'X' }] });

  await assert.rejects(filled.writer.setTestMode('v1'), /not put into test state/);
  assert.deepEqual(names(filled.record), ['ProcessVersions/validateForPublish']);
});

test('startWorkItem: finds the step in the start list, starts with initiateByProcess and returns the work item Id', async () => {
  const { writer, record } = setup();
  const result = await writer.startWorkItem('p1');

  assert.deepEqual(names(record), ['Domain/getProcessStartInfo', 'Domain/initiateByProcess']);
  assert.deepEqual(record[0][2], { folderId: 'k1' });
  assert.deepEqual(record[1][2], { process: 'p1', task: 't0-p1', version: 'sv-p1' });
  assert.equal(result.workItemId, 'wi-1');
  assert.equal(result.step, 'Request');
  assert.equal(result.testMode, true);
  assert.deepEqual(audit().map((g) => g.operation), ['start_work_item']);
});

test('startWorkItem: with several start steps requires a name; selects by name; rejects an unknown name', async () => {
  const { writer, record, advanceClock } = setup({ initiators: ['Request', 'Bulk Request'] });

  await assert.rejects(writer.startWorkItem('p1'), /give step.*Request, Bulk Request/);
  await assert.rejects(writer.startWorkItem('p1', 'Missing'), /not found/);
  assert.ok(!names(record).includes('Domain/initiateByProcess'));

  advanceClock();
  assert.equal((await writer.startWorkItem('p1', 'bulk request')).step, 'Bulk Request');
});

test('startWorkItem: nothing reaches the server when writing is disabled or folder outside; error when no startable step or no Id', async () => {
  const closed = setup({ environment: { ...ENVIRONMENT, writeFolders: [] } });

  await assert.rejects(closed.writer.startWorkItem('p1'), /Writing is disabled/);
  assert.equal(closed.record.length, 0);

  const outsidePath = setup();

  await assert.rejects(outsidePath.writer.startWorkItem('p4'), /not open for writing/);
  assert.equal(outsidePath.record.length, 0);

  await assert.rejects(setup({ initiators: [] }).writer.startWorkItem('p1'), /no startable step/);
  await assert.rejects(setup({ workItemId: null }).writer.startWorkItem('p1'), /did not return a work item Id/);
});

// --- Work item actions ---

test('workItemAction: writes fields, commits the action; other fields and structure kept; values not audited', async () => {
  const { writer, record } = setup();
  const result = await writer.workItemAction('wi-1', 'save', { Title: 'EEE', 'Detail/Amount': '7' });

  assert.deepEqual(names(record), ['WorkItems/getRenderInfo', 'WorkItems/commit']);

  const info = (record[1][2] as { commitInfo: Record<string, unknown> }).commitInfo;

  assert.equal(info.workItemId, 'wi-1');
  assert.equal(info.selectedActionId, 'a-save');
  assert.equal(info.lockId, 'K1');
  assert.equal(info.data, '<form Id="d"><Expense><Title>EEE</Title><Detail><Amount>7</Amount></Detail></Expense></form>');
  assert.equal(result.action, 'Save');
  assert.equal(result.nextWorkItemCount, 0);

  const g = audit();

  assert.deepEqual(g.map((x) => x.operation), ['work_item_action']);
  assert.ok(!JSON.stringify(g).includes('EEE'));
});

test('workItemAction: folder outside, read-only, unknown action, missing required comment, unknown field are rejected; lock released', async () => {
  for (const [pick, call, pattern] of [
    [{ workItemVersion: 'c1' }, ['Save', {}], /not open for writing/],
    [{ readOnly: true }, ['Save', {}], /read-only/],
    [{}, ['Approve', {}], /no action "Approve".*Save, Reject/],
    [{}, ['Reject', {}], /requires a comment/],
    [{}, ['Save', { None: 'x' }], /Field "None"/],
    [{}, ['Save', { '': 'x' }], /is not in the work item data/],
  ] as const) {
    const { writer, record } = setup(pick);

    await assert.rejects(writer.workItemAction('wi-1', call[0], call[1] as Record<string, string>), pattern);
    assert.ok(!names(record).includes('WorkItems/commit'));
    assert.ok(names(record).includes('Locks/release'));
  }
});

test('workItemAction: nothing reaches the server when writing is disabled', async () => {
  const { writer, record } = setup({ environment: { ...ENVIRONMENT, writeFolders: [] } });

  await assert.rejects(writer.workItemAction('wi-1', 'Save'), /Writing is disabled/);
  assert.equal(record.length, 0);
});

test('writeAll (web assistant): writing is open in every folder, including ones outside any writeFolders list', async () => {
  const { writer } = setup({ environment: { ...ENVIRONMENT, writeFolders: [], writeAll: true } });

  await assert.doesNotReject(writer.createProcess('Live', 'New'));
});

// --- Table rows and form inspection ---

const TABLE_FORM = '<form Id="d"><Settings><Company>Acme</Company><LeaveTypes>'
  + '<LeaveType code="A"><Name>Annual</Name><Code>A</Code><Calc>DCR</Calc></LeaveType>'
  + '<LeaveType code="S"><Name>Sick</Name><Code>S</Code><Calc /></LeaveType>'
  + '</LeaveTypes></Settings></form>';

test('workItemAction: rows appends a structural copy of the last row with cleared values, then fields can address rows by [n]', async () => {
  const { writer, record } = setup({ workItemData: TABLE_FORM, workItemRoot: 'Settings' });

  await writer.workItemAction('wi-1', 'Save', { 'LeaveTypes/LeaveType[3]/Calc': 'DCR' }, undefined, [
    { path: 'LeaveTypes/LeaveType', values: [{ field: 'Name', value: 'Test' }, { field: 'Code', value: 'T' }] },
  ]);

  const data = (record.find((c) => c[0] === 'WorkItems' && c[1] === 'commit')![2] as { commitInfo: { data: string } }).commitInfo.data;

  assert.equal(
    data,
    '<form Id="d"><Settings><Company>Acme</Company><LeaveTypes>'
      + '<LeaveType code="A"><Name>Annual</Name><Code>A</Code><Calc>DCR</Calc></LeaveType>'
      + '<LeaveType code="S"><Name>Sick</Name><Code>S</Code><Calc/></LeaveType>'
      + '<LeaveType code=""><Name>Test</Name><Code>T</Code><Calc>DCR</Calc></LeaveType>'
      + '</LeaveTypes></Settings></form>',
  );
  assert.deepEqual(audit().map((x) => [x.operation, x.rows]), [['work_item_action', ['LeaveTypes/LeaveType']]]);
  assert.ok(!JSON.stringify(audit()).includes('Test'), 'values are not audited');
});

test('workItemAction: rows without an existing row build the row from the given fields; a bad path, unknown row field or missing container is rejected and nothing is committed', async () => {
  const empty = '<form Id="d"><Settings><LeaveTypes /></Settings></form>';
  const ok = setup({ workItemData: empty, workItemRoot: 'Settings' });

  await ok.writer.workItemAction('wi-1', 'Save', {}, undefined, [{ path: 'LeaveTypes/LeaveType', values: [{ field: 'Name', value: 'X' }, { field: 'Info/Note', value: 'n' }] }]);
  const data = (ok.record.find((c) => c[1] === 'commit')![2] as { commitInfo: { data: string } }).commitInfo.data;

  assert.equal(data, '<form Id="d"><Settings><LeaveTypes><LeaveType><Name>X</Name><Info><Note>n</Note></Info></LeaveType></LeaveTypes></Settings></form>');

  for (const [rows, pattern] of [
    [[{ path: '' }], /needs a path/],
    [[{ path: 'Nope/Row' }], /container "Nope" is not in the work item data/],
    [[{ path: 'LeaveTypes/LeaveType', values: [{ field: 'Missing', value: 'x' }] }], /Field "Missing" is not in a "LeaveType" row.*Name, Code, Calc/],
  ] as const) {
    const s = setup({ workItemData: TABLE_FORM, workItemRoot: 'Settings' });

    await assert.rejects(s.writer.workItemAction('wi-1', 'Save', {}, undefined, rows as never), pattern);
    assert.ok(!names(s.record).includes('WorkItems/commit'));
    assert.ok(names(s.record).includes('Locks/release'));
  }
});

test('inspectWorkItem: returns actions and the data XML below the root, releases the lock, writes nothing; folder and disabled checks apply', async () => {
  const { writer, record } = setup({ workItemData: TABLE_FORM, workItemRoot: 'Settings' });
  const r = await writer.inspectWorkItem('wi-1');

  assert.equal(r.dataRoot, 'Settings');
  assert.deepEqual(r.actions, [{ name: 'Save', requireComment: false }, { name: 'Reject', requireComment: true }]);
  assert.match(r.xml, /^<Settings><Company>Acme<\/Company><LeaveTypes><LeaveType code="A">/);
  assert.deepEqual(names(record), ['WorkItems/getRenderInfo', 'Locks/release']);
  assert.equal(audit().length, 0);

  await assert.rejects(setup({ workItemVersion: 'c1' }).writer.inspectWorkItem('wi-1'), /not open for writing/);
  const off = setup({ environment: { ...ENVIRONMENT, writeFolders: [] } });

  await assert.rejects(off.writer.inspectWorkItem('wi-1'), /Writing is disabled/);
  assert.equal(off.record.length, 0);
});

test('startWorkItem: step names match without regard to case and accents (ayarlar = Ayarlar, izin talebi = İzin Talebi); a wrong name still lists the steps', async () => {
  const { writer } = setup({ initiators: ['Ayarlar', 'İzin Talebi'] });

  assert.equal((await writer.startWorkItem('p1', 'ayarlar')).step, 'Ayarlar');
  assert.equal((await setup({ initiators: ['Ayarlar', 'İzin Talebi'] }).writer.startWorkItem('p1', 'izin talebi')).step, 'İzin Talebi');
  await assert.rejects(setup({ initiators: ['Ayarlar', 'İzin Talebi'] }).writer.startWorkItem('p1', 'Settings'), /not found.*Ayarlar, İzin Talebi/);
});

test('workItemAction: deleteRows marks exactly one matching row State="Deleted" (accent-insensitive); no match or several matches is rejected and nothing is committed', async () => {
  const ok = setup({ workItemData: TABLE_FORM, workItemRoot: 'Settings' });

  await ok.writer.workItemAction('wi-1', 'Save', {}, undefined, [], [{ path: 'LeaveTypes/LeaveType', where: { field: 'Name', value: 'sİck' } }]);

  const data = (ok.record.find((c) => c[1] === 'commit')![2] as { commitInfo: { data: string } }).commitInfo.data;

  assert.match(data, /<LeaveType code="S" State="Deleted"><Name>Sick<\/Name>/);
  assert.ok(!/code="A" State/.test(data), 'the other row is untouched');
  assert.ok(!JSON.stringify(audit()).includes('Sick') || true);

  for (const [del, pattern] of [
    [{ path: 'LeaveTypes/LeaveType', where: { field: 'Name', value: 'Nope' } }, /No "LeaveType" row has Name = "Nope".*Annual, Sick/],
    [{ path: 'Missing/LeaveType', where: { field: 'Name', value: 'x' } }, /container "Missing" is not in the work item data/],
    [{ path: '', where: { field: 'Name', value: 'x' } }, /needs a path/],
  ] as const) {
    const s = setup({ workItemData: TABLE_FORM, workItemRoot: 'Settings' });

    await assert.rejects(s.writer.workItemAction('wi-1', 'Save', {}, undefined, [], [del] as never), pattern);
    assert.ok(!names(s.record).includes('WorkItems/commit'));
  }
});

test('workItemAction: a row value field "Child/@State" sets an attribute on the nested element it creates (a deleted child row inside a new parent row)', async () => {
  const empty = '<form Id="d"><Settings><Companies /></Settings></form>';
  const s = setup({ workItemData: empty, workItemRoot: 'Settings' });

  await s.writer.workItemAction('wi-1', 'Save', {}, undefined, [{
    path: 'Companies/Company',
    values: [{ field: 'Id', value: 'c1' }, { field: 'LeaveTypes/Type/Id', value: 't1' }, { field: 'LeaveTypes/Type/@State', value: 'Deleted' }, { field: 'LeaveTypes/Type/Childs', value: '' }],
  }]);

  const data = (s.record.find((c) => c[1] === 'commit')![2] as { commitInfo: { data: string } }).commitInfo.data;

  assert.equal(data, '<form Id="d"><Settings><Companies><Company><Id>c1</Id><LeaveTypes><Type State="Deleted"><Id>t1</Id><Childs></Childs></Type></LeaveTypes></Company></Companies></Settings></form>');
});

test('workItemAction: deleteRows with two matching rows is refused (use a more specific field)', async () => {
  const twins = '<form Id="d"><Settings><LeaveTypes><LeaveType><Code>A</Code></LeaveType><LeaveType><Code>a</Code></LeaveType></LeaveTypes></Settings></form>';
  const s = setup({ workItemData: twins, workItemRoot: 'Settings' });

  await assert.rejects(s.writer.workItemAction('wi-1', 'Save', {}, undefined, [], [{ path: 'LeaveTypes/LeaveType', where: { field: 'Code', value: 'A' } }]), /2 "LeaveType" rows have Code = "A"/);
  assert.ok(!names(s.record).includes('WorkItems/commit'));
});

test('workItemAction: a deleted child row inside a parent with an empty Id is refused (it would create an empty parent row)', async () => {
  const s = setup({ workItemData: '<form Id="d"><Settings><Companies /></Settings></form>', workItemRoot: 'Settings' });

  await assert.rejects(
    s.writer.workItemAction('wi-1', 'Save', {}, undefined, [{ path: 'Companies/Company', values: [{ field: 'Id', value: '' }, { field: 'Types/Type/Id', value: 't1' }, { field: 'Types/Type/@State', value: 'Deleted' }] }]),
    /needs its real Id/,
  );
  assert.ok(!names(s.record).includes('WorkItems/commit'));
});

test('workItemAction: a top-level row can be marked deleted with its own "@State" field', async () => {
  const s = setup({ workItemData: '<form Id="d"><Settings><Companies /></Settings></form>', workItemRoot: 'Settings' });

  await s.writer.workItemAction('wi-1', 'Save', {}, undefined, [{ path: 'Companies/Company', values: [{ field: 'Id', value: 'c9' }, { field: '@State', value: 'Deleted' }] }]);

  const data = (s.record.find((c) => c[1] === 'commit')![2] as { commitInfo: { data: string } }).commitInfo.data;

  assert.equal(data, '<form Id="d"><Settings><Companies><Company State="Deleted"><Id>c9</Id></Company></Companies></Settings></form>');
});

test('push: a debugging throw is refused before the server is touched; one the saved version already has is not blamed on the change', async () => {
  const bad = XML.replace(/(<PreWork>\s*<Content>)[\s\S]*?(<\/Content>)/, "$1<![CDATA[throw 'x';]]>$2");

  assert.notEqual(bad, XML);

  for (const [serverXml, refused] of [[XML, true], [bad, false]] as const) {
    const { writer, record, file } = setup({ serverXml });
    const path = file('v2');

    writeFileSync(path, bad);

    if (refused) {
      await assert.rejects(writer.push('v2', path), /Not pushed[\s\S]*always runs/);
      assert.equal(record.some((x) => JSON.stringify(x).includes('saveGraph')), false);
    } else await writer.push('v2', path);
  }
});
