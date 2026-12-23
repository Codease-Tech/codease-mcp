import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SequentialRpc } from '../src/codease/sequential.ts';
import { WriteGateRpc } from '../src/codease/write-gate.ts';
import type { RpcTransport } from '../src/codease/rpc.ts';
import { ForbiddenCall } from '../src/errors.ts';
import { fakeRpc } from './support.ts';

test('write gate: reads and allowed write calls pass', async () => {
  const { rpc: inner, record } = fakeRpc();
  const rpc = new WriteGateRpc(inner);

  for (const [s, m] of [
    ['Folders', 'getFolderTree'], ['Folders', 'listProcesses'], ['Processes', 'get'], ['ProcessVersions', 'get'],
    ['Folders', 'create'], ['Processes', 'create'], ['ProcessVersions', 'createVersion'], ['ProcessVersions', 'editGraph'], ['ProcessVersions', 'saveGraph'],
    ['ProcessVersions', 'validateForPublish'], ['ProcessVersions', 'commitGraph'], ['ProcessVersions', 'discardGraph'], ['Locks', 'release'],
  ] as const) await rpc.call(s, m, {});

  assert.equal(record.length, 13);
});

test('write gate: activation, deletion and every other call are rejected without touching the network', async () => {
  const { rpc: inner, record } = fakeRpc();
  const rpc = new WriteGateRpc(inner);

  for (const [s, m] of [
    ['ProcessVersions', 'deleteVersion'], ['ProcessVersions', 'copyTo'],
    ['Processes', 'deleteProcess'], ['Processes', 'update'], ['Processes', 'setAcl'], ['Processes', 'createByAI'],
    ['Folders', 'deleteFolder'], ['Folders', 'setAcl'], ['Folders', 'update'], ['Folders', 'setParent'], ['WorkItems', 'initiate'], ['Locks', 'renew'], ['DataStore', 'executeQuery'],
  ] as const) await assert.rejects(rpc.call(s, m, {}), ForbiddenCall);

  assert.equal(record.length, 0);
});

test('write gate: changeState passes only with "Active", "Archived" or "TestMode"; any other state is rejected', async () => {
  const { rpc: inner, record } = fakeRpc();
  const rpc = new WriteGateRpc(inner);

  for (const state of ['Editing', 'active', 'archived', 'testmode', undefined]) {
    await assert.rejects(rpc.call('ProcessVersions', 'changeState', { processId: 'p', versionId: 'v', state }), ForbiddenCall);
  }

  assert.equal(record.length, 0);

  await rpc.call('ProcessVersions', 'changeState', { processId: 'p', versionId: 'v', state: 'Active' });
  await rpc.call('ProcessVersions', 'changeState', { processId: 'p', versionId: 'v', state: 'Archived' });
  await rpc.call('ProcessVersions', 'changeState', { processId: 'p', versionId: 'v', state: 'TestMode' });
  await rpc.call('Domain', 'getProcessStartInfo', { folderId: 'k' });
  await rpc.call('Domain', 'initiateByProcess', { process: 'p', task: 't', version: 'v' });
  await rpc.call('WorkItems', 'getRenderInfo', { workItemId: 'w' });
  await rpc.call('WorkItems', 'commit', { commitInfo: {} });
  assert.equal(record.length, 7);
});

test('sequential queue: one request at a time; an error does not block the queue; parameters are copied', async () => {
  let elapsed = 0;
  let highest = 0;
  let n = 0;
  const seen: unknown[] = [];
  const inner: RpcTransport = {
    async call<T>(_s: string, _m: string, p?: Record<string, unknown>): Promise<T> {
      seen.push(p?.x);
      elapsed++;
      highest = Math.max(highest, elapsed);
      await new Promise((r) => setTimeout(r, 5));
      elapsed--;
      if (++n === 2) throw new Error('second one failed');
      return n as T;
    },
  };
  const rpc = new SequentialRpc(inner);
  const p: Record<string, unknown> = { x: 1 };
  const results = [rpc.call('A', 'b', p), rpc.call('A', 'b', { x: 2 }), rpc.call('A', 'b', { x: 3 })];

  p.x = 99;

  const done = await Promise.allSettled(results);

  assert.equal(highest, 1);
  assert.deepEqual(done.map((b) => b.status), ['fulfilled', 'rejected', 'fulfilled']);
  assert.deepEqual(seen, [1, 2, 3]);
});
