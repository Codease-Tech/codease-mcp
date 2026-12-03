import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SaltOkunurRpc } from '../src/codease/salt-okunur.ts';
import { YasakCagri } from '../src/hatalar.ts';
import type { RpcTransport } from '../src/codease/rpc.ts';
import { sahteRpc } from './destek.ts';

test('izinli okuma çağrıları içeri geçer', async () => {
  const { rpc: inner, kayit } = sahteRpc();
  const rpc = new SaltOkunurRpc(inner);

  for (const [s, m, p] of [
    ['Folders', 'getFolderTree', {}],
    ['Folders', 'listProcesses', { folderId: 'f' }],
    ['Processes', 'get', { id: 'p' }],
    ['ProcessVersions', 'getDiagram', { versionId: 'v', culture: 'tr' }],
    ['ProcessVersions', 'get', { id: 'v' }],
    ['ProcessVersions', 'editGraph', { versionId: 'v', format: true, readOnly: true }],
  ] as const) await rpc.call(s, m, p);

  assert.equal(kayit.length, 6);
});

test('yazma çağrıları ağa çıkmadan reddedilir', async () => {
  const { rpc: inner, kayit } = sahteRpc();
  const rpc = new SaltOkunurRpc(inner);

  for (const [s, m] of [
    ['ProcessVersions', 'saveGraph'], ['ProcessVersions', 'commitGraph'], ['ProcessVersions', 'discardGraph'],
    ['ProcessVersions', 'changeState'], ['ProcessVersions', 'deleteVersion'], ['ProcessVersions', 'createVersion'],
    ['ProcessVersions', 'copyTo'], ['Processes', 'deleteProcess'], ['Processes', 'create'], ['WorkItems', 'initiate'],
  ] as const) await assert.rejects(rpc.call(s, m, {}), YasakCagri);

  assert.equal(kayit.length, 0);
});

test('editGraph readOnly true değilse reddedilir', async () => {
  const { rpc: inner, kayit } = sahteRpc();
  const rpc = new SaltOkunurRpc(inner);

  await assert.rejects(rpc.call('ProcessVersions', 'editGraph', { versionId: 'v', format: true }), YasakCagri);
  await assert.rejects(rpc.call('ProcessVersions', 'editGraph', { versionId: 'v', format: true, readOnly: false }), YasakCagri);
  await assert.rejects(rpc.call('ProcessVersions', 'editGraph', { versionId: 'v', format: true, readOnly: 'true' }), YasakCagri);
  await assert.rejects(rpc.call('ProcessVersions', 'editGraph'), YasakCagri);
  assert.equal(kayit.length, 0);
});

test('istekler sırayla gider', async () => {
  let suren = 0;
  let enYuksekEszamanli = 0;
  const inner: RpcTransport = {
    async call<T>(): Promise<T> {
      suren++;
      enYuksekEszamanli = Math.max(enYuksekEszamanli, suren);
      await new Promise((r) => setTimeout(r, 10));
      suren--;
      return undefined as T;
    },
  };
  const rpc = new SaltOkunurRpc(inner);

  await Promise.all([1, 2, 3, 4, 5].map(() => rpc.call('Folders', 'getFolderTree')));

  assert.equal(enYuksekEszamanli, 1);
});

test('bir çağrı hata verirse kuyruk tıkanmaz', async () => {
  let n = 0;
  const inner: RpcTransport = {
    async call<T>(): Promise<T> {
      if (++n === 1) throw new Error('ilk patladı');
      return 'tamam' as T;
    },
  };
  const rpc = new SaltOkunurRpc(inner);
  const ilk = rpc.call('Folders', 'getFolderTree');
  const ikinci = rpc.call('Folders', 'getFolderTree');

  await assert.rejects(ilk, /ilk patladı/);
  assert.equal(await ikinci, 'tamam');
});

test('denetimden sonra değiştirilen parametre sunucuya gitmez', async () => {
  const { rpc: inner, kayit } = sahteRpc();
  const rpc = new SaltOkunurRpc(inner);
  const params: Record<string, unknown> = { versionId: 'v', format: true, readOnly: true };
  const bekleyen = rpc.call('ProcessVersions', 'editGraph', params);

  params.readOnly = false;
  await bekleyen;

  assert.equal(kayit[0][2].readOnly, true);
});
