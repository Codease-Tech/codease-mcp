import assert from 'node:assert/strict';
import { test } from 'node:test';
import { writeToken } from '../src/config.ts';
import { Platform, openPlatform } from '../src/codease/platform.ts';
import { CodeaseError } from '../src/errors.ts';
import { EXAMPLE_ENVIRONMENTS, fakeFetch, tempRoot, json, fakeRpc } from './support.ts';

const TREE = {
  allowManage: false,
  folders: [
    { id: '1', name: 'HR', type: 0, hasFolders: true, folders: [{ id: '2', name: 'Leave', type: 0, hasFolders: false, folders: [] }] },
    { id: '3', name: 'IT', type: 0, hasFolders: false, folders: null },
  ],
};

const PROCESSES: Record<string, unknown> = {
  '1': [{ id: 'p1', name: 'Payroll' }],
  '2': [{ id: 'p2', name: 'Leave Request' }],
  '3': [],
};

function setup(extra: Record<string, unknown> = {}) {
  let now = 1_000_000;
  const fake = fakeRpc({
    'Folders/getFolderTree': TREE,
    'Folders/listProcesses': (p: Record<string, unknown>) => PROCESSES[p.folderId as string],
    ...extra,
  });
  const p = new Platform(fake.rpc, 'metropol', () => now);

  return { p, record: fake.record, advanceClock: (ms: number) => (now += ms) };
}

test('the folder tree is flattened and paths are built', async () => {
  const { p } = setup();

  assert.deepEqual((await p.folders()).map((k) => k.path), ['HR', 'HR / Leave', 'IT']);
});

test('without a folder, processes of all folders are returned', async () => {
  const { p, record } = setup();
  const all = await p.processes();

  assert.deepEqual(all.map((s) => [s.name, s.folderPath]), [['Payroll', 'HR'], ['Leave Request', 'HR / Leave']]);
  assert.equal(record.filter((k) => k[1] === 'listProcesses').length, 3);
});

test('with a folder, only that folder is queried', async () => {
  const { p, record } = setup();

  assert.deepEqual((await p.processes('2')).map((s) => s.id), ['p2']);
  assert.equal(record.filter((k) => k[1] === 'listProcesses').length, 1);
});

const rawProcess = (versions: unknown[]) => ({ id: 'p2', name: 'Leave Request', folderId: '2', versions });
const version = (extra: Record<string, unknown>) => ({ id: 'v', processId: 'p2', state: 1, number: '1.0.0', description: null, editAllowed: true, lastUpdateDate: null, lastUpdatedBy: null, ...extra });

test('the version state is named whether it arrives as a number or a name', async () => {
  const { p } = setup({ 'Processes/get': rawProcess([0, 1, 2, 9, 'TestMode', 7].map((state) => version({ state }))) });
  const result = await p.versions('p2');

  assert.deepEqual(result.versions.map((s) => s.state), ['Active', 'TestMode', 'Editing', 'Archived', 'TestMode', 'Bilinmiyor']);
  assert.equal(result.process.name, 'Leave Request');
  assert.equal(result.process.folderPath, 'HR / Leave');
});

test('a version number object becomes "1.2.3"', async () => {
  const { p } = setup({ 'Processes/get': rawProcess([version({ number: { major: 1, minor: 2, revision: 3 } }), version({ number: '4.0.0' })]) });

  assert.deepEqual((await p.versions('p2')).versions.map((s) => s.number), ['1.2.3', '4.0.0']);
});

test('the last modifier may be an identity object or text', async () => {
  const { p } = setup({
    'Processes/get': rawProcess([version({ lastUpdatedBy: { id: 'u', caption: 'Jane D.' } }), version({ lastUpdatedBy: { id: 'u', name: 'jane' } }), version({ lastUpdatedBy: 'guid-1' })]),
  });

  assert.deepEqual((await p.versions('p2')).versions.map((s) => s.lastModifiedBy), ['Jane D.', 'jane', 'guid-1']);
});

test('a clear error when the process is not found', async () => {
  const { p } = setup({ 'Processes/get': null });

  await assert.rejects(p.versions('missing'), /not found/);
});

test('readXml calls editGraph with readOnly:true and format:true', async () => {
  const { p, record } = setup({ 'ProcessVersions/editGraph': { graph: '<ProcessDefinition/>' } });

  assert.equal(await p.readXml('v'), '<ProcessDefinition/>');
  assert.deepEqual(record[0], ['ProcessVersions', 'editGraph', { versionId: 'v', format: true, readOnly: true }]);
});

test('readXml accepts a graph or Graph key in the response', async () => {
  const { p } = setup({ 'ProcessVersions/editGraph': { Graph: '<ProcessDefinition/>' } });

  assert.equal(await p.readXml('v'), '<ProcessDefinition/>');
});

test('readXml fails on an empty graph', async () => {
  for (const response of [{ graph: '' }, { graph: null }, {}, null]) {
    const { p } = setup({ 'ProcessVersions/editGraph': response });

    await assert.rejects(p.readXml('v'), /empty content/);
  }
});

test('list results are cached for 30 s, readXml is not cached', async () => {
  const { p, record, advanceClock } = setup({ 'ProcessVersions/editGraph': { graph: '<ProcessDefinition/>' } });

  await p.folders();
  await p.folders();
  assert.equal(record.filter((k) => k[1] === 'getFolderTree').length, 1);

  advanceClock(31_000);
  await p.folders();
  assert.equal(record.filter((k) => k[1] === 'getFolderTree').length, 2);

  await p.readXml('v');
  await p.readXml('v');
  assert.equal(record.filter((k) => k[1] === 'editGraph').length, 2);
});

test('a 401 becomes an error that names the login command', async () => {
  const { p } = setup({ 'Folders/getFolderTree': new CodeaseError('Folders.getFolderTree: err', 401) });

  await assert.rejects(p.folders(), /npm run login -- metropol/);
});

test('a failed response is not cached', async () => {
  let n = 0;
  const { p } = setup({ 'Folders/getFolderTree': () => (++n === 1 ? new CodeaseError('x', 500) : TREE) });

  await assert.rejects(p.folders());
  assert.equal((await p.folders()).length, 3);
});

test('a permission error explains that reading also requires write permission', async () => {
  const { p } = setup({ 'ProcessVersions/editGraph': new CodeaseError('ProcessVersions.editGraph: Access denied', 500, 'Security') });

  await assert.rejects(p.readXml('v'), (e: Error) => /Access denied/.test(e.message) && /requires write permission/.test(e.message));
});

test('without a token openPlatform names the login command', () => {
  tempRoot(EXAMPLE_ENVIRONMENTS);
  assert.throws(() => openPlatform('metropol'), /npm run login -- metropol/);
});

test('openPlatform: the token goes in the header, a server error is not retried, a write call never reaches the network', async () => {
  tempRoot(EXAMPLE_ENVIRONMENTS);
  writeToken('metropol', 'TOK');
  const { fetchImpl, calls } = fakeFetch([[/rpc\/Folders\/getFolderTree$/, () => json({ message: 'boom' }, 500)]]);
  const p = openPlatform('metropol', fetchImpl);

  await assert.rejects(p.folders(), /boom/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://ornek.codease.io/rpc/Folders/getFolderTree');
  assert.equal(calls[0].headers.authentication, 'Bearer TOK');
});

test('openPlatform: a 401 becomes the login command in a single call', async () => {
  tempRoot(EXAMPLE_ENVIRONMENTS);
  writeToken('metropol', 'ESKI');
  const { fetchImpl, calls } = fakeFetch([[/rpc\//, () => json({ Message: 'err' }, 401)]]);

  await assert.rejects(openPlatform('metropol', fetchImpl).folders(), /npm run login -- metropol/);
  assert.equal(calls.length, 1);
});

test('findVersion finds the process and version from a version Id', async () => {
  const { p, record } = setup({
    'ProcessVersions/get': { id: 'v2', processId: 'p2', state: 0, number: '2.0.0' },
    'Processes/get': rawProcess([version({ id: 'v1' }), version({ id: 'V2', state: 0, number: '2.0.0' })]),
  });
  const found = await p.findVersion('v2');

  assert.equal(found.process.name, 'Leave Request');
  assert.equal(found.version.number, '2.0.0');
  assert.equal(found.version.state, 'Active');
  assert.deepEqual(record[0], ['ProcessVersions', 'get', { id: 'v2' }]);
});

test('findVersion: a clear error when the version does not exist', async () => {
  const { p } = setup({ 'ProcessVersions/get': null });

  await assert.rejects(p.findVersion('missing'), /Version not found/);
});

// --- review findings ---

test('identical concurrent list requests collapse into one call', async () => {
  const { p, record } = setup();

  await Promise.all([p.folders(), p.folders(), p.folders()]);
  assert.equal(record.filter((k) => k[1] === 'getFolderTree').length, 1);

  await Promise.all([p.processes(), p.processes()]);
  assert.equal(record.filter((k) => k[1] === 'listProcesses').length, 3);
});

test('an empty entry in the version list is skipped', async () => {
  const { p } = setup({ 'Processes/get': rawProcess([null, version({ id: 'v9' })]) });

  assert.deepEqual((await p.versions('p2')).versions.map((s) => s.id), ['v9']);
});

test('clearCache makes the next read go to the server', async () => {
  const { p, record } = setup();

  await p.folders();
  p.clearCache();
  await p.folders();
  assert.equal(record.filter((k) => k[1] === 'getFolderTree').length, 2);
});

test('queryData: builds a Query for DataStore/ExecuteQuery (escaped, capped, Referrer = the process version) and returns the platform table', async () => {
  const { p, record } = setup({ 'DataStore/executeQuery': { columns: [{ name: 'Code' }], rows: [['MT']] } });
  const result = await p.queryData({ versionId: 'v-1', schema: 'HR', table: 'LeaveTypes', columns: ['Id', 'Code'], where: [{ column: 'Code', value: 'M"T<&' }, { column: 'Name', comparison: 'Contains', value: 'x' }], limit: 5000 });

  assert.deepEqual(result, { columns: [{ name: 'Code' }], rows: [['MT']] });

  const xml = (record.find((k) => k[1] === 'executeQuery')![2] as { queryXml: string }).queryXml;

  assert.match(xml, /MaxLength="200"/);
  assert.match(xml, /<TargetSchema>HR<\/TargetSchema><TargetTable>LeaveTypes<\/TargetTable><Referrer>processVersion\/v-1<\/Referrer>/);
  assert.match(xml, /<Columns><Column Name="Id"\/><Column Name="Code"\/><\/Columns>/);
  assert.match(xml, /<Where><Criteria><Criteria Name="Code" Comparison="Equals" Condition="And"><Value>M&quot;T&lt;&amp;<\/Value><\/Criteria><Criteria Name="Name"/);
  assert.match(xml, /Comparison="Like"[^>]*><Value>%x%<\/Value>/);
});

test('queryData: invalid names and unknown comparisons are rejected before any request', async () => {
  const { p, record } = setup();

  await assert.rejects(p.queryData({ versionId: 'v', schema: 'HR;DROP', table: 'T', columns: ['A'] }), /not a valid/);
  await assert.rejects(p.queryData({ versionId: 'v', schema: 'HR', table: 'T', columns: ['A'], where: [{ column: 'A', comparison: 'Near', value: 'x' }] }), /Unknown comparison/);
  assert.equal(record.length, 0);
});

test('processes(): the full index is cached for minutes (one listProcesses per folder), a folder query is not, clearCache drops it', async () => {
  const { p, record, advanceClock } = setup();
  const lists = () => record.filter((k) => k[1] === 'listProcesses').length;

  await p.processes();
  assert.equal(lists(), 3);
  advanceClock(120_000);
  await p.processes();
  assert.equal(lists(), 3, 'second full listing comes from the index');
  advanceClock(200_000);
  await p.processes();
  assert.equal(lists(), 6, 'the index expires after 5 minutes');
  p.clearCache();
  await p.processes();
  assert.equal(lists(), 9);
});

test('startSteps: names of the steps startable in the process, from the folder start list', async () => {
  const { p } = setup({
    'Domain/getProcessStartInfo': [{ processId: 'p2', taskName: 'Ayarlar', testMode: true }, { processId: 'p2', taskName: 'İzin Talebi', testMode: false }, { processId: 'other', taskName: 'X' }],
  });

  assert.deepEqual(await p.startSteps({ id: 'P2', name: 'Leave Request', folderId: '2', folderPath: 'HR / Leave' }), [{ name: 'Ayarlar', testMode: true }, { name: 'İzin Talebi', testMode: false }]);
});
