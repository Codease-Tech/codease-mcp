import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildServer } from '../src/tools.ts';
import { ToolCollector } from '../src/tool-registry.ts';
import { runInContext } from '../src/context.ts';
import { readPushRecord, writePushRecord, writeAuditLog } from '../src/audit-log.ts';

const EXAMPLE_XML = readFileSync(new URL('./fixtures/small-process.xml', import.meta.url), 'utf8');

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'agent-path-'));
  const work = join(root, 'work');
  mkdirSync(work, { recursive: true });
  const outside = mkdtempSync(join(tmpdir(), 'agent-outside-'));
  writeFileSync(join(outside, 'other.xml'), EXAMPLE_XML);
  const calls: string[] = [];
  const t = buildServer({
    openPlatform: () => ({}) as never,
    openWriter: () => ({ push: async (_s: string, file: string) => { calls.push(file); return {} as never; } }) as never,
  }, new ToolCollector());
  const call = (name: string, g: unknown, persistent?: string) => runInContext({ root, environments: [{ name: 'o', address: 'https://o.codease.io/', writeFolders: ['K'] }], token: () => 'T', ...(persistent ? { persistent } : {}) }, () => t.call(name, g));

  return { root, work, outside, call, calls };
}

test('review: in web mode process_outline and push_process reject paths outside the session work folder (the writer is never reached)', async () => {
  const { work, outside, call, calls } = setup();
  writeFileSync(join(work, 'inside.xml'), EXAMPLE_XML);

  for (const path of [join(outside, 'other.xml'), '../../etc/passwd', '/etc/hosts']) {
    const a = await call('process_outline', { file: path });
    assert.equal(a.error, true, path);
    assert.match(a.text, /outside/i);
    assert.ok(!a.text.includes('ProcessDefinition'));

    const b = await call('push_process', { environment: 'o', version: 'v1', file: path });
    assert.equal(b.error, true, path);
    assert.match(b.text, /outside/i);
  }
  assert.deepEqual(calls, []);

  assert.equal((await call('process_outline', { file: join(work, 'inside.xml') })).error, false);
  assert.equal((await call('process_outline', { file: 'inside.xml' })).error, false, 'a relative path is resolved against the work folder');
});

test('review: without a context (stdio mode) file paths are unrestricted (previous behaviour)', async () => {
  const { outside } = setup();
  const t = buildServer({ openPlatform: () => ({}) as never, openWriter: () => ({}) as never }, new ToolCollector());
  const r = await t.call('process_outline', { file: join(outside, 'other.xml') });
  assert.equal(r.error, false);
});

test('review: the audit log and push records go to the persistent directory (they survive the session directory)', () => {
  const { root } = setup();
  const persistent = mkdtempSync(join(tmpdir(), 'agent-persistent-'));
  const b = { root, environments: [], token: () => null, user: 'Alice', persistent };

  runInContext(b, () => {
    writeAuditLog({ operation: 'push_process' });
    writePushRecord({ environment: 'o', processId: 'p', versionId: 'v1', file: '/x.xml', sha256: 'a', storedSha: null, time: 'z' });
  });

  assert.match(readFileSync(join(persistent, 'audit.jsonl'), 'utf8'), /"operation":"push_process"/);
  assert.equal(runInContext(b, () => readPushRecord('o', 'v1'))?.processId, 'p');
  assert.throws(() => readFileSync(join(root, 'audit.jsonl')));
});
