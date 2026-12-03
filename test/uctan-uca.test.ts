import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tokenYaz } from '../src/ayar.ts';
import { baglantiAc } from '../src/baglanti.ts';
import { fakeFetch, geciciKok, json } from './destek.ts';

const XML = readFileSync(fileURLToPath(new URL('./ornek/kucuk-surec.xml', import.meta.url)), 'utf8');

/** Sunucunun durumunu taklit eden sahte: gerçek istemci, kapılar, Platform ve Yazici birlikte çalışır. */
function sahteSunucu() {
  const surumler = [
    { id: 'v1', processId: 'p1', state: 0, number: '1.0.0', description: 'canlı', editAllowed: true, lastUpdateDate: 't1', lastUpdatedBy: { caption: 'Ayşe' } },
  ] as Array<Record<string, unknown>>;
  const asil: Record<string, string> = { v1: XML };
  const kopya: Record<string, string> = {};
  let kilit = 0;
  let saat = 1;
  const yol = (c: { url: string }): string => new URL(c.url).pathname.replace(/^\/rpc\//, '');
  const { fetchImpl, calls } = fakeFetch([
    [/\/rpc\//, (c) => {
      const p = JSON.parse(c.body ?? '{}') as Record<string, string>;
      const s = surumler.find((x) => x.id === (p.versionId ?? p.id));

      switch (yol(c)) {
        case 'Folders/getFolderTree': return json({ d: { folders: [{ id: 'k1', name: 'MCP Deneme', folders: [] }, { id: 'k2', name: 'Canlı', folders: [] }] } });
        case 'Folders/listProcesses': return json({ d: p.folderId === 'k1' ? [{ id: 'p1', name: 'Masraf' }] : [] });
        case 'Processes/get': return json({ d: { id: 'p1', name: 'Masraf', folderId: 'k1', versions: surumler } });
        case 'ProcessVersions/get': return json({ d: s });
        case 'ProcessVersions/createVersion': {
          surumler.unshift({ id: 'v2', processId: 'p1', state: 1, number: '2.0.0', description: p.description, editAllowed: true, lastUpdateDate: `t${++saat}`, lastUpdatedBy: null });
          asil.v2 = '<ProcessDefinition Version="4"><Pools /></ProcessDefinition>';

          return json({ d: { id: 'v2', number: '2.0.0' } });
        }
        case 'ProcessVersions/editGraph':
          if ((p as Record<string, unknown>).readOnly === true) return json({ d: { graph: asil[p.versionId] } });
          if (s) s.state = 2;

          return json({ d: { graph: kopya[p.versionId] ?? asil[p.versionId], lockId: `L${++kilit}` } });
        case 'ProcessVersions/saveGraph': kopya[p.versionId] = p.graph; return json({ d: null });
        case 'ProcessVersions/validateForPublish': return json({ d: [] });
        case 'ProcessVersions/commitGraph':
          asil[p.versionId] = kopya[p.versionId];
          delete kopya[p.versionId];
          if (s) { s.state = 1; s.lastUpdateDate = `t${++saat}`; }

          return json({ d: true });
        case 'Locks/release': return json({ d: null });
        default: return json({ message: 'beklenmeyen çağrı' }, 500);
      }
    }],
  ]);

  return { fetchImpl, calls, asil, surumler, yollar: () => calls.map(yol) };
}

test('uçtan uca: sürüm aç → düzenle → gönder → kaydet; aktif sürüme hiç yazılmaz', async () => {
  geciciKok({ ortamlar: { metropol: { adres: 'https://ornek.codease.io/', yazmaKlasorleri: ['MCP Deneme'] } } });
  tokenYaz('metropol', 'T');

  const sunucu = sahteSunucu();
  const { yazici, platform } = baglantiAc('metropol', sunucu.fetchImpl);
  const gercekSimdi = Date.now;
  let ileri = 0;

  Date.now = () => gercekSimdi() + ileri;

  try {
    const acilan = await yazici.surumAc('p1', 'AI denemesi');

    assert.equal(acilan.surum.id, 'v2');
    assert.equal(acilan.surum.durum, 'TestMode');
    assert.equal(readFileSync(acilan.dosya, 'utf8'), XML);

    const yeni = XML.replace('Taslak Kaydet', 'Taslağa Al');

    writeFileSync(acilan.dosya, yeni);
    ileri += 6000;

    const gonderim = await yazici.gonder('v2', acilan.dosya);

    assert.deepEqual([gonderim.farklar, gonderim.denetim], [[], []]);
    assert.equal(sunucu.asil.v2.includes('Taslağa Al'), false);

    ileri += 6000;
    assert.equal((await yazici.kaydet('v2')).surum.durum, 'TestMode');
    assert.equal(sunucu.asil.v2, yeni);
    assert.equal(sunucu.asil.v1, XML);
    assert.equal(sunucu.surumler.find((s) => s.id === 'v1')?.state, 0);
    assert.equal(await platform.xmlOku('v2'), yeni);

    ileri += 6000;
    await assert.rejects(yazici.gonder('v1', acilan.dosya), /Active/);

    const yazan = sunucu.calls.filter((c) => /saveGraph|commitGraph|"readOnly":false/.test(c.url + (c.body ?? '')));

    assert.ok(yazan.length > 0 && yazan.every((c) => JSON.parse(c.body ?? '{}').versionId === 'v2'));
    assert.ok(!sunucu.yollar().some((y) => /changeState|delete|copyTo/i.test(y)));
    assert.ok(sunucu.calls.every((c) => c.headers.authentication === 'Bearer T'));
  } finally {
    Date.now = gercekSimdi;
  }
});
