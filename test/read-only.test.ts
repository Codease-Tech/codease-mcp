import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ReadOnlyRpc } from '../src/codease/read-only.ts';
import { ForbiddenCall } from '../src/errors.ts';
import type { RpcTransport } from '../src/codease/rpc.ts';
import { fakeRpc } from './support.ts';

test('allowed read calls pass through', async () => {
  const { rpc: inner, record } = fakeRpc();
  const rpc = new ReadOnlyRpc(inner);

  for (const [s, m, p] of [
    ['Folders', 'getFolderTree', {}],
    ['Folders', 'listProcesses', { folderId: 'f' }],
    ['Processes', 'get', { id: 'p' }],
    ['ProcessVersions', 'getDiagram', { versionId: 'v', culture: 'tr' }],
    ['ProcessVersions', 'get', { id: 'v' }],
    ['ProcessVersions', 'editGraph', { versionId: 'v', format: true, readOnly: true }],
  ] as const) await rpc.call(s, m, p);

  assert.equal(record.length, 6);
});

test('write calls are rejected without touching the network', async () => {
  const { rpc: inner, record } = fakeRpc();
  const rpc = new ReadOnlyRpc(inner);

  for (const [s, m] of [
    ['ProcessVersions', 'saveGraph'], ['ProcessVersions', 'commitGraph'], ['ProcessVersions', 'discardGraph'],
    ['ProcessVersions', 'changeState'], ['ProcessVersions', 'deleteVersion'], ['ProcessVersions', 'createVersion'],
    ['ProcessVersions', 'copyTo'], ['Processes', 'deleteProcess'], ['Processes', 'create'], ['WorkItems', 'initiate'],
  ] as const) await assert.rejects(rpc.call(s, m, {}), ForbiddenCall);

  assert.equal(record.length, 0);
});

test('editGraph is rejected unless readOnly is true', async () => {
  const { rpc: inner, record } = fakeRpc();
  const rpc = new ReadOnlyRpc(inner);

  await assert.rejects(rpc.call('ProcessVersions', 'editGraph', { versionId: 'v', format: true }), ForbiddenCall);
  await assert.rejects(rpc.call('ProcessVersions', 'editGraph', { versionId: 'v', format: true, readOnly: false }), ForbiddenCall);
  await assert.rejects(rpc.call('ProcessVersions', 'editGraph', { versionId: 'v', format: true, readOnly: 'true' }), ForbiddenCall);
  await assert.rejects(rpc.call('ProcessVersions', 'editGraph'), ForbiddenCall);
  assert.equal(record.length, 0);
});

test('requests go one after another', async () => {
  let elapsed = 0;
  let maxConcurrent = 0;
  const inner: RpcTransport = {
    async call<T>(): Promise<T> {
      elapsed++;
      maxConcurrent = Math.max(maxConcurrent, elapsed);
      await new Promise((r) => setTimeout(r, 10));
      elapsed--;
      return undefined as T;
    },
  };
  const rpc = new ReadOnlyRpc(inner);

  await Promise.all([1, 2, 3, 4, 5].map(() => rpc.call('Folders', 'getFolderTree')));

  assert.equal(maxConcurrent, 1);
});

test('a failing call does not block the queue', async () => {
  let n = 0;
  const inner: RpcTransport = {
    async call<T>(): Promise<T> {
      if (++n === 1) throw new Error('first one failed');
      return 'tamam' as T;
    },
  };
  const rpc = new ReadOnlyRpc(inner);
  const first = rpc.call('Folders', 'getFolderTree');
  const second = rpc.call('Folders', 'getFolderTree');

  await assert.rejects(first, /first one failed/);
  assert.equal(await second, 'tamam');
});

test('a parameter changed after the check is not sent to the server', async () => {
  const { rpc: inner, record } = fakeRpc();
  const rpc = new ReadOnlyRpc(inner);
  const params: Record<string, unknown> = { versionId: 'v', format: true, readOnly: true };
  const waiting = rpc.call('ProcessVersions', 'editGraph', params);

  params.readOnly = false;
  await waiting;

  assert.equal(record[0][2].readOnly, true);
});
