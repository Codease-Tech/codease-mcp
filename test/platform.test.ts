import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tokenYaz } from '../src/ayar.ts';
import { Platform, platformAc } from '../src/codease/platform.ts';
import { CodeaseError } from '../src/hatalar.ts';
import { ORNEK_ORTAMLAR, fakeFetch, geciciKok, json, sahteRpc } from './destek.ts';

const AGAC = {
  allowManage: false,
  folders: [
    { id: '1', name: 'İK', type: 0, hasFolders: true, folders: [{ id: '2', name: 'İzin', type: 0, hasFolders: false, folders: [] }] },
    { id: '3', name: 'BT', type: 0, hasFolders: false, folders: null },
  ],
};

const SURECLER: Record<string, unknown> = {
  '1': [{ id: 'p1', name: 'Bordro' }],
  '2': [{ id: 'p2', name: 'İzin Talebi' }],
  '3': [],
};

function kur(ek: Record<string, unknown> = {}) {
  let simdi = 1_000_000;
  const sahte = sahteRpc({
    'Folders/getFolderTree': AGAC,
    'Folders/listProcesses': (p: Record<string, unknown>) => SURECLER[p.folderId as string],
    ...ek,
  });
  const p = new Platform(sahte.rpc, 'metropol', () => simdi);

  return { p, kayit: sahte.kayit, ilerlet: (ms: number) => (simdi += ms) };
}

test('klasör ağacı düzleşir ve yol üretir', async () => {
  const { p } = kur();

  assert.deepEqual((await p.klasorler()).map((k) => k.yol), ['İK', 'İK / İzin', 'BT']);
});

test('klasör verilmezse tüm klasörlerin süreçleri gelir', async () => {
  const { p, kayit } = kur();
  const hepsi = await p.surecler();

  assert.deepEqual(hepsi.map((s) => [s.ad, s.klasorYolu]), [['Bordro', 'İK'], ['İzin Talebi', 'İK / İzin']]);
  assert.equal(kayit.filter((k) => k[1] === 'listProcesses').length, 3);
});

test('klasör verilirse yalnız o klasör sorulur', async () => {
  const { p, kayit } = kur();

  assert.deepEqual((await p.surecler('2')).map((s) => s.id), ['p2']);
  assert.equal(kayit.filter((k) => k[1] === 'listProcesses').length, 1);
});

const surec = (versions: unknown[]) => ({ id: 'p2', name: 'İzin Talebi', folderId: '2', versions });
const surum = (ek: Record<string, unknown>) => ({ id: 'v', processId: 'p2', state: 1, number: '1.0.0', description: null, editAllowed: true, lastUpdateDate: null, lastUpdatedBy: null, ...ek });

test('sürüm durumu sayı ya da ad olarak gelse de adlandırılır', async () => {
  const { p } = kur({ 'Processes/get': surec([0, 1, 2, 9, 'TestMode', 7].map((state) => surum({ state }))) });
  const sonuc = await p.surumler('p2');

  assert.deepEqual(sonuc.surumler.map((s) => s.durum), ['Active', 'TestMode', 'Editing', 'Archived', 'TestMode', 'Bilinmiyor']);
  assert.equal(sonuc.surec.ad, 'İzin Talebi');
  assert.equal(sonuc.surec.klasorYolu, 'İK / İzin');
});

test('sürüm numarası nesne gelirse "1.2.3" olur', async () => {
  const { p } = kur({ 'Processes/get': surec([surum({ number: { major: 1, minor: 2, revision: 3 } }), surum({ number: '4.0.0' })]) });

  assert.deepEqual((await p.surumler('p2')).surumler.map((s) => s.no), ['1.2.3', '4.0.0']);
});

test('son değiştiren kimlik nesnesi ya da metin olabilir', async () => {
  const { p } = kur({
    'Processes/get': surec([surum({ lastUpdatedBy: { id: 'u', caption: 'Ayşe Y.' } }), surum({ lastUpdatedBy: { id: 'u', name: 'ayse' } }), surum({ lastUpdatedBy: 'guid-1' })]),
  });

  assert.deepEqual((await p.surumler('p2')).surumler.map((s) => s.sonDegistiren), ['Ayşe Y.', 'ayse', 'guid-1']);
});

test('süreç bulunamazsa anlaşılır hata', async () => {
  const { p } = kur({ 'Processes/get': null });

  await assert.rejects(p.surumler('yok'), /bulunamadı/);
});

test("xmlOku editGraph'ı readOnly:true ve format:true ile çağırır", async () => {
  const { p, kayit } = kur({ 'ProcessVersions/editGraph': { graph: '<ProcessDefinition/>' } });

  assert.equal(await p.xmlOku('v'), '<ProcessDefinition/>');
  assert.deepEqual(kayit[0], ['ProcessVersions', 'editGraph', { versionId: 'v', format: true, readOnly: true }]);
});

test('xmlOku yanıtta graph ya da Graph anahtarını kabul eder', async () => {
  const { p } = kur({ 'ProcessVersions/editGraph': { Graph: '<ProcessDefinition/>' } });

  assert.equal(await p.xmlOku('v'), '<ProcessDefinition/>');
});

test('xmlOku boş graph gelirse hata verir', async () => {
  for (const yanit of [{ graph: '' }, { graph: null }, {}, null]) {
    const { p } = kur({ 'ProcessVersions/editGraph': yanit });

    await assert.rejects(p.xmlOku('v'), /boş/);
  }
});

test('liste sonuçları 30 sn önbelleklenir, xmlOku önbelleklenmez', async () => {
  const { p, kayit, ilerlet } = kur({ 'ProcessVersions/editGraph': { graph: '<ProcessDefinition/>' } });

  await p.klasorler();
  await p.klasorler();
  assert.equal(kayit.filter((k) => k[1] === 'getFolderTree').length, 1);

  ilerlet(31_000);
  await p.klasorler();
  assert.equal(kayit.filter((k) => k[1] === 'getFolderTree').length, 2);

  await p.xmlOku('v');
  await p.xmlOku('v');
  assert.equal(kayit.filter((k) => k[1] === 'editGraph').length, 2);
});

test('401, giriş komutunu söyleyen hataya çevrilir', async () => {
  const { p } = kur({ 'Folders/getFolderTree': new CodeaseError('Folders.getFolderTree: err', 401) });

  await assert.rejects(p.klasorler(), /npm run giris -- metropol/);
});

test('hatalı yanıt önbelleğe alınmaz', async () => {
  let n = 0;
  const { p } = kur({ 'Folders/getFolderTree': () => (++n === 1 ? new CodeaseError('x', 500) : AGAC) });

  await assert.rejects(p.klasorler());
  assert.equal((await p.klasorler()).length, 3);
});

test('yetki hatası, okumanın da yazma yetkisi istediğini açıklar', async () => {
  const { p } = kur({ 'ProcessVersions/editGraph': new CodeaseError('ProcessVersions.editGraph: Access denied', 500, 'Security') });

  await assert.rejects(p.xmlOku('v'), (e: Error) => /Access denied/.test(e.message) && /yazma yetkiniz olmalı/.test(e.message));
});

test('token yoksa platformAc giriş komutunu söyler', () => {
  geciciKok(ORNEK_ORTAMLAR);
  assert.throws(() => platformAc('metropol'), /npm run giris -- metropol/);
});

test('platformAc: token başlıkta gider, sunucu hatası yeniden denenmez, yazma çağrısı ağa çıkmaz', async () => {
  geciciKok(ORNEK_ORTAMLAR);
  tokenYaz('metropol', 'TOK');
  const { fetchImpl, calls } = fakeFetch([[/rpc\/Folders\/getFolderTree$/, () => json({ message: 'patladı' }, 500)]]);
  const p = platformAc('metropol', fetchImpl);

  await assert.rejects(p.klasorler(), /patladı/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://ornek.codease.io/rpc/Folders/getFolderTree');
  assert.equal(calls[0].headers.authentication, 'Bearer TOK');
});

test('platformAc: 401 tek çağrıda giriş komutuna çevrilir', async () => {
  geciciKok(ORNEK_ORTAMLAR);
  tokenYaz('metropol', 'ESKI');
  const { fetchImpl, calls } = fakeFetch([[/rpc\//, () => json({ Message: 'err' }, 401)]]);

  await assert.rejects(platformAc('metropol', fetchImpl).klasorler(), /npm run giris -- metropol/);
  assert.equal(calls.length, 1);
});

test('surumBul sürüm Id\'sinden süreci ve sürümü bulur', async () => {
  const { p, kayit } = kur({
    'ProcessVersions/get': { id: 'v2', processId: 'p2', state: 0, number: '2.0.0' },
    'Processes/get': surec([surum({ id: 'v1' }), surum({ id: 'V2', state: 0, number: '2.0.0' })]),
  });
  const bulunan = await p.surumBul('v2');

  assert.equal(bulunan.surec.ad, 'İzin Talebi');
  assert.equal(bulunan.surum.no, '2.0.0');
  assert.equal(bulunan.surum.durum, 'Active');
  assert.deepEqual(kayit[0], ['ProcessVersions', 'get', { id: 'v2' }]);
});

test('surumBul: sürüm yoksa anlaşılır hata', async () => {
  const { p } = kur({ 'ProcessVersions/get': null });

  await assert.rejects(p.surumBul('yok'), /Sürüm bulunamadı/);
});

// --- inceleme bulguları ---

test('aynı anda gelen aynı liste istekleri tek çağrıya iner', async () => {
  const { p, kayit } = kur();

  await Promise.all([p.klasorler(), p.klasorler(), p.klasorler()]);
  assert.equal(kayit.filter((k) => k[1] === 'getFolderTree').length, 1);

  await Promise.all([p.surecler(), p.surecler()]);
  assert.equal(kayit.filter((k) => k[1] === 'listProcesses').length, 3);
});

test('sürüm listesinde boş kayıt atlanır', async () => {
  const { p } = kur({ 'Processes/get': surec([null, surum({ id: 'v9' })]) });

  assert.deepEqual((await p.surumler('p2')).surumler.map((s) => s.id), ['v9']);
});

test('onbellegiTemizle sonraki okumayı sunucudan yaptırır', async () => {
  const { p, kayit } = kur();

  await p.klasorler();
  p.onbellegiTemizle();
  await p.klasorler();
  assert.equal(kayit.filter((k) => k[1] === 'getFolderTree').length, 2);
});
