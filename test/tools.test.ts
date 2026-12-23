import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { writeToken } from '../src/config.ts';
import { buildServer, type PlatformPort, type WriterPort } from '../src/tools.ts';
import type { Folder, Process, Version } from '../src/codease/platform.ts';
import { AppError } from '../src/errors.ts';
import { EXAMPLE_ENVIRONMENTS, tempRoot } from './support.ts';

const EXAMPLE_XML = readFileSync(fileURLToPath(new URL('./fixtures/small-process.xml', import.meta.url)), 'utf8');
const TOKEN = 'SECRET-TOKEN-123';

const FOLDERS: Folder[] = [
  { id: 'k1', name: 'HR', path: 'HR' },
  { id: 'k2', name: 'Leave', path: 'HR / Leave' },
];
const PROCESSES: Process[] = [
  { id: 'p1', name: 'Masraf', folderId: 'k1', folderPath: 'HR' },
  { id: 'p2', name: 'Leave Request', folderId: 'k2', folderPath: 'HR / Leave' },
  { id: 'p3', name: 'Leave Report', folderId: 'k2', folderPath: 'HR / Leave' },
];
const version = (id: string, number: string, state: Version['state']): Version => ({ id, processId: 'p1', number, state, description: 'first', editable: true, lastModified: '2026-11-20', lastModifiedBy: 'Ayşe' });
const VERSIONS = [version('v2', '2.0.0', 'Active'), version('v1', '1.0.0', 'Archived')];

const FORM_XML = `<ProcessDefinition Version="3" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <Pools><Pool Id="pl1" Name="Settings" RootElement="SettingsRoot" DefaultForm="f1">
    <Tasks><Task Id="t1" Name="Settings" Caption="Settings" IsInitiator="True" Type="Normal">
      <Actions><Action Id="a1" Name="Save" Caption="Save"/></Actions>
      <PreWork><Content><![CDATA[$Database.GetData('HR', 'LeaveSettings', 'Id', $SettingsID);]]></Content></PreWork>
      <PostWork><Content><![CDATA[$Database.ImportFromXml({ "Parameters": { "TargetSchema": "HR", "TargetTable": "LeaveTypes" }, "XPath": "Companies/Company", "Columns": [ { "Name": "Id" } ] });]]></Content></PostWork>
    </Task></Tasks>
    <Forms><Form Id="f1" Name="Settings"><Contents><Content XPath="Companies"/></Contents><Script><Content/></Script></Form></Forms>
  </Pool></Pools>
  <Schemas><schema xmlns="http://www.w3.org/2001/XMLSchema">
    <element name="SettingsRoot"><complexType><sequence><element name="Companies"><complexType><sequence><element minOccurs="0" maxOccurs="unbounded" name="Company" type="CompanyType"/></sequence></complexType></element></sequence></complexType></element>
    <complexType name="CompanyType"><sequence><element name="Id" type="xs:string"/></sequence></complexType>
  </schema></Schemas>
</ProcessDefinition>`;

function fakePlatform(extra: Partial<PlatformPort> = {}): PlatformPort {
  return {
    startSteps: async () => [{ name: 'Ayarlar', testMode: true }, { name: 'İzin Talebi', testMode: false }],
    queryData: async (q) => ({ columns: q.columns, rows: [['MT']] }),
    folders: async () => FOLDERS,
    processes: async (folderId?: string) => PROCESSES.filter((s) => !folderId || s.folderId === folderId),
    versions: async (processId: string) => {
      const process = PROCESSES.find((s) => s.id === processId);

      if (!process) throw new AppError(`Process not found: ${processId}`, 404);

      return { process, versions: VERSIONS };
    },
    findVersion: async (versionId: string) => {
      const found = VERSIONS.find((s) => s.id === versionId);

      if (!found) throw new AppError(`Version not found: ${versionId}`, 404);

      return { process: PROCESSES[0], version: found };
    },
    readXml: async (id: string) => (id === 'v2' ? FORM_XML : EXAMPLE_XML),
    ...extra,
  };
}

async function connect(platform: PlatformPort = fakePlatform(), environments: unknown = EXAMPLE_ENVIRONMENTS, writer?: WriterPort) {
  const root = tempRoot(environments);
  const opened: string[] = [];
  const server = buildServer({
    openPlatform: (environment) => {
      opened.push(environment);
      return platform;
    },
    ...(writer ? { openWriter: () => writer } : {}),
  });
  const [clientEnd, serverEnd] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });

  await Promise.all([server.connect(serverEnd), client.connect(clientEnd)]);

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<{ text: string; error: boolean }> => {
    const response = (await client.callTool({ name, arguments: args })) as { content: Array<{ type: string; text?: string }>; isError?: boolean };

    return { text: response.content.map((c) => c.text ?? '').join('\n'), error: response.isError === true };
  };

  return { client, call, root, opened };
}

const READ = ['list_environments', 'describe_form', 'list_start_steps', 'query_data', 'get_work_item', 'pull_process', 'process_outline', 'list_processes', 'list_versions', 'environment_capabilities', 'platform_knowledge', 'find_examples', 'read_knowledge_file', 'read_file', 'search_file'];
const WRITE = ['edit_file', 'write_file', 'design_process', 'push_process', 'save_process', 'create_folder', 'create_process', 'discard_push', 'open_version', 'activate_version', 'archive_version', 'set_version_test', 'start_work_item', 'work_item_action'];

test('twenty-nine tools are listed and no others (20 CodEase tools, 4 work-folder file tools, the design_process builder, 4 information tools); read tools are read-only, write tools are not', async () => {
  const { client } = await connect();
  const { tools } = await client.listTools();
  const find = (name: string) => tools.find((t) => t.name === name);

  assert.deepEqual(tools.map((t) => t.name).sort(), [...READ, ...WRITE].sort());
  assert.ok(READ.every((name) => find(name)?.annotations?.readOnlyHint === true && find(name)?.annotations?.destructiveHint === false));
  assert.ok(WRITE.every((name) => find(name)?.annotations?.readOnlyHint === false));
  assert.equal(find('save_process')?.annotations?.destructiveHint, true);
  assert.equal(find('discard_push')?.annotations?.destructiveHint, true);
  assert.equal(find('activate_version')?.annotations?.destructiveHint, true);
  assert.equal(find('archive_version')?.annotations?.destructiveHint, true);
  assert.equal(find('set_version_test')?.annotations?.destructiveHint, true);
  assert.equal(find('start_work_item')?.annotations?.destructiveHint, true);
  assert.equal(find('work_item_action')?.annotations?.destructiveHint, true);
  assert.ok(!tools.some((t) => /delete|remove/i.test(t.name)));
});

test('list_environments shows the login state and never the token', async () => {
  const { call } = await connect();

  assert.match((await call('list_environments')).text, /metropol.*https:\/\/ornek\.codease\.io\/.*not logged in/s);

  writeToken('metropol', TOKEN);

  const { text } = await call('list_environments');

  assert.match(text, /· logged in/);
  assert.ok(!text.includes(TOKEN));
});

test('with no environments it explains how to define one', async () => {
  const { call, root } = await connect();

  rmSync(join(root, 'environments.json'));
  assert.match((await call('list_environments')).text, /environments\.json/);
});

test('list_processes filters by folder and search', async () => {
  const { call } = await connect();

  assert.match((await call('list_processes', { environment: 'metropol' })).text, /Masraf[\s\S]*Leave Request[\s\S]*Leave Report/);

  const permission = (await call('list_processes', { environment: 'metropol', folder: 'leave' })).text;

  assert.ok(!permission.includes('Masraf') && permission.includes('p2') && permission.includes('p3'));

  const report = (await call('list_processes', { environment: 'metropol', search: 'REPORT' })).text;

  assert.ok(report.includes('p3') && !report.includes('p2'));
  assert.match((await call('list_processes', { environment: 'metropol', folder: 'missing' })).text, /no folder matches/i);
  assert.match((await call('list_processes', { environment: 'metropol', search: 'zzz' })).text, /no processes found/i);
});

test('list_processes caps the result at 200 lines and suggests narrowing down', async () => {
  const max = Array.from({ length: 450 }, (_, n) => ({ id: `id${n}`, name: `Process ${n}`, folderId: 'k1', folderPath: 'HR' }));
  const { call } = await connect(fakePlatform({ processes: async () => max }));
  const { text } = await call('list_processes', { environment: 'metropol' });

  assert.ok(text.includes('id199') && !text.includes('id200'));
  assert.match(text, /450/);
  assert.match(text, /folder or search/);
});

test('list_versions works with a process Id or name', async () => {
  const { call } = await connect();

  for (const process of ['p1', 'masraf']) {
    const { text, error } = await call('list_versions', { environment: 'metropol', process });

    assert.equal(error, false);
    assert.match(text, /2\.0\.0.*Active.*v2/s);
    assert.match(text, /1\.0\.0.*Archived.*v1/s);
    assert.match(text, /Ayşe/);
  }
});

test('list_versions: lists the candidates when a name matches several processes, says so when none match', async () => {
  const { call } = await connect();
  const max = await call('list_versions', { environment: 'metropol', process: 'leave' });

  assert.equal(max.error, true);
  assert.ok(max.text.includes('p2') && max.text.includes('p3'));

  const none = await call('list_versions', { environment: 'metropol', process: 'zzz' });

  assert.equal(none.error, true);
  assert.match(none.text, /no process named/i);
});

test('pull_process writes the file; the response has the file path and outline but no XML', async () => {
  const { call, root } = await connect();
  const { text, error } = await call('pull_process', { environment: 'metropol', version: 'v1' });
  const file = join(root, 'work', 'metropol', 'masraf-p1', 'v1.0.0-v1.xml');

  assert.equal(error, false);
  assert.ok(text.includes(file));
  assert.equal(readFileSync(file, 'utf8'), EXAMPLE_XML);
  assert.ok(!text.includes('<ProcessDefinition'));
  assert.ok(!text.includes('$Xml'));
  assert.match(text, /Pool "Masraf"/);
  assert.match(text, /Archived/);
});

test('pull_process also pulls the Active version and says it was only read', async () => {
  const { call } = await connect();
  const { text, error } = await call('pull_process', { environment: 'metropol', version: 'v2' });

  assert.equal(error, false);
  assert.match(text, /Active/);
  assert.match(text, /only read/);
});

test('pull_process does not overwrite a locally edited file and says so', async () => {
  const { call, root } = await connect();
  const file = join(root, 'work', 'metropol', 'masraf-p1', 'v1.0.0-v1.xml');

  await call('pull_process', { environment: 'metropol', version: 'v1' });
  writeFileSync(file, EXAMPLE_XML + '<!-- by hand -->');

  const { text } = await call('pull_process', { environment: 'metropol', version: 'v1' });

  assert.match(text, /locally edited/);
  assert.ok(readFileSync(file, 'utf8').endsWith('<!-- by hand -->'));
});

test('an error comes back as text with isError, without a stack trace', async () => {
  const { call } = await connect(fakePlatform({ processes: async () => { throw new AppError('The "metropol" session is not valid. Run this in a terminal: npm run login -- metropol', 401); } }));
  const known = await call('list_processes', { environment: 'metropol' });

  assert.equal(known.error, true);
  assert.match(known.text, /npm run login -- metropol/);
  assert.ok(!/\n\s+at /.test(known.text));

  const { call: call2 } = await connect(fakePlatform({ processes: async () => { throw new TypeError('x is not a function'); } }));
  const unexpected = await call2('list_processes', { environment: 'metropol' });

  assert.equal(unexpected.error, true);
  assert.match(unexpected.text, /Unexpected error/);
  assert.ok(!/\n\s+at /.test(unexpected.text));
});

test('an unknown environment is rejected before the platform is opened', async () => {
  const { call, opened } = await connect();
  const { text, error } = await call('list_processes', { environment: 'missing' });

  assert.equal(error, true);
  assert.match(text, /metropol/);
  assert.deepEqual(opened, []);
});

test('no tool response contains the token', async () => {
  const { call } = await connect();

  writeToken('metropol', TOKEN);

  const responses = [
    await call('list_environments'),
    await call('list_processes', { environment: 'metropol' }),
    await call('list_versions', { environment: 'metropol', process: 'p1' }),
    await call('pull_process', { environment: 'metropol', version: 'v1' }),
  ];

  assert.ok(responses.every((y) => !y.text.includes(TOKEN)));
});

test('process_outline shows the source for a file with provenance, says when there is none; a pool can be chosen', async () => {
  const { call, root } = await connect();

  await call('pull_process', { environment: 'metropol', version: 'v1' });

  const withProvenance = await call('process_outline', { file: join(root, 'work', 'metropol', 'masraf-p1', 'v1.0.0-v1.xml') });

  assert.match(withProvenance.text, /metropol.*Masraf.*1\.0\.0/s);
  assert.match(withProvenance.text, /Pool "Masraf"/);

  const foreign = join(root, 'foreign.xml');

  writeFileSync(foreign, EXAMPLE_XML);

  const withoutProvenance = await call('process_outline', { file: foreign, pool: 'Masraf' });

  assert.equal(withoutProvenance.error, false);
  assert.match(withoutProvenance.text, /no provenance/i);
  assert.match(withoutProvenance.text, /Step Onay/);
});

test('process_outline: a clear error when the file is missing or the XML is broken', async () => {
  const { call, root } = await connect();
  const none = await call('process_outline', { file: join(root, 'missing.xml') });

  assert.equal(none.error, true);
  assert.match(none.text, /file not found/i);

  const broken = join(root, 'broken.xml');

  writeFileSync(broken, '<ProcessDefinition>\n<a>\n</ProcessDefinition>');

  const result = await call('process_outline', { file: broken });

  assert.equal(result.error, true);
  assert.match(result.text, /line \d+/);
});

// --- review findings ---

test('the platform is opened once per environment and reopened when the token changes', async () => {
  const { call, opened } = await connect();

  writeToken('metropol', 'T1');
  await call('list_processes', { environment: 'metropol' });
  await call('list_versions', { environment: 'metropol', process: 'p1' });
  await call('list_processes', { environment: 'Metropol' });
  assert.deepEqual(opened, ['metropol']);

  writeToken('metropol', 'T2');
  await call('list_processes', { environment: 'metropol' });
  assert.deepEqual(opened, ['metropol', 'metropol']);
});

test('a long folder path can be filtered by its last folder name', async () => {
  const long = 'Information Technology and Digital Transformation Directorate / Enterprise Applications Department / Target Folder';
  const { call } = await connect(
    fakePlatform({
      folders: async () => [{ id: 'kx', name: 'Target Folder', path: long }],
      processes: async (folderId?: string) => (folderId === 'kx' ? [{ id: 'px', name: 'Remote Process', folderId: 'kx', folderPath: long }] : []),
    }),
  );

  assert.match((await call('list_processes', { environment: 'metropol', folder: 'target folder' })).text, /px/);
});

test('a search without letters or digits does not match everything and is rejected', async () => {
  const withProcess = [...PROCESSES, { id: 'p9', name: 'Approval Process', folderId: 'k1', folderPath: 'HR' }];
  const { call } = await connect(fakePlatform({ processes: async () => withProcess }));

  for (const input of [{ search: '?' }, { folder: '///' }]) {
    const { text, error } = await call('list_processes', { environment: 'metropol', ...input });

    assert.equal(error, true);
    assert.match(text, /letter or digit/);
    assert.ok(!text.includes('p9'));
  }

  const version = await call('list_versions', { environment: 'metropol', process: '***' });

  assert.equal(version.error, true);
  assert.match(version.text, /letter or digit/);
});

// --- Phase 2: write tools ---

function fakeWriter(extra: Partial<WriterPort> = {}): { writer: WriterPort; callRecord: unknown[][] } {
  const callRecord: unknown[][] = [];
  const newText = version('v9', '3.0.0', 'TestMode');
  const writer: WriterPort = {
    createFolder: async (...a) => (callRecord.push(['createFolder', ...a]), { id: 'f1', path: String(a[0]), created: true }),
    createProcess: async (...a) => (callRecord.push(['createProcess', ...a]), { process: PROCESSES[0], version: newText, file: '/tmp/x/v1.xml' }),
    openVersion: async (...a) => (callRecord.push(['openVersion', ...a]), { process: PROCESSES[0], version: newText, file: '/tmp/x/v3.xml', source: 'v2.0.0 (Active)' }),
    push: async (...a) => (callRecord.push(['push', ...a]), { diffs: [], validation: [], notes: [], compared: true, rolledBack: false }),
    save: async (...a) => (callRecord.push(['save', ...a]), { version: newText }),
    discard: async (...a) => void callRecord.push(['discard', ...a]),
    activate: async (...a) => (callRecord.push(['activate', ...a]), { version: { ...newText, state: 'Active' }, previousActive: version('v2', '2.0.0', 'Archived') }),
    archive: async (...a) => (callRecord.push(['archive', ...a]), { version: { ...newText, state: 'Archived' }, noActiveLeft: true }),
    setTestMode: async (...a) => (callRecord.push(['setTestMode', ...a]), { version: newText }),
    startWorkItem: async (...a) => (callRecord.push(['startWorkItem', ...a]), { process: PROCESSES[0], step: 'Request', versionId: 'v9', testMode: true, workItemId: 'wi-1' }),
    workItemAction: async (...a) => (callRecord.push(['workItemAction', ...a]), { process: PROCESSES[0], workItem: 'Request', action: 'Save', nextWorkItemCount: 0, nextWorkItemIds: [] }),
    inspectWorkItem: async (...a) => (callRecord.push(['inspectWorkItem', ...a]), { process: PROCESSES[0], workItem: 'Request', readOnly: false, actions: [{ name: 'Save', requireComment: false }, { name: 'Reject', requireComment: true }], dataRoot: 'Expense', xml: '<Expense><Title/></Expense>' }),
    ...extra,
  };

  return { writer, callRecord };
}

test('open_version finds the process by name; the response names the new version, the file and the next step', async () => {
  const { writer, callRecord } = fakeWriter();
  const { call } = await connect(fakePlatform(), EXAMPLE_ENVIRONMENTS, writer);
  const { text, error } = await call('open_version', { environment: 'metropol', process: 'masraf', description: 'AI trial' });

  assert.equal(error, false);
  assert.deepEqual(callRecord, [['openVersion', 'p1', 'AI trial', undefined]]);
  assert.match(text, /v3\.0\.0/);
  assert.match(text, /v9/);
  assert.match(text, /\/tmp\/x\/v3\.xml/);
  assert.match(text, /v2\.0\.0 \(Active\)/);
  assert.match(text, /push_process/);
});

test('create_process passes the folder and name to the writer', async () => {
  const { writer, callRecord } = fakeWriter();
  const { call } = await connect(fakePlatform(), EXAMPLE_ENVIRONMENTS, writer);
  const { text } = await call('create_process', { environment: 'metropol', folder: 'MCP Test', name: 'New' });

  assert.deepEqual(callRecord, [['createProcess', 'MCP Test', 'New']]);
  assert.match(text, /\/tmp\/x\/v1\.xml/);
});

test('push_process: a clean push says it is not saved yet and how to save', async () => {
  const { writer, callRecord } = fakeWriter();
  const { call } = await connect(fakePlatform(), EXAMPLE_ENVIRONMENTS, writer);
  const { text, error } = await call('push_process', { environment: 'metropol', version: ' v9 ', file: '/tmp/x/v3.xml' });

  assert.equal(error, false);
  assert.deepEqual(callRecord, [['push', 'v9', '/tmp/x/v3.xml']]);
  assert.match(text, /not saved yet/i);
  assert.match(text, /no structural difference/i);
  assert.match(text, /validation.*empty/i);
  assert.match(text, /save_process/);
});

test('push_process: lists each difference and validation entry and says saving will be refused', async () => {
  const { writer } = fakeWriter({
    push: async () => ({
      diffs: ['Pool "Main": step missing on the server: Payment'],
      validation: [{ type: 'Info', description: 'FieldCreate', object: 'Expenses.Note' }],
      notes: ['This process has no active version.'],
      compared: true,
      rolledBack: true,
    }),
  });
  const { call } = await connect(fakePlatform(), EXAMPLE_ENVIRONMENTS, writer);
  const { text } = await call('push_process', { environment: 'metropol', version: 'v9', file: '/tmp/x/v3.xml' });

  assert.match(text, /step missing on the server: Payment/);
  assert.match(text, /Info: FieldCreate \(Expenses\.Note\)/);
  assert.match(text, /no active version/);
  assert.match(text, /rolled back/);
  assert.doesNotMatch(text, /not saved yet/);
});

test('push_process: without a comparison it does not claim "no difference"', async () => {
  const { writer } = fakeWriter({ push: async () => ({ diffs: [], validation: [], notes: ['could not be read back'], compared: false, rolledBack: false }) });
  const { call } = await connect(fakePlatform(), EXAMPLE_ENVIRONMENTS, writer);
  const { text } = await call('push_process', { environment: 'metropol', version: 'v9', file: '/tmp/x/v3.xml' });

  assert.doesNotMatch(text, /no structural difference/i);
  assert.match(text, /was not compared/i);
});

test('save_process and discard_push report the result; a writer error comes back with isError', async () => {
  const { writer, callRecord } = fakeWriter();
  const { call } = await connect(fakePlatform(), EXAMPLE_ENVIRONMENTS, writer);

  assert.match((await call('save_process', { environment: 'metropol', version: 'v9' })).text, /saved.*TestMode.*not activated/is);
  assert.match((await call('discard_push', { environment: 'metropol', version: 'v9' })).text, /discarded/i);
  assert.deepEqual(callRecord, [['save', 'v9'], ['discard', 'v9']]);

  const active = await call('activate_version', { environment: 'metropol', version: ' v9 ' });

  assert.match(active.text, /activated.*v3\.0\.0.*Active/is);
  assert.match(active.text, /previous active version v2\.0\.0.*Archived/is);
  assert.deepEqual(callRecord.at(-1), ['activate', 'v9']);

  const archived = await call('archive_version', { environment: 'metropol', version: 'v9' });

  assert.match(archived.text, /archived.*v3\.0\.0.*Archived/is);
  assert.match(archived.text, /no active version/i);
  assert.deepEqual(callRecord.at(-1), ['archive', 'v9']);

  assert.match((await call('set_version_test', { environment: 'metropol', version: 'v9' })).text, /moved to test.*TestMode/is);
  assert.deepEqual(callRecord.at(-1), ['setTestMode', 'v9']);

  const act = await call('work_item_action', { environment: 'metropol', workItem: ' wi-1 ', action: 'Save', fields: { Description: 'E' } });

  assert.match(act.text, /action ran.*"Save"/is);
  assert.deepEqual(callRecord.at(-1), ['workItemAction', 'wi-1', 'Save', { Description: 'E' }, undefined, [], []]);

  const withRows = await call('work_item_action', { environment: 'metropol', workItem: 'wi-1', action: 'Save', rows: [{ path: 'Types/Type', values: [{ field: 'Name', value: 'N' }] }] });

  assert.equal(withRows.error, false);
  assert.deepEqual(callRecord.at(-1), ['workItemAction', 'wi-1', 'Save', {}, undefined, [{ path: 'Types/Type', values: [{ field: 'Name', value: 'N' }] }], []]);

  const shown = await call('get_work_item', { environment: 'metropol', workItem: 'wi-1' });

  assert.equal(shown.error, false);
  assert.match(shown.text, /Actions: Save, Reject \(needs a comment\)/);
  assert.match(shown.text, /<Expense><Title\/><\/Expense>/);

  const closed = fakeWriter({ save: async () => { throw new AppError('Writing is off in environment "metropol". To enable it, add "writeFolders" in environments.json.', 403); } });
  const b = await connect(fakePlatform(), EXAMPLE_ENVIRONMENTS, closed.writer);
  const { text, error } = await b.call('save_process', { environment: 'metropol', version: 'v9' });

  assert.equal(error, true);
  assert.match(text, /writeFolders/);
});

test('write tool responses contain no XML or token; no writer is opened for an unknown environment', async () => {
  const { writer, callRecord } = fakeWriter();
  const { call, root } = await connect(fakePlatform(), EXAMPLE_ENVIRONMENTS, writer);

  writeToken('metropol', TOKEN);

  const responses = [
    await call('open_version', { environment: 'metropol', process: 'p1', description: 'x' }),
    await call('push_process', { environment: 'metropol', version: 'v9', file: join(root, 'x.xml') }),
    await call('save_process', { environment: 'metropol', version: 'v9' }),
  ];

  assert.ok(responses.every((y) => !y.text.includes(TOKEN) && !y.text.includes('<ProcessDefinition')));

  const before = callRecord.length;
  const { error } = await call('save_process', { environment: 'missing', version: 'v9' });

  assert.equal(error, true);
  assert.equal(callRecord.length, before);
});

test('query_data: passes the arguments to the platform and returns the table as JSON', async () => {
  const { call } = await connect();
  const r = await call('query_data', { environment: 'metropol', version: 'v2', schema: 'HR', table: 'LeaveTypes', columns: ['Code'] });

  assert.equal(r.error, false);
  assert.equal(r.text, '{"columns":["Code"],"rows":[["MT"]]}');
});

test('describe_form: digest and a full lossless file are produced; a missing pool lists the pools', async () => {
  const { call } = await connect();
  const r = await call('describe_form', { environment: 'metropol', version: 'v2', pool: 'Settings' });

  assert.equal(r.error, false);
  assert.match(r.text, /Full lossless JSON.*\.describe-Settings\.json/);
  assert.match(r.text, /"rootElement": "SettingsRoot"/);
  assert.match(r.text, /"table": "LeaveTypes"/);
  assert.match(r.text, /"repeats": true/);
  assert.match(r.text, /"importPlans"/);
  assert.match(r.text, /"rowPath": "Companies\/Company"/);

  const bad = await call('describe_form', { environment: 'metropol', version: 'v2', pool: 'Nope' });

  assert.equal(bad.error, true);
  assert.match(bad.text, /No pool matches "Nope"\. Pools .*: Settings \(SettingsRoot\)/);
});
