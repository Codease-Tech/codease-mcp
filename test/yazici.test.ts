import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Ortam } from '../src/ayar.ts';
import { dosyaKaydet, kunyeOku } from '../src/calisma.ts';
import type { Klasor, Surec, Surum } from '../src/codease/platform.ts';
import { Yazici, farklariBul, type OkumaKapisi } from '../src/codease/yazici.ts';
import { AppError, CodeaseError } from '../src/hatalar.ts';
import { geciciKok, sahteRpc, type Kayit } from './destek.ts';

const XML = readFileSync(fileURLToPath(new URL('./ornek/kucuk-surec.xml', import.meta.url)), 'utf8');
const ORTAM: Ortam = { ad: 'metropol', adres: 'https://ornek.codease.io/', yazmaKlasorleri: ['MCP Deneme'] };

const KLASORLER: Klasor[] = [
  { id: 'k1', ad: 'MCP Deneme', yol: 'MCP Deneme' },
  { id: 'k2', ad: 'Alt', yol: 'MCP Deneme / Alt' },
  { id: 'k3', ad: 'MCP Deneme 2', yol: 'MCP Deneme 2' },
  { id: 'k4', ad: 'Canlı', yol: 'Canlı' },
];
const surec = (id: string, k: Klasor, ad = `Süreç ${id}`): Surec => ({ id, ad, klasorId: k.id, klasorYolu: k.yol });
const surum = (id: string, surecId: string, no: string, durum: Surum['durum'], ek: Partial<Surum> = {}): Surum => ({
  id, surecId, no, durum, aciklama: '', duzenlenebilir: true, sonDegisiklik: `tarih-${id}`, sonDegistiren: 'Ayşe', ...ek,
});

interface Secenek {
  ortam?: Ortam;
  denetim?: unknown[] | (() => unknown[]);
  discardHata?: Error;
  /** Kaçıncı editGraph çağrısı hata versin (1'den başlar). */
  editHata?: number;
  /** saveGraph'ta sunucunun sakladığı XML'i değiştirir (sunucunun yeniden yazmasını taklit eder). */
  donustur?: (xml: string) => string;
  kilitli?: boolean;
  saveHata?: Error;
  commit?: boolean;
  /** xmlOku'nun döndüreceği (sunucuda kayıtlı) XML. */
  sunucuXml?: string;
  /** getProcessStartInfo'nun her süreç için döndüreceği başlatıcı adım adları. */
  baslaticilar?: string[];
  /** initiateByProcess yanıtı. */
  isId?: unknown;
  /** getRenderInfo'daki işin sürüm Id'si (klasör denetimi bundan yapılır). */
  isSurumu?: string;
  salt?: boolean;
}

function kur(sec: Secenek = {}) {
  geciciKok();

  const ortam = sec.ortam ?? ORTAM;
  const surecler: Surec[] = [surec('p1', KLASORLER[0], 'Masraf'), surec('p2', KLASORLER[1]), surec('p3', KLASORLER[2]), surec('p4', KLASORLER[3])];
  const surumler: Record<string, Surum[]> = {
    p1: [surum('v2', 'p1', '2.0.0', 'TestMode'), surum('v1', 'p1', '1.0.0', 'Active')],
    p2: [surum('a1', 'p2', '1.0.0', 'TestMode')],
    p3: [surum('b1', 'p3', '1.0.0', 'TestMode')],
    p4: [surum('c1', 'p4', '1.0.0', 'TestMode')],
  };
  const saklanan: Record<string, string> = {};
  let simdi = 1_000_000;
  let temizleme = 0;
  let n = 0;
  let editSayisi = 0;
  const bul = (surumId: string): Surum => {
    const s = Object.values(surumler).flat().find((x) => x.id === surumId);

    if (!s) throw new AppError(`Sürüm bulunamadı: ${surumId}`, 404);

    return s;
  };
  const oku: OkumaKapisi = {
    klasorler: async () => KLASORLER,
    surecler: async (klasorId?: string) => surecler.filter((s) => !klasorId || s.klasorId === klasorId),
    surumler: async (surecId: string) => {
      const s = surecler.find((x) => x.id === surecId);

      if (!s) throw new AppError(`Süreç bulunamadı: ${surecId}`, 404);

      return { surec: s, surumler: surumler[surecId] ?? [] };
    },
    surumBul: async (surumId: string) => {
      const s = bul(surumId);

      return { surec: surecler.find((x) => x.id === s.surecId) as Surec, surum: s };
    },
    xmlOku: async () => sec.sunucuXml ?? XML,
    onbellegiTemizle: () => void temizleme++,
  };
  const { rpc, kayit } = sahteRpc({
    'ProcessVersions/editGraph': (p: Record<string, unknown>) => {
      if (sec.kilitli) return { graph: XML, lockedBy: { caption: 'Mehmet K.' }, lockExpiresAt: 'x' };
      if (++editSayisi === sec.editHata) return new CodeaseError('ProcessVersions.editGraph: zaman aşımı', 504);

      bul(p.versionId as string).durum = 'Editing';

      return { graph: saklanan[p.versionId as string] ?? XML, lockId: `L${++n}` };
    },
    'ProcessVersions/saveGraph': (p: Record<string, unknown>) => {
      if (sec.saveHata) return sec.saveHata;

      saklanan[p.versionId as string] = (sec.donustur ?? ((x) => x))(p.graph as string);
      bul(p.versionId as string).durum = 'Editing';

      return undefined;
    },
    'ProcessVersions/validateForPublish': () => (typeof sec.denetim === 'function' ? sec.denetim() : (sec.denetim ?? [])),
    'ProcessVersions/commitGraph': (p: Record<string, unknown>) => {
      if (sec.commit === false) return false;

      const s = bul(p.versionId as string);

      s.durum = 'TestMode';
      s.sonDegisiklik = 'tarih-kayit-sonrasi';

      return true;
    },
    'ProcessVersions/discardGraph': (p: Record<string, unknown>) => {
      if (sec.discardHata) return sec.discardHata;

      delete saklanan[p.versionId as string];
      bul(p.versionId as string).durum = 'TestMode';

      return undefined;
    },
    'Locks/release': () => undefined,
    'Domain/getProcessStartInfo': (p: Record<string, unknown>) =>
      surecler
        .filter((s) => s.klasorId === p.folderId)
        .flatMap((s) => (sec.baslaticilar ?? ['Talep']).map((ad, i) => ({ processId: s.id, taskId: `t${i}-${s.id}`, taskName: ad, versionId: `sv-${s.id}`, testMode: true }))),
    'Domain/initiateByProcess': () => ('isId' in sec ? sec.isId : 'is-1'),
    'WorkItems/getRenderInfo': () => ({
      processVersionId: sec.isSurumu ?? 'v2',
      lockId: 'K1',
      isReadOnly: sec.salt === true,
      workItem: { id: 'is-1', caption: 'Talep' },
      dataRoot: 'Masraf',
      data: { contents: '<form Id="d"><Masraf><Baslik /><Detay><Tutar>5</Tutar></Detay></Masraf></form>' },
      actions: [{ id: 'a-save', name: 'Save', requireComment: false }, { id: 'a-red', name: 'Reject', requireComment: true }],
    }),
    'WorkItems/commit': () => [],
    'ProcessVersions/changeState': (p: Record<string, unknown>) => {
      const s = bul(p.versionId as string);

      if (p.state === 'Active') for (const x of surumler[s.surecId]) if (x.durum === 'Active') x.durum = 'Archived';
      s.durum = p.state as Surum['durum'];

      return undefined;
    },
    'ProcessVersions/createVersion': (p: Record<string, unknown>) => {
      const yeni = surum('vYeni', p.processId as string, '3.0.0', 'TestMode');

      surumler[p.processId as string].unshift(yeni);

      return { Id: 'vYeni', Number: '3.0.0' };
    },
    'Processes/create': (p: Record<string, unknown>) => {
      const k = KLASORLER.find((x) => x.id === p.folderId) as Klasor;

      surecler.push(surec('pYeni', k, p.name as string));
      surumler.pYeni = [surum('yv1', 'pYeni', '1.0.0', 'TestMode')];

      return { id: 'pYeni', name: p.name };
    },
  });
  const yazici = new Yazici(ortam, oku, rpc, () => simdi);
  /** Bir sürümün çekilmiş, künyeli dosyasını üretir. */
  const dosya = (surumId: string, xml = XML, o: Ortam = ortam): string => {
    const s = bul(surumId);

    return dosyaKaydet(o, surecler.find((x) => x.id === s.surecId) as Surec, { ...s }, xml).dosya;
  };

  return { yazici, kayit, dosya, saklanan, surecler, surumler, bul, ilerlet: (ms = 6000) => (simdi += ms), temizlemeSayisi: () => temizleme };
}

const adlar = (kayit: Kayit[]): string[] => kayit.map((k) => `${k[0]}/${k[1]}`);
const gunluk = (): Array<Record<string, unknown>> => {
  const yol = join(process.env.CODEASE_MCP_HOME as string, 'gunluk.jsonl');

  return existsSync(yol) ? readFileSync(yol, 'utf8').trim().split('\n').map((s) => JSON.parse(s) as Record<string, unknown>) : [];
};

test('yazma kapalıyken beş işlemin hepsi reddedilir ve sunucuya gidilmez', async () => {
  const { yazici, kayit, dosya } = kur({ ortam: { ...ORTAM, yazmaKlasorleri: [] } });
  const d = dosya('v2');

  for (const islem of [
    () => yazici.surecOlustur('MCP Deneme', 'Yeni'),
    () => yazici.surumAc('p1', 'deneme'),
    () => yazici.gonder('v2', d),
    () => yazici.kaydet('v2'),
    () => yazici.vazgec('v2'),
  ]) await assert.rejects(islem(), /yazma kapalı.*yazmaKlasorleri/s);

  assert.equal(kayit.length, 0);
});

test('kum havuzu: dışarıdaki ve adı benzeyen klasör reddedilir, alt klasör kabul edilir', async () => {
  const { yazici, kayit, dosya, ilerlet } = kur();

  await assert.rejects(yazici.gonder('c1', dosya('c1')), /yazmaya açık değil/);
  await assert.rejects(yazici.gonder('b1', dosya('b1')), /yazmaya açık değil/);
  await assert.rejects(yazici.surumAc('p4', 'x'), /yazmaya açık değil/);
  await assert.rejects(yazici.surecOlustur('Canlı', 'Yeni'), /yazmaya açık değil/);
  assert.equal(kayit.length, 0);

  await yazici.gonder('a1', dosya('a1'));
  ilerlet();
  assert.ok(adlar(kayit).includes('ProcessVersions/saveGraph'));
});

test('Active ve Archived sürüme gönderim reddedilir', async () => {
  const { yazici, kayit, dosya, bul } = kur();

  await assert.rejects(yazici.gonder('v1', dosya('v1')), /Active.*yazılmaz/s);
  bul('v2').durum = 'Archived';
  await assert.rejects(yazici.gonder('v2', dosya('v2')), /Archived/);
  assert.equal(kayit.length, 0);
});

test('düzenlemeye kapalı sürüm ve başkasının düzenlediği (Editing) sürüm reddedilir', async () => {
  const { yazici, kayit, dosya, bul } = kur();

  bul('v2').durum = 'Editing';
  await assert.rejects(yazici.gonder('v2', dosya('v2')), /başka biri/);
  await assert.rejects(yazici.kaydet('v2'), /gönderim kaydı yok/);
  await assert.rejects(yazici.vazgec('v2'), /gönderim kaydı yok/);

  bul('v2').durum = 'TestMode';
  bul('v2').duzenlenebilir = false;
  await assert.rejects(yazici.gonder('v2', dosya('v2')), /düzenlemeye kapalı/);
  assert.equal(kayit.length, 0);
});

test('künyesiz dosya, başka ortamın ya da başka sürecin dosyası reddedilir', async () => {
  const { yazici, kayit, dosya } = kur();
  const kunyesiz = join(process.env.CODEASE_MCP_HOME as string, 'yabanci.xml');

  writeFileSync(kunyesiz, XML);
  await assert.rejects(yazici.gonder('v2', kunyesiz), /künye/);
  await assert.rejects(yazici.gonder('v2', join(process.env.CODEASE_MCP_HOME as string, 'yok.xml')), /bulunamadı/);
  await assert.rejects(yazici.gonder('v2', dosya('v2', XML, { ...ORTAM, ad: 'baska' })), /"baska" ortamından/);
  await assert.rejects(yazici.gonder('v2', dosya('a1')), /başka bir sürece/);
  assert.equal(kayit.length, 0);
});

test('kaynak sürüm çekildikten sonra platformda değişmişse reddedilir', async () => {
  const { yazici, kayit, dosya, bul } = kur();
  const d = dosya('v2');

  bul('v2').sonDegisiklik = 'baskasi-degistirdi';
  await assert.rejects(yazici.gonder('v2', d), /çekildikten sonra.*değişmiş/s);
  assert.equal(kayit.length, 0);
});

test('zamanlanmış görevli, olay dinleyicili, maskeli, bozuk ya da süreç olmayan XML reddedilir', async () => {
  const { yazici, kayit, dosya } = kur();
  const dene = async (xml: string, desen: RegExp): Promise<void> => {
    await assert.rejects(yazici.gonder('v2', dosya('v2', xml)), desen);
  };

  await dene(XML.replace('<Evaluation Enabled2="False"', '<Evaluation Enabled2="True"'), /zamanlanmış görev/i);
  await dene(XML.replace('<EventName />', '<EventName>MailGeldi</EventName>'), /olay dinleyicisi/i);
  await dene(XML.replace("var x = 1;", "var apiKey = '***';"), /maskeli/i);
  await dene(XML.replace('</Pools>', ''), /Geçerli XML değil/);
  await dene('<x/>', /ProcessDefinition/);
  assert.equal(kayit.length, 0);
});

test('başarılı gönderim: çağrı sırası sabittir, kaydetmez, dosyayı olduğu gibi gönderir', async () => {
  const { yazici, kayit, dosya, bul, temizlemeSayisi } = kur();
  const d = dosya('v2');
  const sonuc = await yazici.gonder('v2', d);

  assert.deepEqual(adlar(kayit), [
    'ProcessVersions/editGraph',
    'ProcessVersions/saveGraph',
    'ProcessVersions/editGraph',
    'Locks/release',
    'ProcessVersions/validateForPublish',
  ]);
  assert.deepEqual(kayit[0][2], { versionId: 'v2', format: false, readOnly: false });
  assert.deepEqual(kayit[1][2], { versionId: 'v2', graph: XML, keepLocked: true });
  assert.deepEqual(kayit[3][2], { id: 'L2' });
  assert.deepEqual(kayit[4][2], { processId: 'p1', versionId: 'v2' });
  assert.deepEqual(sonuc.farklar, []);
  assert.deepEqual(sonuc.denetim, []);
  assert.equal(bul('v2').durum, 'Editing');
  assert.ok(temizlemeSayisi() >= 1);
});

test('başkası kilitlemişse saveGraph çağrılmaz ve kilitleyen söylenir', async () => {
  const { yazici, kayit, dosya } = kur({ kilitli: true });

  await assert.rejects(yazici.gonder('v2', dosya('v2')), /Mehmet K\./);
  assert.deepEqual(adlar(kayit), ['ProcessVersions/editGraph']);
});

test('saveGraph hata verirse sürüm geri alınır (discardGraph) ve hata iletilir', async () => {
  const { yazici, kayit, dosya } = kur({ saveHata: new CodeaseError('ProcessVersions.saveGraph: Invalid process graph', 500) });

  await assert.rejects(yazici.gonder('v2', dosya('v2')), (e: Error) => /Invalid process graph/.test(e.message) && /geri alındı/.test(e.message));
  assert.deepEqual(adlar(kayit), ['ProcessVersions/editGraph', 'ProcessVersions/saveGraph', 'ProcessVersions/discardGraph']);
  await assert.rejects(yazici.kaydet('v2'), /gönderim kaydı yok|Editing/);
});

test('sunucu bir adımı ya da betiği düşürdüyse farklar bunu sayar', async () => {
  const adimsiz = XML.replace(/<Task Id="30000000-0000-0000-0000-000000000003"[\s\S]*?<\/Task>/, '');
  const { yazici, dosya } = kur({ donustur: () => adimsiz });
  const { farklar } = await yazici.gonder('v2', dosya('v2'));

  assert.ok(farklar.some((f) => /Odeme/.test(f) && /adım/.test(f)), farklar.join('|'));

  const betiksiz = farklariBul(XML, XML.replace("$Xml.Bind('Toplam', function () { });", ''));

  assert.ok(betiksiz.some((f) => /betik/.test(f)));
  assert.deepEqual(farklariBul(XML, XML.replace(/\n/g, '\r\n')), []);
  assert.ok(farklariBul(XML, '<bozuk').some((f) => /okunamadı/.test(f)));
});

test('denetim kaydı döner; tür ve alan adları iki biçimde de okunur', async () => {
  const { yazici, dosya } = kur({
    denetim: [
      { Description: 'FieldCreate', ObjectName: 'Masraflar.Not' },
      { type: 'Warning', description: 'RelationChange', objectName: 'Masraflar.Tur' },
      { Type: 2, Description: 'patladı', ObjectName: '' },
    ],
  });
  const { denetim, geriAlindi } = await yazici.gonder('v2', dosya('v2'));

  assert.equal(geriAlindi, true);
  assert.deepEqual(denetim, [
    { tur: 'Bilgi', aciklama: 'FieldCreate', nesne: 'Masraflar.Not' },
    { tur: 'Uyarı', aciklama: 'RelationChange', nesne: 'Masraflar.Tur' },
    { tur: 'Hata', aciklama: 'patladı', nesne: '' },
  ]);
});

test('aktif sürümü olmayan süreçte not düşülür; aktif sürümü olanda düşülmez', async () => {
  const { yazici, dosya, ilerlet } = kur();

  assert.ok((await yazici.gonder('a1', dosya('a1'))).notlar.some((n) => /aktif sürümü yok/.test(n)));
  ilerlet();
  assert.deepEqual((await yazici.gonder('v2', dosya('v2'))).notlar.filter((n) => /aktif sürümü yok/.test(n)), []);
});

test('5 saniye dolmadan ikinci yazma reddedilir', async () => {
  const { yazici, kayit, dosya, ilerlet } = kur();
  const d = dosya('v2');

  await yazici.gonder('v2', d);

  const once = kayit.length;

  ilerlet(2000);
  await assert.rejects(yazici.gonder('v2', d), /bekleyin/);
  assert.equal(kayit.length, once);
  ilerlet(4000);
  await yazici.gonder('v2', d);
});

test('aynı sürüme art arda gönderilebilir (kendi Editing sürümümüz)', async () => {
  const { yazici, dosya, ilerlet } = kur();
  const d = dosya('v2');

  await yazici.gonder('v2', d);
  ilerlet();
  writeFileSync(d, XML.replace('Taslak Kaydet', 'Taslak'));
  assert.deepEqual((await yazici.gonder('v2', d)).farklar, []);
});

test('gönderimde denetim kaydı boş değilse gönderim kendiliğinden geri alınır (canlı kalmaz)', async () => {
  const { yazici, kayit, dosya, bul, ilerlet } = kur({ denetim: [{ Type: 0, Description: 'TableCreate', ObjectName: 'Masraflar' }] });
  const sonuc = await yazici.gonder('v2', dosya('v2'));

  assert.equal(sonuc.geriAlindi, true);
  assert.equal(adlar(kayit).at(-1), 'ProcessVersions/discardGraph');
  assert.equal(bul('v2').durum, 'TestMode');
  ilerlet();
  await assert.rejects(yazici.kaydet('v2'), /gönderim kaydı yok/);
});

test('kaydet: denetim kaydı kaydetme anında boş değilse reddedilir, commitGraph çağrılmaz, kilit bırakılır', async () => {
  let dolu = false;
  const { yazici, kayit, dosya, ilerlet } = kur({ denetim: () => (dolu ? [{ Type: 0, Description: 'TableCreate', ObjectName: 'Masraflar' }] : []) });

  await yazici.gonder('v2', dosya('v2'));
  dolu = true;
  ilerlet();
  await assert.rejects(yazici.kaydet('v2'), (e: Error) => /TableCreate/.test(e.message) && /Masraflar/.test(e.message) && /kaydedilmedi/.test(e.message));
  assert.ok(!adlar(kayit).includes('ProcessVersions/commitGraph'));
  assert.equal(adlar(kayit).at(-1), 'Locks/release');
});

test('kaydet: gönderimden sonra dosya değiştiyse reddedilir', async () => {
  const { yazici, kayit, dosya, ilerlet } = kur();
  const d = dosya('v2');

  await yazici.gonder('v2', d);
  ilerlet();
  writeFileSync(d, XML.replace('Taslak Kaydet', 'Başka'));
  await assert.rejects(yazici.kaydet('v2'), /gönderimden sonra değişmiş/);
  assert.ok(!adlar(kayit).includes('ProcessVersions/commitGraph'));
});

test('kaydet: commitGraph false dönerse hata; true dönerse künye güncellenir, gönderim kaydı silinir', async () => {
  const basarisiz = kur({ commit: false });

  await basarisiz.yazici.gonder('v2', basarisiz.dosya('v2'));
  basarisiz.ilerlet();
  await assert.rejects(basarisiz.yazici.kaydet('v2'), /kaydetmedi/);

  const { yazici, kayit, dosya, ilerlet } = kur();
  const d = dosya('v2');

  await yazici.gonder('v2', d);
  ilerlet();

  const { surum: s } = await yazici.kaydet('v2');

  assert.equal(s.durum, 'TestMode');
  assert.deepEqual(adlar(kayit).slice(-3), ['ProcessVersions/editGraph', 'ProcessVersions/validateForPublish', 'ProcessVersions/commitGraph']);
  assert.deepEqual(kayit.at(-1)?.[2], { versionId: 'v2' });
  assert.equal(kunyeOku(d)?.sonDegisiklik, 'tarih-kayit-sonrasi');
  assert.equal(kunyeOku(d)?.durum, 'TestMode');
  ilerlet();
  await assert.rejects(yazici.kaydet('v2'), /gönderim kaydı yok|Editing/);
  ilerlet();
  await yazici.gonder('v2', d);
});

test('vazgec: kendi gönderimimizi geri alır', async () => {
  const { yazici, kayit, dosya, bul, ilerlet } = kur();

  await yazici.gonder('v2', dosya('v2'));
  ilerlet();
  await yazici.vazgec('v2');
  assert.equal(adlar(kayit).at(-1), 'ProcessVersions/discardGraph');
  assert.equal(bul('v2').durum, 'TestMode');
  ilerlet();
  await assert.rejects(yazici.kaydet('v2'), /gönderim kaydı yok|Editing/);
});

test('surumAc: yeni deneme sürümü açar; dosya kaynak sürümün içeriği ve yeni sürümün künyesiyle yazılır', async () => {
  const { yazici, kayit, ilerlet, surumler } = kur();
  const sonuc = await yazici.surumAc('p1', 'AI denemesi');

  assert.deepEqual(kayit[0], ['ProcessVersions', 'createVersion', { processId: 'p1', version: '', description: 'AI denemesi' }]);
  assert.equal(sonuc.surum.id, 'vYeni');
  assert.match(sonuc.kaynak, /1\.0\.0.*Active/);
  assert.equal(readFileSync(sonuc.dosya, 'utf8'), XML);
  assert.equal(kunyeOku(sonuc.dosya)?.surumId, 'vYeni');
  assert.equal(kunyeOku(sonuc.dosya)?.surecId, 'p1');

  ilerlet();
  assert.deepEqual((await yazici.gonder('vYeni', sonuc.dosya)).farklar, []);

  ilerlet();
  await assert.rejects(yazici.surumAc('p1', 'x', 'olmayan'), /Kaynak sürüm bulunamadı/);

  const once = kayit.length;

  surumler.p1 = surumler.p1.filter((s) => s.durum !== 'Active');
  await assert.rejects(yazici.surumAc('p1', 'x'), /aktif sürümü yok/);
  assert.equal(kayit.length, once);
});

test('surecOlustur: kum havuzunda süreç açar ve ilk sürümün dosyasını verir', async () => {
  const { yazici, kayit, ilerlet } = kur();
  const sonuc = await yazici.surecOlustur('mcp deneme / alt', 'Yeni Süreç');

  assert.deepEqual(kayit[0], ['Processes', 'create', { folderId: 'k2', name: 'Yeni Süreç' }]);
  assert.equal(sonuc.surec.id, 'pYeni');
  assert.equal(sonuc.surum.id, 'yv1');
  assert.equal(kunyeOku(sonuc.dosya)?.surumId, 'yv1');

  ilerlet();
  await assert.rejects(yazici.surecOlustur('MCP Deneme / Alt', 'yeni süreç'), /aynı adda/);
  await assert.rejects(yazici.surecOlustur('MCP Deneme', '  '), /ad/i);
  await assert.rejects(yazici.surecOlustur('MCP Deneme', 'a<b>'), /ad/i);
  await assert.rejects(yazici.surecOlustur('Olmayan', 'X'), /Klasör bulunamadı/);
  assert.equal(kayit.filter((k) => k[1] === 'create').length, 1);
});

test('her başarılı yazma günlüğe bir satır yazar; günlükte XML yoktur', async () => {
  const { yazici, dosya, ilerlet } = kur();

  await yazici.gonder('v2', dosya('v2'));
  ilerlet();
  await yazici.kaydet('v2');
  ilerlet();
  await yazici.surumAc('p1', 'x');

  const satirlar = gunluk();

  assert.deepEqual(satirlar.map((s) => s.islem), ['gonder', 'kaydet', 'surumAc']);
  assert.ok(satirlar.every((s) => s.ortam === 'metropol' && typeof s.zaman === 'string'));
  assert.ok(!JSON.stringify(satirlar).includes('ProcessDefinition'));
  assert.equal(typeof satirlar[0].sha256, 'string');
});

// --- Bağımsız inceleme bulguları ---

test('sunucunun sakladığı içerikte zamanlanmış görev çıkarsa gönderim geri alınır', async () => {
  const { yazici, kayit, dosya, bul } = kur({ donustur: (x) => x.replace('<Evaluation Enabled2="False"', '<Evaluation Enabled2="True"') });

  await assert.rejects(yazici.gonder('v2', dosya('v2')), /zamanlanmış görev.*geri alındı/is);
  assert.equal(adlar(kayit).at(-1), 'ProcessVersions/discardGraph');
  assert.equal(bul('v2').durum, 'TestMode');
});

test('kaydet: sunucudaki düzenleme kopyası gönderimden sonra değiştiyse reddedilir ve kilit bırakılır', async () => {
  const { yazici, kayit, dosya, saklanan, ilerlet } = kur();

  await yazici.gonder('v2', dosya('v2'));
  saklanan.v2 = XML.replace('Taslak Kaydet', 'Başkasının Değişikliği');
  ilerlet();
  await assert.rejects(yazici.kaydet('v2'), /gönderiminden sonra.*platformda değiş/s);
  assert.ok(!adlar(kayit).includes('ProcessVersions/commitGraph'));
  assert.equal(adlar(kayit).at(-1), 'Locks/release');
  ilerlet();
  await assert.rejects(yazici.kaydet('v2'), /gönderim kaydı yok/);
});

test('bayat gönderim kaydı: araya başkası girdiyse üzerine yazılmaz ve onun işi atılmaz', async () => {
  const a = kur();
  const d = a.dosya('v2');

  await a.yazici.gonder('v2', d);
  a.saklanan.v2 = XML.replace('Taslak Kaydet', 'Başkası');
  a.ilerlet();
  await assert.rejects(a.yazici.gonder('v2', d), /platformda değiş/);
  assert.ok(adlar(a.kayit).filter((k) => k === 'ProcessVersions/saveGraph').length === 1);

  const b = kur();

  await b.yazici.gonder('v2', b.dosya('v2'));
  b.saklanan.v2 = XML.replace('Taslak Kaydet', 'Başkası');
  b.ilerlet();
  await assert.rejects(b.yazici.vazgec('v2'), /platformda değiş/);
  assert.ok(!adlar(b.kayit).includes('ProcessVersions/discardGraph'));

  // Sürüm bizim haberimiz olmadan kaydedilmiş/atılmış (TestMode görüldü): kayıt silinir, sonraki Editing başkasınındır.
  const c = kur();
  const dc = c.dosya('v2');

  await c.yazici.gonder('v2', dc);
  c.bul('v2').durum = 'TestMode';
  c.ilerlet();
  await assert.rejects(c.yazici.kaydet('v2'), /gönderim kaydı yok/);
  c.bul('v2').durum = 'Editing';

  const once = c.kayit.length;

  await assert.rejects(c.yazici.gonder('v2', dc), /başka biri/);
  assert.equal(c.kayit.length, once);
});

test('saveGraph de geri alma da başarısızsa kilit bırakılmaya çalışılır ve sonradan vazgeçilebilir', async () => {
  const sec: Secenek = { saveHata: new CodeaseError('kaydedilemedi', 500), discardHata: new CodeaseError('ağ', 504) };
  const { yazici, kayit, dosya, ilerlet } = kur(sec);

  await assert.rejects(yazici.gonder('v2', dosya('v2')), /geri alma da başarısız/);
  assert.equal(adlar(kayit).at(-1), 'Locks/release');
  delete sec.discardHata;
  ilerlet();
  await yazici.vazgec('v2');
  assert.equal(adlar(kayit).at(-1), 'ProcessVersions/discardGraph');
});

test('geri okuma başarısızsa karşılaştırma yapılmadığı söylenir ve kaydetme reddedilir', async () => {
  const { yazici, kayit, dosya, ilerlet } = kur({ editHata: 2 });
  const sonuc = await yazici.gonder('v2', dosya('v2'));

  assert.equal(sonuc.karsilastirildi, false);
  assert.ok(adlar(kayit).includes('Locks/release'));
  ilerlet();
  await assert.rejects(yazici.kaydet('v2'), /karşılaştırılamadı/);
  assert.ok(!adlar(kayit).includes('ProcessVersions/commitGraph'));
});

test('farklariBul: sunucunun düşürdüğü eleman türlerini sayar', () => {
  const farklar = farklariBul(XML, XML.replace(/<Role Id="20000000-0000-0000-0000-000000000002"[\s\S]*?<\/Role>/, ''));

  assert.ok(farklar.some((f) => /<Role>/.test(f) && /eksik/.test(f)), farklar.join('|'));
});

test('kum havuzu adı birebir karşılaştırılır (noktalama farkı eşleşmez)', async () => {
  const { yazici, kayit, dosya } = kur({ ortam: { ...ORTAM, yazmaKlasorleri: ['MCP-Deneme', 'mcp deneme / ALT'] } });

  await assert.rejects(yazici.gonder('v2', dosya('v2')), /yazmaya açık değil/);
  assert.equal(kayit.length, 0);
  await yazici.gonder('a1', dosya('a1'));
});

// --- Aktif yapma ---

test('aktifYap: denetimden sonra changeState "Active" çağrılır; önceki aktif sürümün yeni durumu döner; günlüğe yazılır', async () => {
  const { yazici, kayit, bul } = kur();
  const { surum: s, oncekiAktif } = await yazici.aktifYap('v2');

  assert.deepEqual(adlar(kayit), ['ProcessVersions/validateForPublish', 'ProcessVersions/changeState']);
  assert.deepEqual(kayit[1][2], { processId: 'p1', versionId: 'v2', state: 'Active' });
  assert.equal(s.durum, 'Active');
  assert.equal(oncekiAktif?.id, 'v1');
  assert.equal(oncekiAktif?.durum, 'Archived');
  assert.equal(bul('v1').durum, 'Archived');
  assert.deepEqual(gunluk().map((g) => g.islem), ['aktif-yap']);
});

test('aktifYap: önceki aktif sürüm yoksa null döner', async () => {
  const { yazici } = kur();

  assert.equal((await yazici.aktifYap('a1')).oncekiAktif, null);
});

test('aktifYap: yazma kapalıysa, klasör dışındaysa ya da sürüm TestMode değilse sunucuya gidilmez', async () => {
  const kapali = kur({ ortam: { ...ORTAM, yazmaKlasorleri: [] } });

  await assert.rejects(kapali.yazici.aktifYap('v2'), /yazma kapalı/);
  assert.equal(kapali.kayit.length, 0);

  const { yazici, kayit, bul } = kur();

  await assert.rejects(yazici.aktifYap('c1'), /yazmaya açık değil/);
  await assert.rejects(yazici.aktifYap('v1'), /zaten aktif/);

  bul('a1').durum = 'Archived';
  await assert.rejects(yazici.aktifYap('a1'), /TestMode/);

  bul('a1').durum = 'Editing';
  await assert.rejects(yazici.aktifYap('a1'), /TestMode/);
  assert.equal(kayit.length, 0);
});

test('aktifYap: kaydedilmemiş gönderim varsa (sürüm Editing) reddedilir', async () => {
  const { yazici, kayit, dosya, ilerlet } = kur();

  await yazici.gonder('v2', dosya('v2'));
  ilerlet();
  kayit.length = 0;

  await assert.rejects(yazici.aktifYap('v2'), /Editing.*TestMode/);
  assert.equal(kayit.length, 0);
});

test('aktifYap: zamanlanmış görevli ya da olay dinleyicili süreç reddedilir', async () => {
  for (const [xml, desen] of [
    [XML.replace('<Evaluation Enabled2="False"', '<Evaluation Enabled2="True"'), /zamanlanmış görev/i],
    [XML.replace('<EventName />', '<EventName>MailGeldi</EventName>'), /olay dinleyicisi/i],
  ] as const) {
    const { yazici, kayit } = kur({ sunucuXml: xml });

    await assert.rejects(yazici.aktifYap('v2'), desen);
    assert.equal(kayit.length, 0);
  }
});

test('aktifYap: denetim kaydı boş değilse changeState çağrılmaz', async () => {
  const { yazici, kayit, bul } = kur({ denetim: [{ Type: 'Warning', Description: 'TableCreate', ObjectName: 'Masraflar' }] });

  await assert.rejects(yazici.aktifYap('v2'), (e: Error) => /aktif yapılmadı/.test(e.message) && /Masraflar/.test(e.message));
  assert.deepEqual(adlar(kayit), ['ProcessVersions/validateForPublish']);
  assert.equal(bul('v2').durum, 'TestMode');
});

test('aktifYap: 5 saniye dolmadan ikinci yazma reddedilir', async () => {
  const { yazici, ilerlet } = kur();

  await yazici.aktifYap('a1');
  await assert.rejects(yazici.aktifYap('v2'), /5 saniye/);
  ilerlet();
  await yazici.aktifYap('v2');
});

// --- Arşivleme ---

test('arsivle: aktif sürüm denetimden sonra arşive alınır; aktif sürüm kalmadığı söylenir; günlüğe yazılır', async () => {
  const { yazici, kayit, bul } = kur();
  const { surum: s, aktifKalmadi } = await yazici.arsivle('v1');

  assert.deepEqual(adlar(kayit), ['ProcessVersions/validateForPublish', 'ProcessVersions/changeState']);
  assert.deepEqual(kayit[1][2], { processId: 'p1', versionId: 'v1', state: 'Archived' });
  assert.equal(s.durum, 'Archived');
  assert.equal(bul('v1').durum, 'Archived');
  assert.equal(aktifKalmadi, true);
  assert.deepEqual(gunluk().map((g) => g.islem), ['arsivle']);
});

test('arsivle: deneme sürümü arşivlenince aktif sürüm durur', async () => {
  const { yazici, bul } = kur();

  assert.equal((await yazici.arsivle('v2')).aktifKalmadi, false);
  assert.equal(bul('v1').durum, 'Active');
});

test('arsivle: yazma kapalıysa, klasör dışındaysa, sürüm Editing ya da zaten arşivdeyse sunucuya gidilmez', async () => {
  const kapali = kur({ ortam: { ...ORTAM, yazmaKlasorleri: [] } });

  await assert.rejects(kapali.yazici.arsivle('v1'), /yazma kapalı/);
  assert.equal(kapali.kayit.length, 0);

  const { yazici, kayit, bul } = kur();

  await assert.rejects(yazici.arsivle('c1'), /yazmaya açık değil/);

  bul('a1').durum = 'Editing';
  await assert.rejects(yazici.arsivle('a1'), /Editing/);

  bul('a1').durum = 'Archived';
  await assert.rejects(yazici.arsivle('a1'), /zaten arşivde/);
  assert.equal(kayit.length, 0);
});

test('arsivle: denetim kaydı boş değilse changeState çağrılmaz', async () => {
  const { yazici, kayit, bul } = kur({ denetim: [{ Type: 'Error', Description: 'Bozuk', ObjectName: 'X' }] });

  await assert.rejects(yazici.arsivle('v1'), /arşive alınmadı/);
  assert.deepEqual(adlar(kayit), ['ProcessVersions/validateForPublish']);
  assert.equal(bul('v1').durum, 'Active');
});

// --- Deneme durumuna alma ve iş başlatma ---

test('denemeyeAl: arşivdeki ve aktif sürüm denetimden sonra TestMode olur; günlüğe yazılır', async () => {
  const { yazici, kayit, bul, ilerlet } = kur();

  bul('a1').durum = 'Archived';
  assert.equal((await yazici.denemeyeAl('a1')).surum.durum, 'TestMode');
  assert.deepEqual(adlar(kayit), ['ProcessVersions/validateForPublish', 'ProcessVersions/changeState']);
  assert.deepEqual(kayit[1][2], { processId: 'p2', versionId: 'a1', state: 'TestMode' });

  ilerlet();
  assert.equal((await yazici.denemeyeAl('v1')).surum.durum, 'TestMode');
  assert.deepEqual(gunluk().map((g) => g.islem), ['deneme-yap', 'deneme-yap']);
});

test('denemeyeAl: zaten TestMode, Editing, klasör dışı ya da denetim kaydı doluysa changeState çağrılmaz', async () => {
  const { yazici, kayit, bul } = kur();

  await assert.rejects(yazici.denemeyeAl('v2'), /zaten deneme/);
  bul('a1').durum = 'Editing';
  await assert.rejects(yazici.denemeyeAl('a1'), /Editing/);
  await assert.rejects(yazici.denemeyeAl('c1'), /yazmaya açık değil/);
  assert.equal(kayit.length, 0);

  const dolu = kur({ denetim: [{ Type: 'Error', Description: 'Bozuk', ObjectName: 'X' }] });

  await assert.rejects(dolu.yazici.denemeyeAl('v1'), /deneme durumuna alınmadı/);
  assert.deepEqual(adlar(dolu.kayit), ['ProcessVersions/validateForPublish']);
});

test('isBaslat: başlatma listesinden adımı bulur, initiateByProcess ile başlatır ve iş Id döner', async () => {
  const { yazici, kayit } = kur();
  const sonuc = await yazici.isBaslat('p1');

  assert.deepEqual(adlar(kayit), ['Domain/getProcessStartInfo', 'Domain/initiateByProcess']);
  assert.deepEqual(kayit[0][2], { folderId: 'k1' });
  assert.deepEqual(kayit[1][2], { process: 'p1', task: 't0-p1', version: 'sv-p1' });
  assert.equal(sonuc.isId, 'is-1');
  assert.equal(sonuc.adim, 'Talep');
  assert.equal(sonuc.deneme, true);
  assert.deepEqual(gunluk().map((g) => g.islem), ['is-baslat']);
});

test('isBaslat: birden çok başlatıcı adımda ad ister; adla seçer; olmayan adı reddeder', async () => {
  const { yazici, kayit, ilerlet } = kur({ baslaticilar: ['Talep', 'Toplu Talep'] });

  await assert.rejects(yazici.isBaslat('p1'), /adim verin.*Talep, Toplu Talep/);
  await assert.rejects(yazici.isBaslat('p1', 'Yok'), /bulunamadı/);
  assert.ok(!adlar(kayit).includes('Domain/initiateByProcess'));

  ilerlet();
  assert.equal((await yazici.isBaslat('p1', 'toplu talep')).adim, 'Toplu Talep');
});

test('isBaslat: yazma kapalıysa ya da klasör dışındaysa sunucuya gidilmez; başlatılabilir adım yoksa ya da Id gelmezse hata', async () => {
  const kapali = kur({ ortam: { ...ORTAM, yazmaKlasorleri: [] } });

  await assert.rejects(kapali.yazici.isBaslat('p1'), /yazma kapalı/);
  assert.equal(kapali.kayit.length, 0);

  const disarida = kur();

  await assert.rejects(disarida.yazici.isBaslat('p4'), /yazmaya açık değil/);
  assert.equal(disarida.kayit.length, 0);

  await assert.rejects(kur({ baslaticilar: [] }).yazici.isBaslat('p1'), /başlatılabilecek adım yok/);
  await assert.rejects(kur({ isId: null }).yazici.isBaslat('p1'), /iş Id'si döndürmedi/);
});

// --- İş aksiyonu ---

test('isAksiyon: alanları yazar, aksiyonu commit eder; başka alan ve yapı korunur; günlüğe değer yazılmaz', async () => {
  const { yazici, kayit } = kur();
  const sonuc = await yazici.isAksiyon('is-1', 'save', { Baslik: 'EEE', 'Detay/Tutar': '7' });

  assert.deepEqual(adlar(kayit), ['WorkItems/getRenderInfo', 'WorkItems/commit']);

  const info = (kayit[1][2] as { commitInfo: Record<string, unknown> }).commitInfo;

  assert.equal(info.workItemId, 'is-1');
  assert.equal(info.selectedActionId, 'a-save');
  assert.equal(info.lockId, 'K1');
  assert.equal(info.data, '<form Id="d"><Masraf><Baslik>EEE</Baslik><Detay><Tutar>7</Tutar></Detay></Masraf></form>');
  assert.equal(sonuc.aksiyon, 'Save');
  assert.equal(sonuc.sonrakiIsSayisi, 0);

  const g = gunluk();

  assert.deepEqual(g.map((x) => x.islem), ['is-aksiyon']);
  assert.ok(!JSON.stringify(g).includes('EEE'));
});

test('isAksiyon: klasör dışı, salt okunur, olmayan aksiyon, yorumsuz yorum isteyen aksiyon, olmayan alan reddedilir; kilit bırakılır', async () => {
  for (const [sec, cagri, desen] of [
    [{ isSurumu: 'c1' }, ['Save', {}], /yazmaya açık değil/],
    [{ salt: true }, ['Save', {}], /salt okunur/],
    [{}, ['Onayla', {}], /aksiyonu yok.*Save, Reject/],
    [{}, ['Reject', {}], /yorum ister/],
    [{}, ['Save', { Yok: 'x' }], /"Yok" alanı/],
    [{}, ['Save', { '': 'x' }], /alanı işin verisinde yok/],
  ] as const) {
    const { yazici, kayit } = kur(sec);

    await assert.rejects(yazici.isAksiyon('is-1', cagri[0], cagri[1] as Record<string, string>), desen);
    assert.ok(!adlar(kayit).includes('WorkItems/commit'));
    assert.ok(adlar(kayit).includes('Locks/release'));
  }
});

test('isAksiyon: yazma kapalıysa sunucuya gidilmez', async () => {
  const { yazici, kayit } = kur({ ortam: { ...ORTAM, yazmaKlasorleri: [] } });

  await assert.rejects(yazici.isAksiyon('is-1', 'Save'), /yazma kapalı/);
  assert.equal(kayit.length, 0);
});
