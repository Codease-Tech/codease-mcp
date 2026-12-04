import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SiraliRpc } from '../src/codease/sirali.ts';
import { YazmaRpc } from '../src/codease/yazma-kapisi.ts';
import type { RpcTransport } from '../src/codease/rpc.ts';
import { YasakCagri } from '../src/hatalar.ts';
import { sahteRpc } from './destek.ts';

test('yazma kapısı: okuma ve izinli yazma çağrıları geçer', async () => {
  const { rpc: inner, kayit } = sahteRpc();
  const rpc = new YazmaRpc(inner);

  for (const [s, m] of [
    ['Folders', 'getFolderTree'], ['Folders', 'listProcesses'], ['Processes', 'get'], ['ProcessVersions', 'get'],
    ['Processes', 'create'], ['ProcessVersions', 'createVersion'], ['ProcessVersions', 'editGraph'], ['ProcessVersions', 'saveGraph'],
    ['ProcessVersions', 'validateForPublish'], ['ProcessVersions', 'commitGraph'], ['ProcessVersions', 'discardGraph'], ['Locks', 'release'],
  ] as const) await rpc.call(s, m, {});

  assert.equal(kayit.length, 12);
});

test('yazma kapısı: aktif yapma, silme ve başka her çağrı ağa çıkmadan reddedilir', async () => {
  const { rpc: inner, kayit } = sahteRpc();
  const rpc = new YazmaRpc(inner);

  for (const [s, m] of [
    ['ProcessVersions', 'deleteVersion'], ['ProcessVersions', 'copyTo'],
    ['Processes', 'deleteProcess'], ['Processes', 'update'], ['Processes', 'setAcl'], ['Processes', 'createByAI'],
    ['Folders', 'deleteFolder'], ['Folders', 'create'], ['Folders', 'setAcl'], ['WorkItems', 'initiate'], ['Locks', 'renew'], ['DataStore', 'executeQuery'],
  ] as const) await assert.rejects(rpc.call(s, m, {}), YasakCagri);

  assert.equal(kayit.length, 0);
});

test('yazma kapısı: changeState yalnızca "Active", "Archived" ya da "TestMode" ile geçer; başka durum reddedilir', async () => {
  const { rpc: inner, kayit } = sahteRpc();
  const rpc = new YazmaRpc(inner);

  for (const state of ['Editing', 'active', 'archived', 'testmode', undefined]) {
    await assert.rejects(rpc.call('ProcessVersions', 'changeState', { processId: 'p', versionId: 'v', state }), YasakCagri);
  }

  assert.equal(kayit.length, 0);

  await rpc.call('ProcessVersions', 'changeState', { processId: 'p', versionId: 'v', state: 'Active' });
  await rpc.call('ProcessVersions', 'changeState', { processId: 'p', versionId: 'v', state: 'Archived' });
  await rpc.call('ProcessVersions', 'changeState', { processId: 'p', versionId: 'v', state: 'TestMode' });
  await rpc.call('Domain', 'getProcessStartInfo', { folderId: 'k' });
  await rpc.call('Domain', 'initiateByProcess', { process: 'p', task: 't', version: 'v' });
  await rpc.call('WorkItems', 'getRenderInfo', { workItemId: 'w' });
  await rpc.call('WorkItems', 'commit', { commitInfo: {} });
  assert.equal(kayit.length, 7);
});

test('sıralı kuyruk: aynı anda tek istek; hata kuyruğu tıkamaz; parametre kopyalanır', async () => {
  let suren = 0;
  let enYuksek = 0;
  let n = 0;
  const gorulen: unknown[] = [];
  const inner: RpcTransport = {
    async call<T>(_s: string, _m: string, p?: Record<string, unknown>): Promise<T> {
      gorulen.push(p?.x);
      suren++;
      enYuksek = Math.max(enYuksek, suren);
      await new Promise((r) => setTimeout(r, 5));
      suren--;
      if (++n === 2) throw new Error('ikinci patladı');
      return n as T;
    },
  };
  const rpc = new SiraliRpc(inner);
  const p: Record<string, unknown> = { x: 1 };
  const sonuclar = [rpc.call('A', 'b', p), rpc.call('A', 'b', { x: 2 }), rpc.call('A', 'b', { x: 3 })];

  p.x = 99;

  const bitti = await Promise.allSettled(sonuclar);

  assert.equal(enYuksek, 1);
  assert.deepEqual(bitti.map((b) => b.status), ['fulfilled', 'rejected', 'fulfilled']);
  assert.deepEqual(gorulen, [1, 2, 3]);
});
