import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { tokenYaz } from '../src/ayar.ts';
import { sunucuKur, type PlatformKapisi, type YaziciKapisi } from '../src/araclar.ts';
import type { Klasor, Surec, Surum } from '../src/codease/platform.ts';
import { AppError } from '../src/hatalar.ts';
import { ORNEK_ORTAMLAR, geciciKok } from './destek.ts';

const ORNEK_XML = readFileSync(fileURLToPath(new URL('./ornek/kucuk-surec.xml', import.meta.url)), 'utf8');
const TOKEN = 'GIZLI-TOKEN-123';

const KLASORLER: Klasor[] = [
  { id: 'k1', ad: 'İK', yol: 'İK' },
  { id: 'k2', ad: 'İzin', yol: 'İK / İzin' },
];
const SURECLER: Surec[] = [
  { id: 'p1', ad: 'Masraf', klasorId: 'k1', klasorYolu: 'İK' },
  { id: 'p2', ad: 'İzin Talebi', klasorId: 'k2', klasorYolu: 'İK / İzin' },
  { id: 'p3', ad: 'İzin Raporu', klasorId: 'k2', klasorYolu: 'İK / İzin' },
];
const surum = (id: string, no: string, durum: Surum['durum']): Surum => ({ id, surecId: 'p1', no, durum, aciklama: 'ilk', duzenlenebilir: true, sonDegisiklik: '2026-11-20', sonDegistiren: 'Ayşe' });
const SURUMLER = [surum('v2', '2.0.0', 'Active'), surum('v1', '1.0.0', 'Archived')];

function sahtePlatform(ek: Partial<PlatformKapisi> = {}): PlatformKapisi {
  return {
    klasorler: async () => KLASORLER,
    surecler: async (klasorId?: string) => SURECLER.filter((s) => !klasorId || s.klasorId === klasorId),
    surumler: async (surecId: string) => {
      const surec = SURECLER.find((s) => s.id === surecId);

      if (!surec) throw new AppError(`Süreç bulunamadı: ${surecId}`, 404);

      return { surec, surumler: SURUMLER };
    },
    surumBul: async (surumId: string) => {
      const bulunan = SURUMLER.find((s) => s.id === surumId);

      if (!bulunan) throw new AppError(`Sürüm bulunamadı: ${surumId}`, 404);

      return { surec: SURECLER[0], surum: bulunan };
    },
    xmlOku: async () => ORNEK_XML,
    ...ek,
  };
}

async function baglan(platform: PlatformKapisi = sahtePlatform(), ortamlar: unknown = ORNEK_ORTAMLAR, yazici?: YaziciKapisi) {
  const kok = geciciKok(ortamlar);
  const acilan: string[] = [];
  const sunucu = sunucuKur({
    platformAc: (ortam) => {
      acilan.push(ortam);
      return platform;
    },
    ...(yazici ? { yaziciAc: () => yazici } : {}),
  });
  const [istemciUcu, sunucuUcu] = InMemoryTransport.createLinkedPair();
  const istemci = new Client({ name: 'test', version: '0' });

  await Promise.all([sunucu.connect(sunucuUcu), istemci.connect(istemciUcu)]);

  const cagir = async (name: string, args: Record<string, unknown> = {}): Promise<{ metin: string; hata: boolean }> => {
    const yanit = (await istemci.callTool({ name, arguments: args })) as { content: Array<{ type: string; text?: string }>; isError?: boolean };

    return { metin: yanit.content.map((c) => c.text ?? '').join('\n'), hata: yanit.isError === true };
  };

  return { istemci, cagir, kok, acilan };
}

const OKUMA = ['ortam_listele', 'surec_cek', 'surec_iskelet', 'surec_listele', 'surum_listele'];
const YAZMA = ['surec_gonder', 'surec_kaydet', 'surec_olustur', 'surec_vazgec', 'surum_ac', 'surum_aktif_yap', 'surum_arsivle', 'surum_deneme_yap', 'is_baslat', 'is_aksiyon'];

test('on beş araç listelenir, başka araç yoktur; okuma araçları salt okunur, yazma araçları değil', async () => {
  const { istemci } = await baglan();
  const { tools } = await istemci.listTools();
  const bul = (ad: string) => tools.find((t) => t.name === ad);

  assert.deepEqual(tools.map((t) => t.name).sort(), [...OKUMA, ...YAZMA].sort());
  assert.ok(OKUMA.every((ad) => bul(ad)?.annotations?.readOnlyHint === true && bul(ad)?.annotations?.destructiveHint === false));
  assert.ok(YAZMA.every((ad) => bul(ad)?.annotations?.readOnlyHint === false));
  assert.equal(bul('surec_kaydet')?.annotations?.destructiveHint, true);
  assert.equal(bul('surec_vazgec')?.annotations?.destructiveHint, true);
  assert.equal(bul('surum_aktif_yap')?.annotations?.destructiveHint, true);
  assert.equal(bul('surum_arsivle')?.annotations?.destructiveHint, true);
  assert.equal(bul('surum_deneme_yap')?.annotations?.destructiveHint, true);
  assert.equal(bul('is_baslat')?.annotations?.destructiveHint, true);
  assert.equal(bul('is_aksiyon')?.annotations?.destructiveHint, true);
  assert.ok(!tools.some((t) => /sil/i.test(t.name)));
});

test('ortam_listele giriş durumunu yazar, token yazmaz', async () => {
  const { cagir } = await baglan();

  assert.match((await cagir('ortam_listele')).metin, /metropol.*https:\/\/ornek\.codease\.io\/.*giriş yapılmamış/s);

  tokenYaz('metropol', TOKEN);

  const { metin } = await cagir('ortam_listele');

  assert.match(metin, /giriş yapılmış/);
  assert.ok(!metin.includes(TOKEN));
});

test('ortam tanımlı değilse nasıl tanımlanacağını söyler', async () => {
  const { cagir, kok } = await baglan();

  rmSync(join(kok, 'ortamlar.json'));
  assert.match((await cagir('ortam_listele')).metin, /ortamlar\.json/);
});

test('surec_listele klasör ve arama ile süzer', async () => {
  const { cagir } = await baglan();

  assert.match((await cagir('surec_listele', { ortam: 'metropol' })).metin, /Masraf[\s\S]*İzin Talebi[\s\S]*İzin Raporu/);

  const izin = (await cagir('surec_listele', { ortam: 'metropol', klasor: 'izin' })).metin;

  assert.ok(!izin.includes('Masraf') && izin.includes('p2') && izin.includes('p3'));

  const rapor = (await cagir('surec_listele', { ortam: 'metropol', ara: 'RAPOR' })).metin;

  assert.ok(rapor.includes('p3') && !rapor.includes('p2'));
  assert.match((await cagir('surec_listele', { ortam: 'metropol', klasor: 'olmayan' })).metin, /klasör bulunamadı/i);
  assert.match((await cagir('surec_listele', { ortam: 'metropol', ara: 'zzz' })).metin, /süreç bulunamadı/i);
});

test('surec_listele sonucu 200 satırla sınırlar ve daraltmayı söyler', async () => {
  const cok = Array.from({ length: 450 }, (_, n) => ({ id: `id${n}`, ad: `Süreç ${n}`, klasorId: 'k1', klasorYolu: 'İK' }));
  const { cagir } = await baglan(sahtePlatform({ surecler: async () => cok }));
  const { metin } = await cagir('surec_listele', { ortam: 'metropol' });

  assert.ok(metin.includes('id199') && !metin.includes('id200'));
  assert.match(metin, /450/);
  assert.match(metin, /klasor|ara/);
});

test('surum_listele süreç Id ya da adıyla çalışır', async () => {
  const { cagir } = await baglan();

  for (const surec of ['p1', 'masraf']) {
    const { metin, hata } = await cagir('surum_listele', { ortam: 'metropol', surec });

    assert.equal(hata, false);
    assert.match(metin, /2\.0\.0.*Active.*v2/s);
    assert.match(metin, /1\.0\.0.*Archived.*v1/s);
    assert.match(metin, /Ayşe/);
  }
});

test('surum_listele: ad birden fazla sürece uyarsa adayları sayar, hiçbirine uymazsa söyler', async () => {
  const { cagir } = await baglan();
  const cok = await cagir('surum_listele', { ortam: 'metropol', surec: 'izin' });

  assert.equal(cok.hata, true);
  assert.ok(cok.metin.includes('p2') && cok.metin.includes('p3'));

  const yok = await cagir('surum_listele', { ortam: 'metropol', surec: 'zzz' });

  assert.equal(yok.hata, true);
  assert.match(yok.metin, /bulunamadı/);
});

test('surec_cek dosyayı yazar; yanıt dosya yolunu ve iskeleti içerir, XML içermez', async () => {
  const { cagir, kok } = await baglan();
  const { metin, hata } = await cagir('surec_cek', { ortam: 'metropol', surum: 'v1' });
  const dosya = join(kok, 'calisma', 'metropol', 'masraf-p1', 'v1.0.0-v1.xml');

  assert.equal(hata, false);
  assert.ok(metin.includes(dosya));
  assert.equal(readFileSync(dosya, 'utf8'), ORNEK_XML);
  assert.ok(!metin.includes('<ProcessDefinition'));
  assert.ok(!metin.includes('$Xml'));
  assert.match(metin, /Havuz "Masraf"/);
  assert.match(metin, /Archived/);
});

test('surec_cek Active sürümü de çeker ve yalnızca okunduğunu yazar', async () => {
  const { cagir } = await baglan();
  const { metin, hata } = await cagir('surec_cek', { ortam: 'metropol', surum: 'v2' });

  assert.equal(hata, false);
  assert.match(metin, /Active/);
  assert.match(metin, /yalnızca okundu/);
});

test('surec_cek yerelde düzenlenmiş dosyayı ezmez ve bunu söyler', async () => {
  const { cagir, kok } = await baglan();
  const dosya = join(kok, 'calisma', 'metropol', 'masraf-p1', 'v1.0.0-v1.xml');

  await cagir('surec_cek', { ortam: 'metropol', surum: 'v1' });
  writeFileSync(dosya, ORNEK_XML + '<!-- elle -->');

  const { metin } = await cagir('surec_cek', { ortam: 'metropol', surum: 'v1' });

  assert.match(metin, /düzenlenmiş/);
  assert.ok(readFileSync(dosya, 'utf8').endsWith('<!-- elle -->'));
});

test('hata Türkçe metinle ve isError ile döner, yığın izi içermez', async () => {
  const { cagir } = await baglan(sahtePlatform({ surecler: async () => { throw new AppError('"metropol" oturumu geçersiz. Terminalde şunu çalıştırın: npm run giris -- metropol', 401); } }));
  const bilinen = await cagir('surec_listele', { ortam: 'metropol' });

  assert.equal(bilinen.hata, true);
  assert.match(bilinen.metin, /npm run giris -- metropol/);
  assert.ok(!/\n\s+at /.test(bilinen.metin));

  const { cagir: cagir2 } = await baglan(sahtePlatform({ surecler: async () => { throw new TypeError('x is not a function'); } }));
  const beklenmeyen = await cagir2('surec_listele', { ortam: 'metropol' });

  assert.equal(beklenmeyen.hata, true);
  assert.match(beklenmeyen.metin, /Beklenmeyen hata/);
  assert.ok(!/\n\s+at /.test(beklenmeyen.metin));
});

test('bilinmeyen ortam platform açılmadan reddedilir', async () => {
  const { cagir, acilan } = await baglan();
  const { metin, hata } = await cagir('surec_listele', { ortam: 'yok' });

  assert.equal(hata, true);
  assert.match(metin, /metropol/);
  assert.deepEqual(acilan, []);
});

test('hiçbir araç yanıtında token geçmez', async () => {
  const { cagir } = await baglan();

  tokenYaz('metropol', TOKEN);

  const yanitlar = [
    await cagir('ortam_listele'),
    await cagir('surec_listele', { ortam: 'metropol' }),
    await cagir('surum_listele', { ortam: 'metropol', surec: 'p1' }),
    await cagir('surec_cek', { ortam: 'metropol', surum: 'v1' }),
  ];

  assert.ok(yanitlar.every((y) => !y.metin.includes(TOKEN)));
});

test('surec_iskelet künyeli dosyada kaynağı, künyesiz dosyada bunu belirtir; havuz seçilebilir', async () => {
  const { cagir, kok } = await baglan();

  await cagir('surec_cek', { ortam: 'metropol', surum: 'v1' });

  const kunyeli = await cagir('surec_iskelet', { dosya: join(kok, 'calisma', 'metropol', 'masraf-p1', 'v1.0.0-v1.xml') });

  assert.match(kunyeli.metin, /metropol.*Masraf.*1\.0\.0/s);
  assert.match(kunyeli.metin, /Havuz "Masraf"/);

  const yabanci = join(kok, 'yabanci.xml');

  writeFileSync(yabanci, ORNEK_XML);

  const kunyesiz = await cagir('surec_iskelet', { dosya: yabanci, havuz: 'Masraf' });

  assert.equal(kunyesiz.hata, false);
  assert.match(kunyesiz.metin, /künye yok/i);
  assert.match(kunyesiz.metin, /Adım Onay/);
});

test('surec_iskelet: dosya yoksa ya da XML bozuksa anlaşılır hata', async () => {
  const { cagir, kok } = await baglan();
  const yok = await cagir('surec_iskelet', { dosya: join(kok, 'yok.xml') });

  assert.equal(yok.hata, true);
  assert.match(yok.metin, /bulunamadı/);

  const bozuk = join(kok, 'bozuk.xml');

  writeFileSync(bozuk, '<ProcessDefinition>\n<a>\n</ProcessDefinition>');

  const sonuc = await cagir('surec_iskelet', { dosya: bozuk });

  assert.equal(sonuc.hata, true);
  assert.match(sonuc.metin, /satır \d+/);
});

// --- inceleme bulguları ---

test('aynı ortam için platform bir kez açılır; token değişince yeniden açılır', async () => {
  const { cagir, acilan } = await baglan();

  tokenYaz('metropol', 'T1');
  await cagir('surec_listele', { ortam: 'metropol' });
  await cagir('surum_listele', { ortam: 'metropol', surec: 'p1' });
  await cagir('surec_listele', { ortam: 'Metropol' });
  assert.deepEqual(acilan, ['metropol']);

  tokenYaz('metropol', 'T2');
  await cagir('surec_listele', { ortam: 'metropol' });
  assert.deepEqual(acilan, ['metropol', 'metropol']);
});

test('uzun klasör yolunda son klasör adıyla süzülebilir', async () => {
  const uzun = 'Bilgi Teknolojileri ve Dijital Dönüşüm Direktörlüğü / Kurumsal Uygulamalar Müdürlüğü / Hedef Klasör';
  const { cagir } = await baglan(
    sahtePlatform({
      klasorler: async () => [{ id: 'kx', ad: 'Hedef Klasör', yol: uzun }],
      surecler: async (klasorId?: string) => (klasorId === 'kx' ? [{ id: 'px', ad: 'Uzak Süreç', klasorId: 'kx', klasorYolu: uzun }] : []),
    }),
  );

  assert.match((await cagir('surec_listele', { ortam: 'metropol', klasor: 'hedef klasör' })).metin, /px/);
});

test('harf ya da rakam içermeyen arama her şeyi eşlemez, reddedilir', async () => {
  const surecli = [...SURECLER, { id: 'p9', ad: 'Onay Süreci', klasorId: 'k1', klasorYolu: 'İK' }];
  const { cagir } = await baglan(sahtePlatform({ surecler: async () => surecli }));

  for (const girdi of [{ ara: '?' }, { klasor: '///' }]) {
    const { metin, hata } = await cagir('surec_listele', { ortam: 'metropol', ...girdi });

    assert.equal(hata, true);
    assert.match(metin, /harf ya da rakam/);
    assert.ok(!metin.includes('p9'));
  }

  const surum = await cagir('surum_listele', { ortam: 'metropol', surec: '***' });

  assert.equal(surum.hata, true);
  assert.match(surum.metin, /harf ya da rakam/);
});

// --- Aşama 2: yazma araçları ---

function sahteYazici(ek: Partial<YaziciKapisi> = {}): { yazici: YaziciKapisi; cagri: unknown[][] } {
  const cagri: unknown[][] = [];
  const yeni = surum('v9', '3.0.0', 'TestMode');
  const yazici: YaziciKapisi = {
    surecOlustur: async (...a) => (cagri.push(['surecOlustur', ...a]), { surec: SURECLER[0], surum: yeni, dosya: '/tmp/x/v1.xml' }),
    surumAc: async (...a) => (cagri.push(['surumAc', ...a]), { surec: SURECLER[0], surum: yeni, dosya: '/tmp/x/v3.xml', kaynak: 'v2.0.0 (Active)' }),
    gonder: async (...a) => (cagri.push(['gonder', ...a]), { farklar: [], denetim: [], notlar: [], karsilastirildi: true, geriAlindi: false }),
    kaydet: async (...a) => (cagri.push(['kaydet', ...a]), { surum: yeni }),
    vazgec: async (...a) => void cagri.push(['vazgec', ...a]),
    aktifYap: async (...a) => (cagri.push(['aktifYap', ...a]), { surum: { ...yeni, durum: 'Active' }, oncekiAktif: surum('v2', '2.0.0', 'Archived') }),
    arsivle: async (...a) => (cagri.push(['arsivle', ...a]), { surum: { ...yeni, durum: 'Archived' }, aktifKalmadi: true }),
    denemeyeAl: async (...a) => (cagri.push(['denemeyeAl', ...a]), { surum: yeni }),
    isBaslat: async (...a) => (cagri.push(['isBaslat', ...a]), { surec: SURECLER[0], adim: 'Talep', surumId: 'v9', deneme: true, isId: 'is-1' }),
    isAksiyon: async (...a) => (cagri.push(['isAksiyon', ...a]), { surec: SURECLER[0], is: 'Talep', aksiyon: 'Save', sonrakiIsSayisi: 0 }),
    ...ek,
  };

  return { yazici, cagri };
}

test('surum_ac süreci adıyla bulur; yanıt yeni sürümü, dosyayı ve sonraki adımı söyler', async () => {
  const { yazici, cagri } = sahteYazici();
  const { cagir } = await baglan(sahtePlatform(), ORNEK_ORTAMLAR, yazici);
  const { metin, hata } = await cagir('surum_ac', { ortam: 'metropol', surec: 'masraf', aciklama: 'AI denemesi' });

  assert.equal(hata, false);
  assert.deepEqual(cagri, [['surumAc', 'p1', 'AI denemesi', undefined]]);
  assert.match(metin, /v3\.0\.0/);
  assert.match(metin, /v9/);
  assert.match(metin, /\/tmp\/x\/v3\.xml/);
  assert.match(metin, /v2\.0\.0 \(Active\)/);
  assert.match(metin, /surec_gonder/);
});

test('surec_olustur klasör ve adı yazıcıya iletir', async () => {
  const { yazici, cagri } = sahteYazici();
  const { cagir } = await baglan(sahtePlatform(), ORNEK_ORTAMLAR, yazici);
  const { metin } = await cagir('surec_olustur', { ortam: 'metropol', klasor: 'MCP Deneme', ad: 'Yeni' });

  assert.deepEqual(cagri, [['surecOlustur', 'MCP Deneme', 'Yeni']]);
  assert.match(metin, /\/tmp\/x\/v1\.xml/);
});

test('surec_gonder: temiz gönderimde kaydedilmediğini ve kaydetmenin yolunu söyler', async () => {
  const { yazici, cagri } = sahteYazici();
  const { cagir } = await baglan(sahtePlatform(), ORNEK_ORTAMLAR, yazici);
  const { metin, hata } = await cagir('surec_gonder', { ortam: 'metropol', surum: ' v9 ', dosya: '/tmp/x/v3.xml' });

  assert.equal(hata, false);
  assert.deepEqual(cagri, [['gonder', 'v9', '/tmp/x/v3.xml']]);
  assert.match(metin, /henüz kaydedilmedi/i);
  assert.match(metin, /fark yok/i);
  assert.match(metin, /denetim.*boş/i);
  assert.match(metin, /surec_kaydet/);
});

test('surec_gonder: fark ve denetim kaydı varsa tek tek sayar ve kaydetmenin reddedileceğini söyler', async () => {
  const { yazici } = sahteYazici({
    gonder: async () => ({
      farklar: ['Havuz "Ana": adım sunucuda yok: Odeme'],
      denetim: [{ tur: 'Bilgi', aciklama: 'FieldCreate', nesne: 'Masraflar.Not' }],
      notlar: ['Bu sürecin aktif sürümü yok.'],
      karsilastirildi: true,
      geriAlindi: true,
    }),
  });
  const { cagir } = await baglan(sahtePlatform(), ORNEK_ORTAMLAR, yazici);
  const { metin } = await cagir('surec_gonder', { ortam: 'metropol', surum: 'v9', dosya: '/tmp/x/v3.xml' });

  assert.match(metin, /adım sunucuda yok: Odeme/);
  assert.match(metin, /Bilgi: FieldCreate \(Masraflar\.Not\)/);
  assert.match(metin, /aktif sürümü yok/);
  assert.match(metin, /geri alındı/);
  assert.doesNotMatch(metin, /henüz kaydedilmedi/);
});

test('surec_gonder: karşılaştırma yapılamadıysa "fark yok" denmez', async () => {
  const { yazici } = sahteYazici({ gonder: async () => ({ farklar: [], denetim: [], notlar: ['geri okunamadı'], karsilastirildi: false, geriAlindi: false }) });
  const { cagir } = await baglan(sahtePlatform(), ORNEK_ORTAMLAR, yazici);
  const { metin } = await cagir('surec_gonder', { ortam: 'metropol', surum: 'v9', dosya: '/tmp/x/v3.xml' });

  assert.doesNotMatch(metin, /fark yok/i);
  assert.match(metin, /karşılaştırılamadı/i);
});

test('surec_kaydet ve surec_vazgec sonucu yazar; yazıcının hatası isError ile döner', async () => {
  const { yazici, cagri } = sahteYazici();
  const { cagir } = await baglan(sahtePlatform(), ORNEK_ORTAMLAR, yazici);

  assert.match((await cagir('surec_kaydet', { ortam: 'metropol', surum: 'v9' })).metin, /kaydedildi.*TestMode.*aktif yapılmadı/is);
  assert.match((await cagir('surec_vazgec', { ortam: 'metropol', surum: 'v9' })).metin, /geri alındı/i);
  assert.deepEqual(cagri, [['kaydet', 'v9'], ['vazgec', 'v9']]);

  const aktif = await cagir('surum_aktif_yap', { ortam: 'metropol', surum: ' v9 ' });

  assert.match(aktif.metin, /aktif yapıldı.*v3\.0\.0.*Active/is);
  assert.match(aktif.metin, /önceki aktif sürüm v2\.0\.0.*Archived/is);
  assert.deepEqual(cagri.at(-1), ['aktifYap', 'v9']);

  const arsiv = await cagir('surum_arsivle', { ortam: 'metropol', surum: 'v9' });

  assert.match(arsiv.metin, /arşive alındı.*v3\.0\.0.*Archived/is);
  assert.match(arsiv.metin, /aktif sürüm yok/i);
  assert.deepEqual(cagri.at(-1), ['arsivle', 'v9']);

  assert.match((await cagir('surum_deneme_yap', { ortam: 'metropol', surum: 'v9' })).metin, /deneme durumuna alındı.*TestMode/is);
  assert.deepEqual(cagri.at(-1), ['denemeyeAl', 'v9']);

  const aks = await cagir('is_aksiyon', { ortam: 'metropol', is: ' is-1 ', aksiyon: 'Save', alanlar: { Description: 'E' } });

  assert.match(aks.metin, /aksiyon çalıştı.*"Save"/is);
  assert.deepEqual(cagri.at(-1), ['isAksiyon', 'is-1', 'Save', { Description: 'E' }, undefined]);

  const kapali = sahteYazici({ kaydet: async () => { throw new AppError('"metropol" ortamında yazma kapalı. Açmak için ortamlar.json\'da "yazmaKlasorleri" ekleyin.', 403); } });
  const b = await baglan(sahtePlatform(), ORNEK_ORTAMLAR, kapali.yazici);
  const { metin, hata } = await b.cagir('surec_kaydet', { ortam: 'metropol', surum: 'v9' });

  assert.equal(hata, true);
  assert.match(metin, /yazmaKlasorleri/);
});

test('yazma araçlarının yanıtında XML ya da token yoktur; bilinmeyen ortamda yazıcı açılmaz', async () => {
  const { yazici, cagri } = sahteYazici();
  const { cagir, kok } = await baglan(sahtePlatform(), ORNEK_ORTAMLAR, yazici);

  tokenYaz('metropol', TOKEN);

  const yanitlar = [
    await cagir('surum_ac', { ortam: 'metropol', surec: 'p1', aciklama: 'x' }),
    await cagir('surec_gonder', { ortam: 'metropol', surum: 'v9', dosya: join(kok, 'x.xml') }),
    await cagir('surec_kaydet', { ortam: 'metropol', surum: 'v9' }),
  ];

  assert.ok(yanitlar.every((y) => !y.metin.includes(TOKEN) && !y.metin.includes('<ProcessDefinition')));

  const once = cagri.length;
  const { hata } = await cagir('surec_kaydet', { ortam: 'olmayan', surum: 'v9' });

  assert.equal(hata, true);
  assert.equal(cagri.length, once);
});
