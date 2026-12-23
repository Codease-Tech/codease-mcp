import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { buildServer } from '../src/tools.ts';
import { ToolCollector } from '../src/tool-registry.ts';
import type { Environment } from '../src/config.ts';
import { runInContext } from '../src/context.ts';
import type { Folder, Process } from '../src/codease/platform.ts';

const FOLDERS: Folder[] = [{ id: 'k1', name: 'HR', path: 'HR' }];
const PROCESSES: Process[] = [{ id: 'p1', name: 'Masraf', folderId: 'k1', folderPath: 'HR' }];
const ENVIRONMENT: Environment = { name: 'metropol', address: 'https://ornek.codease.io/', writeFolders: [] };
const CONTEXT = { root: '/tmp/registry-test', environments: [ENVIRONMENT], token: () => 'T' };

const ALL_TOOLS = [
  'list_environments', 'describe_form', 'list_start_steps', 'query_data', 'list_processes', 'list_versions', 'pull_process', 'process_outline', 'create_folder', 'create_process', 'open_version', 'push_process',
  'save_process', 'activate_version', 'archive_version', 'set_version_test', 'start_work_item', 'get_work_item', 'work_item_action', 'discard_push',
  'read_file', 'search_file', 'edit_file', 'write_file', 'design_process', 'environment_capabilities', 'platform_knowledge', 'find_examples', 'read_knowledge_file',
];

function collector(): ToolCollector {
  return buildServer(
    { openPlatform: () => ({ folders: async () => FOLDERS, processes: async () => PROCESSES } as never), openWriter: () => ({}) as never },
    new ToolCollector(),
  );
}

test('definitions() returns all 29 tools; read-only/destructive flags are kept', () => {
  const t = collector();
  const definitions = t.definitions();

  assert.deepEqual(definitions.map((x) => x.name).sort(), [...ALL_TOOLS].sort());
  assert.equal(definitions.find((x) => x.name === 'list_processes')!.readOnly, true);
  assert.equal(definitions.find((x) => x.name === 'create_process')!.readOnly, false);
  assert.equal(definitions.find((x) => x.name === 'save_process')!.destructive, true);
  assert.ok(definitions.every((x) => x.description.length > 10));
});

test('the list_processes schema marks environment required and folder and search optional', () => {
  const schema = collector().definitions().find((x) => x.name === 'list_processes')!.schema as { type: string; properties: Record<string, { type: string; description?: string }>; required?: string[] };

  assert.equal(schema.type, 'object');
  assert.deepEqual(schema.required, ['environment']);
  assert.deepEqual(Object.keys(schema.properties).sort(), ['environment', 'folder', 'search']);
  assert.equal(schema.properties.environment.type, 'string');
  assert.match(schema.properties.environment.description ?? '', /Environment name/);
  assert.ok(!('$schema' in schema));
});

test('a tool without input (list_environments) has an empty object schema', () => {
  const schema = collector().definitions().find((x) => x.name === 'list_environments')!.schema;
  assert.deepEqual(JSON.parse(JSON.stringify(schema)), { type: 'object', properties: {} });
});

test('call: runs the tool body and returns the text (environment/token from the context)', async () => {
  const r = await runInContext(CONTEXT, () => collector().call('list_processes', { environment: 'metropol' }));

  assert.equal(r.error, false);
  assert.match(r.text, /HR · Masraf · p1/);
});

test('call: missing or mistyped input gives error:true naming the field; the tool body does not run', async () => {
  const t = collector();
  const missing = await runInContext(CONTEXT, () => t.call('list_processes', {}));
  const wrong = await runInContext(CONTEXT, () => t.call('list_processes', { environment: 5 }));
  const nullInput = await runInContext(CONTEXT, () => t.call('list_processes', null));

  for (const r of [missing, wrong, nullInput]) {
    assert.equal(r.error, true);
    assert.match(r.text, /^Invalid input:/);
    assert.match(r.text, /environment/);
  }
});

test('call: an unknown tool gives error:true', async () => {
  const r = await collector().call('no_such_tool', {});
  assert.deepEqual(r, { text: 'Unknown tool: no_such_tool', error: true });
});

test('call: a tool error (AppError) comes back as error:true with its message, without throwing', async () => {
  const r = await runInContext(CONTEXT, () => collector().call('list_processes', { environment: 'missing' }));
  assert.equal(r.error, true);
  assert.match(r.text, /missing/);
});

test('registry: the collector can also be used directly (registerTool + call)', async () => {
  const t = new ToolCollector();
  t.registerTool('greet', { description: 'Says hello', inputSchema: { name: z.string() }, annotations: { readOnlyHint: true } }, async ({ name }: { name: string }) => ({ content: [{ type: 'text', text: `hello ${name}` }] }));

  assert.deepEqual(await t.call('greet', { name: 'Ayşe' }), { text: 'hello Ayşe', error: false });
  assert.equal(t.definitions()[0].readOnly, true);
});
