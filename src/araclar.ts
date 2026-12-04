import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { kokDizin, ortamBul, ortamlariOku, tokenOku } from './ayar.ts';
import { dosyaKaydet, kunyeOku } from './calisma.ts';
import { baglantiAc } from './baglanti.ts';
import type { Platform, Surec } from './codease/platform.ts';
import { denetimSatiri, type Yazici } from './codease/yazici.ts';
import { AppError } from './hatalar.ts';
import { aramaAnahtari, sade } from './metin.ts';
import { iskeletCikar, iskeletMetni } from './iskelet.ts';

/** Araçların platformdan kullandığı kadarı; testlerde sahtesi verilir. */
export type PlatformKapisi = Pick<Platform, 'klasorler' | 'surecler' | 'surumler' | 'surumBul' | 'xmlOku'>;

/** Yazma araçlarının kullandığı kadarı; bütün denetimler Yazici'dadır. */
export type YaziciKapisi = Pick<Yazici, 'surecOlustur' | 'surumAc' | 'gonder' | 'kaydet' | 'vazgec' | 'aktifYap' | 'arsivle' | 'denemeyeAl' | 'isBaslat' | 'isAksiyon'>;

export interface Bagimlilik {
  /** Testler için: ikisi de verilmezse gerçek bağlantı açılır. */
  platformAc?: (ortamAdi: string) => PlatformKapisi;
  yaziciAc?: (ortamAdi: string) => YaziciKapisi;
}

const LISTE_SINIRI = 200;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SALT_OKUNUR = { readOnlyHint: true, destructiveHint: false, idempotentHint: true } as const;
const YAZAR = { readOnlyHint: false, destructiveHint: false, idempotentHint: false } as const;
const GERI_DONUSSUZ = { readOnlyHint: false, destructiveHint: true, idempotentHint: false } as const;

type Yanit = { content: Array<{ type: 'text'; text: string }>; isError?: boolean };

/** Araç gövdesini sarar: metni yanıta, hatayı yığın izi olmadan Türkçe iletiye çevirir. */
function arac<A>(govde: (girdi: A) => Promise<string> | string): (girdi: A) => Promise<Yanit> {
  return async (girdi) => {
    try {
      return { content: [{ type: 'text', text: await govde(girdi) }] };
    } catch (e) {
      const ileti = e instanceof AppError ? e.message : `Beklenmeyen hata: ${String((e as Error)?.message ?? e).split('\n')[0]}`;

      return { isError: true, content: [{ type: 'text', text: ileti }] };
    }
  };
}

async function surecBul(platform: PlatformKapisi, aranan: string): Promise<string> {
  if (GUID.test(aranan.trim())) return aranan.trim();

  const anahtar = aramaAnahtari(aranan, 'surec');
  const hepsi = await platform.surecler();
  const kimlikle = hepsi.find((s) => s.id.toLowerCase() === aranan.trim().toLowerCase());

  if (kimlikle) return kimlikle.id;

  const tam = hepsi.filter((s) => sade(s.ad) === anahtar);
  const adaylar = tam.length > 0 ? tam : hepsi.filter((s) => sade(s.ad).includes(anahtar));

  if (adaylar.length === 1) return adaylar[0].id;

  if (adaylar.length === 0) throw new AppError(`"${aranan}" adında süreç bulunamadı. surec_listele ile bakın.`, 404);

  throw new AppError(
    `"${aranan}" birden fazla sürece uyuyor; süreç Id'si ile yeniden deneyin:\n${adaylar
      .slice(0, 20)
      .map(surecSatiri)
      .join('\n')}`,
  );
}

const surecSatiri = (s: Surec): string => `${s.klasorYolu || '—'} · ${s.ad} · ${s.id}`;

export function sunucuKur(bagimlilik: Bagimlilik = {}): McpServer {
  const sahte = bagimlilik.platformAc !== undefined || bagimlilik.yaziciAc !== undefined;
  const yazmaYok = (): never => {
    throw new AppError('Yazma ucu açılmadı.', 500);
  };
  const baglantiKur = (ortamAdi: string): { platform: PlatformKapisi; yazici: () => YaziciKapisi } => {
    if (!sahte) {
      const b = baglantiAc(ortamAdi);

      return { platform: b.platform, yazici: () => b.yazici };
    }

    let yazici: YaziciKapisi | undefined;

    return {
      platform: bagimlilik.platformAc ? bagimlilik.platformAc(ortamAdi) : (yazmaYok() as PlatformKapisi),
      yazici: () => (yazici ??= bagimlilik.yaziciAc ? bagimlilik.yaziciAc(ortamAdi) : yazmaYok()),
    };
  };
  /**
   * Ortam başına tek bağlantı: önbellek, "aynı anda tek istek" kuyruğu ve yazmalar arası bekleme süresi araç
   * çağrıları arasında paylaşılır. Token değişirse (yeniden giriş) bağlantı yeniden açılır.
   */
  const aciklar = new Map<string, { token: string | null; baglanti: ReturnType<typeof baglantiKur> }>();
  /** Ortam adını doğrular (bilinmeyen ortamda bağlantı hiç açılmaz), sonra bağlantıyı açar. */
  const ac = (ortamAdi: string): { ortam: ReturnType<typeof ortamBul>; platform: PlatformKapisi; yazici: () => YaziciKapisi } => {
    const ortam = ortamBul(ortamAdi);
    const token = tokenOku(ortam.ad);
    const acik = aciklar.get(ortam.ad);

    // Ayar da anahtara girer: yazmaKlasorleri değişirse (ör. yazma kapatılırsa) eski bağlantı kullanılmaz.
    const anahtar = `${token ?? ''}\n${JSON.stringify(ortam)}`;

    if (acik && acik.token === anahtar) return { ortam, ...acik.baglanti };

    const baglanti = baglantiKur(ortam.ad);

    aciklar.set(ortam.ad, { token: anahtar, baglanti });

    return { ortam, ...baglanti };
  };

  const sunucu = new McpServer({ name: 'codease', version: '0.2.0' });

  sunucu.registerTool(
    'ortam_listele',
    { description: 'Tanımlı CodEase ortamlarını ve giriş durumlarını listeler.', annotations: SALT_OKUNUR },
    arac<unknown>(() => {
      const ortamlar = ortamlariOku();

      if (ortamlar.length === 0) {
        return `Tanımlı ortam yok. ${join(kokDizin(), 'ortamlar.json')} dosyasını oluşturun. Örnek:\n{ "ortamlar": { "ornek": { "adres": "https://ornek.codease.io/", "kullanici": "ad.soyad" } } }`;
      }

      return ortamlar
        .map((o) => `${o.ad} · ${o.adres} · ${tokenOku(o.ad) ? 'giriş yapılmış' : `giriş yapılmamış (terminalde: npm run giris -- ${o.ad})`}`)
        .join('\n');
    }),
  );

  sunucu.registerTool(
    'surec_listele',
    {
      description: 'Bir ortamdaki süreçleri klasör yolu, ad ve Id ile listeler. Çok sonuç varsa klasor ya da ara ile daraltın.',
      inputSchema: {
        ortam: z.string().describe('Ortam adı (ortam_listele ile görülür)'),
        klasor: z.string().optional().describe('Klasör adı ya da yolunun bir parçası'),
        ara: z.string().optional().describe('Süreç adında aranacak metin'),
      },
      annotations: SALT_OKUNUR,
    },
    arac<{ ortam: string; klasor?: string; ara?: string }>(async ({ ortam, klasor, ara }) => {
      const { platform } = ac(ortam);
      let surecler: Surec[];

      if (klasor?.trim()) {
        const anahtar = aramaAnahtari(klasor, 'klasor');
        const klasorler = (await platform.klasorler()).filter((k) => sade(k.yol).includes(anahtar));

        if (klasorler.length === 0) return `"${klasor}" ile eşleşen klasör bulunamadı.`;

        surecler = [];

        for (const k of klasorler) surecler.push(...(await platform.surecler(k.id)));
      } else {
        surecler = await platform.surecler();
      }

      if (ara?.trim()) {
        const anahtar = aramaAnahtari(ara, 'ara');

        surecler = surecler.filter((s) => sade(s.ad).includes(anahtar));
      }

      if (surecler.length === 0) return 'Süreç bulunamadı.';

      const satirlar = surecler.slice(0, LISTE_SINIRI).map(surecSatiri);

      if (surecler.length > LISTE_SINIRI) {
        satirlar.push(`… toplam ${surecler.length} süreçten ilk ${LISTE_SINIRI} tanesi gösterildi. klasor ya da ara ile daraltın.`);
      }

      return ['Klasör · Süreç · Süreç Id', ...satirlar].join('\n');
    }),
  );

  sunucu.registerTool(
    'surum_listele',
    {
      description: 'Bir sürecin sürümlerini listeler: numara, durum (Active/TestMode/Editing/Archived), son değiştiren, sürüm Id.',
      inputSchema: {
        ortam: z.string().describe('Ortam adı'),
        surec: z.string().describe('Süreç Id ya da süreç adı'),
      },
      annotations: SALT_OKUNUR,
    },
    arac<{ ortam: string; surec: string }>(async ({ ortam, surec }) => {
      const { platform } = ac(ortam);
      const sonuc = await platform.surumler(await surecBul(platform, surec));

      if (sonuc.surumler.length === 0) return `"${sonuc.surec.ad}" sürecinin sürümü yok.`;

      return [
        `Süreç: ${sonuc.surec.ad} (${sonuc.surec.klasorYolu || '—'}) · ${sonuc.surec.id}`,
        'Sürüm · Durum · Açıklama · Son değiştiren · Tarih · Sürüm Id',
        ...sonuc.surumler.map((s) =>
          [`v${s.no}`, s.durum + (s.duzenlenebilir ? '' : ' (düzenlemeye kapalı)'), s.aciklama || '—', s.sonDegistiren ?? '—', s.sonDegisiklik ?? '—', s.id].join(' · '),
        ),
      ].join('\n');
    }),
  );

  sunucu.registerTool(
    'surec_cek',
    {
      description:
        'Bir sürümün XML\'ini yerel çalışma klasörüne indirir (sunucuda hiçbir şeyi değiştirmez) ve iskeletini döner. ' +
        'XML yanıta konmaz; dosya yolundan okuyun. Dosya gerçek API anahtarı içerebilir: bir git deposuna kopyalamayın.',
      inputSchema: {
        ortam: z.string().describe('Ortam adı'),
        surum: z.string().describe('Sürüm Id (surum_listele ile görülür)'),
      },
      annotations: SALT_OKUNUR,
    },
    arac<{ ortam: string; surum: string }>(async ({ ortam: ortamAdi, surum: surumId }) => {
      const { ortam, platform } = ac(ortamAdi);
      const { surec, surum } = await platform.surumBul(surumId.trim());
      const xml = await platform.xmlOku(surum.id);
      const kayit = dosyaKaydet(ortam, surec, surum, xml);
      let iskelet: string;

      try {
        iskelet = iskeletMetni(iskeletCikar(xml));
      } catch (e) {
        iskelet = `İskelet çıkarılamadı: ${(e as Error).message}`;
      }

      return [
        `Dosya: ${kayit.dosya}`,
        `Kaynak: ${ortam.ad} · ${surec.ad} · v${surum.no} · ${surum.durum}${surum.durum === 'Active' ? ' (aktif sürüm; yalnızca okundu, sunucuda değişiklik yok)' : ''}`,
        ...(kayit.not ? [`Not: ${kayit.not}`] : []),
        'Uyarı: dosya gerçek anahtar içerebilir; bir depoya kopyalamayın.',
        '',
        iskelet,
      ].join('\n');
    }),
  );

  sunucu.registerTool(
    'surec_iskelet',
    {
      description:
        'Yerel bir süreç XML dosyasının iskeletini çıkarır: havuzlar, adımlar, aksiyonlar ve hedefleri, roller, formlar, betiklerin yeri (satır numarasıyla). ' +
        'Büyük süreçte havuz adı vererek tek havuzun ayrıntısını alın.',
      inputSchema: {
        dosya: z.string().describe('XML dosyasının tam yolu'),
        havuz: z.string().optional().describe('Yalnızca bu havuzun ayrıntısı'),
      },
      annotations: SALT_OKUNUR,
    },
    arac<{ dosya: string; havuz?: string }>(({ dosya, havuz }) => {
      const yol = resolve(dosya);

      if (!existsSync(yol)) throw new AppError(`Dosya bulunamadı: ${yol}`, 404);

      const kunye = kunyeOku(yol);
      const kaynak = kunye
        ? `Kaynak: ${kunye.ortam} · ${kunye.surecAdi} · v${kunye.surumNo} · ${kunye.durum} · çekilme ${kunye.cekilmeZamani}`
        : 'Kaynak: künye yok (bu dosya surec_cek ile çekilmemiş).';

      return [kaynak, '', iskeletMetni(iskeletCikar(readFileSync(yol, 'utf8')), havuz?.trim() ? { havuz } : {})].join('\n');
    }),
  );

  // --- Yazma araçları. Hepsi Yazici'dan geçer; ortamda yazmaKlasorleri tanımlı değilse hepsi reddedilir. ---

  const KURALLAR =
    'Yalnızca ortamın yazmaya açık klasörlerindeki (ortamlar.json → yazmaKlasorleri) süreçlerde çalışır. Silme bu araçlarda yoktur; durum değişikliği yalnızca surum_aktif_yap, surum_arsivle ve surum_deneme_yap ile.';

  sunucu.registerTool(
    'surec_olustur',
    {
      description: `Yazmaya açık bir klasörde yeni, boş bir süreç oluşturur (platform ilk deneme sürümünü kendisi açar) ve o sürümün dosyasını çalışma klasörüne indirir. ${KURALLAR}`,
      inputSchema: {
        ortam: z.string().describe('Ortam adı'),
        klasor: z.string().describe('Klasörün tam yolu (ör. "MCP Deneme" ya da "MCP Deneme / Alt")'),
        ad: z.string().describe('Yeni sürecin adı'),
      },
      annotations: YAZAR,
    },
    arac<{ ortam: string; klasor: string; ad: string }>(async ({ ortam, klasor, ad }) => {
      const sonuc = await ac(ortam).yazici().surecOlustur(klasor, ad);

      return [
        `Süreç oluşturuldu: ${sonuc.surec.ad} (${sonuc.surec.klasorYolu || '—'}) · ${sonuc.surec.id}`,
        `Sürüm: v${sonuc.surum.no} · ${sonuc.surum.durum} · ${sonuc.surum.id}`,
        `Dosya: ${sonuc.dosya}`,
        'Sonraki adım: dosyayı düzenleyin, sonra surec_gonder ile bu sürüme gönderin.',
      ].join('\n');
    }),
  );

  sunucu.registerTool(
    'surum_ac',
    {
      description:
        'Bir süreçte yeni bir deneme (TestMode) sürümü açar ve kaynak sürümün XML\'ini yeni sürümün dosyası olarak çalışma klasörüne yazar. ' +
        `Mevcut sürümlere dokunmaz. Kaynak verilmezse aktif sürüm, o da yoksa en yüksek numaralı sürüm alınır. ${KURALLAR}`,
      inputSchema: {
        ortam: z.string().describe('Ortam adı'),
        surec: z.string().describe('Süreç Id ya da süreç adı'),
        aciklama: z.string().describe('Sürüm açıklaması (ne için açıldığı)'),
        kaynakSurum: z.string().optional().describe('İçeriği alınacak sürümün Id\'si'),
      },
      annotations: YAZAR,
    },
    arac<{ ortam: string; surec: string; aciklama: string; kaynakSurum?: string }>(async ({ ortam, surec, aciklama, kaynakSurum }) => {
      const { platform, yazici } = ac(ortam);
      const sonuc = await yazici().surumAc(await surecBul(platform, surec), aciklama, kaynakSurum?.trim() || undefined);

      return [
        `Yeni sürüm açıldı: ${sonuc.surec.ad} · v${sonuc.surum.no} · ${sonuc.surum.durum} · ${sonuc.surum.id}`,
        `İçerik kaynağı: ${sonuc.kaynak}`,
        `Dosya: ${sonuc.dosya}`,
        'Not: yeni sürüm platformda şimdilik boş; içerik yalnızca bu dosyada. Dosyayı düzenleyin, sonra surec_gonder ile bu sürüme gönderin.',
        'Uyarı: dosya gerçek anahtar içerebilir; bir depoya kopyalamayın.',
      ].join('\n');
    }),
  );

  sunucu.registerTool(
    'surec_gonder',
    {
      description:
        'Çalışma klasöründeki düzenlenmiş XML dosyasını bir deneme sürümünün düzenleme kopyasına gönderir, sunucunun sakladığıyla karşılaştırır ve platformun yayın denetimini çalıştırır. ' +
        `KAYDETMEZ: sürüm "Editing" durumunda bekler; surec_kaydet ile kaydedilir ya da surec_vazgec ile geri alınır. Aktif/arşiv sürüme, zamanlanmış görev ya da olay dinleyicisi içeren sürece göndermez. ${KURALLAR}`,
      inputSchema: {
        ortam: z.string().describe('Ortam adı'),
        surum: z.string().describe('Hedef sürümün Id\'si (TestMode olmalı)'),
        dosya: z.string().describe('Gönderilecek XML dosyasının tam yolu (künyesi olan bir çalışma dosyası)'),
      },
      annotations: YAZAR,
    },
    arac<{ ortam: string; surum: string; dosya: string }>(async ({ ortam, surum, dosya }) => {
      const sonuc = await ac(ortam).yazici().gonder(surum.trim(), dosya);
      const temiz = sonuc.denetim.length === 0;
      const karsilastirma = !sonuc.karsilastirildi
        ? 'Karşılaştırma: sunucunun sakladığı içerik geri okunamadığı için gönderilenle karşılaştırılamadı.'
        : sonuc.farklar.length === 0
          ? 'Karşılaştırma: gönderilen ile sunucunun sakladığı arasında yapısal fark yok (öznitelik değerleri tek tek karşılaştırılmaz).'
          : `Karşılaştırma: sunucunun sakladığı içerik gönderilenden FARKLI (${sonuc.farklar.length}):\n${sonuc.farklar.map((f) => `- ${f}`).join('\n')}`;

      return [
        sonuc.geriAlindi
          ? 'Gönderildi, platform denetiminden geçmedi ve geri alındı: sunucuda değişiklik kalmadı (sürüm TestMode).'
          : 'Gönderildi; henüz kaydedilmedi (sürüm Editing durumunda bekliyor).',
        '',
        karsilastirma,
        '',
        temiz ? 'Platform denetimi: kayıt boş (şema değişikliği ve hata yok).' : `Platform denetimi (${sonuc.denetim.length}):\n${sonuc.denetim.map((d) => `- ${denetimSatiri(d)}`).join('\n')}`,
        ...(sonuc.notlar.length > 0 ? ['', ...sonuc.notlar.map((n) => `Not: ${n}`)] : []),
        '',
        sonuc.geriAlindi
          ? 'Denetim kaydı boş olmayan içerik MCP ile kaydedilmez (şema değişikliğini platformdan insan yapar). Dosyayı düzeltip yeniden gönderin.'
          : !temiz
            ? 'Denetim kaydı boş değil ve gönderim geri alınamadı: surec_vazgec ile geri alın.'
            : !sonuc.karsilastirildi
              ? 'Sonraki adım: yeniden surec_gonder (karşılaştırma yapılmadan surec_kaydet reddeder) ya da surec_vazgec.'
              : 'Sonraki adım: farkları kullanıcıya gösterin; onaylarsa surec_kaydet, vazgeçerse surec_vazgec.',
      ].join('\n');
    }),
  );

  sunucu.registerTool(
    'surec_kaydet',
    {
      description:
        'surec_gonder ile gönderilmiş değişikliği kalıcı olarak kaydeder (sürüm TestMode\'a döner). Aktif YAPMAZ. Platform denetimi boş değilse, ' +
        `dosya gönderimden sonra değiştiyse ya da gönderim bu araçla yapılmadıysa reddeder. Kullanıcı açıkça onaylamadan çağırmayın. ${KURALLAR}`,
      inputSchema: {
        ortam: z.string().describe('Ortam adı'),
        surum: z.string().describe('Sürüm Id'),
      },
      annotations: GERI_DONUSSUZ,
    },
    arac<{ ortam: string; surum: string }>(async ({ ortam, surum }) => {
      const { surum: s } = await ac(ortam).yazici().kaydet(surum.trim());

      return `Kaydedildi: v${s.no} · ${s.durum} · ${s.id}. Sürüm aktif yapılmadı; kullanıcı isterse surum_aktif_yap ile aktif yapılır.`;
    }),
  );

  sunucu.registerTool(
    'surum_aktif_yap',
    {
      description:
        'Kaydedilmiş bir deneme (TestMode) sürümünü aktif yapar; platform sürecin önceki aktif sürümünü arşive alır. ' +
        'Önce platform denetimini çalıştırır; kayıt boş değilse, bekleyen gönderim varsa ya da süreçte zamanlanmış görev veya olay dinleyicisi varsa reddeder. ' +
        `Arşivleme ve başka durum değişikliği yapmaz (arşivleme için surum_arsivle). Kullanıcı açıkça istemeden çağırmayın. ${KURALLAR}`,
      inputSchema: {
        ortam: z.string().describe('Ortam adı'),
        surum: z.string().describe('Aktif yapılacak sürümün Id\'si (TestMode olmalı)'),
      },
      annotations: GERI_DONUSSUZ,
    },
    arac<{ ortam: string; surum: string }>(async ({ ortam, surum }) => {
      const { surum: s, oncekiAktif } = await ac(ortam).yazici().aktifYap(surum.trim());

      return [
        `Aktif yapıldı: v${s.no} · ${s.durum} · ${s.id}.`,
        oncekiAktif ? `Önceki aktif sürüm v${oncekiAktif.no} (${oncekiAktif.id}) şimdi: ${oncekiAktif.durum}.` : 'Sürecin önceki aktif sürümü yoktu.',
      ].join('\n');
    }),
  );

  sunucu.registerTool(
    'surum_arsivle',
    {
      description:
        'Aktif ya da kaydedilmiş deneme (TestMode) sürümünü arşive alır. Önce platform denetimini çalıştırır; kayıt boş değilse ya da sürüm Editing ise reddeder. ' +
        `Silmez. Aktif sürüm arşivlenince süreçte aktif sürüm kalmayabilir. Kullanıcı açıkça istemeden çağırmayın. ${KURALLAR}`,
      inputSchema: {
        ortam: z.string().describe('Ortam adı'),
        surum: z.string().describe('Arşive alınacak sürümün Id\'si (Active ya da TestMode olmalı)'),
      },
      annotations: GERI_DONUSSUZ,
    },
    arac<{ ortam: string; surum: string }>(async ({ ortam, surum }) => {
      const { surum: s, aktifKalmadi } = await ac(ortam).yazici().arsivle(surum.trim());

      return [
        `Arşive alındı: v${s.no} · ${s.durum} · ${s.id}.`,
        ...(aktifKalmadi ? ['Not: Süreçte artık aktif sürüm yok; platform en son deneme sürümünü geçerli sayar (deneme sürümü yoksa yeni akış başlatılamayabilir).'] : []),
      ].join('\n');
    }),
  );

  sunucu.registerTool(
    'surum_deneme_yap',
    {
      description:
        'Aktif ya da arşivdeki sürümü deneme (TestMode) durumuna alır. Önce platform denetimini çalıştırır; kayıt boş değilse ya da sürüm Editing ise reddeder. ' +
        `Aktif sürüm deneme durumuna alınınca süreçte aktif sürüm kalmayabilir. Kullanıcı açıkça istemeden çağırmayın. ${KURALLAR}`,
      inputSchema: {
        ortam: z.string().describe('Ortam adı'),
        surum: z.string().describe('Deneme durumuna alınacak sürümün Id\'si (Active ya da Archived olmalı)'),
      },
      annotations: GERI_DONUSSUZ,
    },
    arac<{ ortam: string; surum: string }>(async ({ ortam, surum }) => {
      const { surum: s } = await ac(ortam).yazici().denemeyeAl(surum.trim());

      return `Deneme durumuna alındı: v${s.no} · ${s.durum} · ${s.id}.`;
    }),
  );

  sunucu.registerTool(
    'is_baslat',
    {
      description:
        'Yazmaya açık klasördeki bir süreçte yeni iş (akış) başlatır; platformdaki "başlat" bağlantısıyla aynıdır ve sürecin geçerli sürümünü kullanır. ' +
        'Başlatıcı adım birden çoksa adim verilmelidir. Form verisi gönderilmez; başlatıcı adımın PreWork betiği çalışır. ' +
        `Gerçek bir iş kaydı oluşturur, silinmez. Kullanıcı açıkça istemeden çağırmayın. ${KURALLAR}`,
      inputSchema: {
        ortam: z.string().describe('Ortam adı'),
        surec: z.string().describe('Süreç Id ya da süreç adı'),
        adim: z.string().optional().describe('Başlatıcı adımın adı ya da Id\'si (birden çok başlatıcı adım varsa gerekli)'),
      },
      annotations: GERI_DONUSSUZ,
    },
    arac<{ ortam: string; surec: string; adim?: string }>(async ({ ortam, surec, adim }) => {
      const { ortam: o, platform, yazici } = ac(ortam);
      const sonuc = await yazici().isBaslat(await surecBul(platform, surec), adim);

      return [
        `İş başlatıldı: ${sonuc.surec.ad} · adım "${sonuc.adim}"${sonuc.deneme ? ' · deneme sürümüyle' : ''} · iş Id ${sonuc.isId}`,
        `Platformda: ${o.adres}app/#/workitem/${sonuc.isId}`,
      ].join('\n');
    }),
  );

  sunucu.registerTool(
    'is_aksiyon',
    {
      description:
        'Yazmaya açık klasördeki bir sürecin işine (iş Id) alan değerlerini yazar ve seçilen aksiyonu çalıştırır; platformdaki aksiyon düğmesiyle aynıdır. ' +
        'alanlar, kök elemana göre yol → değer eşlemesidir (ör. {"Description": "metin"}); yalnızca işin verisinde olan alanlar yazılır. ' +
        `Adımın PostWork betiği çalışır ve akış ilerler; geri alınmaz. Kullanıcı açıkça istemeden çağırmayın. ${KURALLAR}`,
      inputSchema: {
        ortam: z.string().describe('Ortam adı'),
        is: z.string().describe('İş (work item) Id'),
        aksiyon: z.string().describe('Aksiyon adı ya da Id (ör. "Save")'),
        alanlar: z.record(z.string(), z.string()).optional().describe('Yazılacak alanlar: yol → değer'),
        yorum: z.string().optional().describe('Aksiyon yorumu (yorum isteyen aksiyonlarda gerekli)'),
      },
      annotations: GERI_DONUSSUZ,
    },
    arac<{ ortam: string; is: string; aksiyon: string; alanlar?: Record<string, string>; yorum?: string }>(async ({ ortam, is, aksiyon, alanlar, yorum }) => {
      const sonuc = await ac(ortam).yazici().isAksiyon(is.trim(), aksiyon, alanlar ?? {}, yorum);

      return [
        `Aksiyon çalıştı: ${sonuc.surec.ad} · iş "${sonuc.is}" · "${sonuc.aksiyon}".`,
        ...(sonuc.sonrakiIsSayisi !== null ? [`Bu kullanıcıya açılan sonraki iş sayısı: ${sonuc.sonrakiIsSayisi}.`] : []),
      ].join('\n');
    }),
  );

  sunucu.registerTool(
    'surec_vazgec',
    {
      description: `surec_gonder ile gönderilmiş, henüz kaydedilmemiş değişikliği sunucudan atar; sürüm son kaydedilmiş haline (TestMode) döner. Yerel dosyaya dokunmaz. ${KURALLAR}`,
      inputSchema: {
        ortam: z.string().describe('Ortam adı'),
        surum: z.string().describe('Sürüm Id'),
      },
      annotations: GERI_DONUSSUZ,
    },
    arac<{ ortam: string; surum: string }>(async ({ ortam, surum }) => {
      await ac(ortam).yazici().vazgec(surum.trim());

      return 'Gönderim geri alındı; sürüm son kaydedilmiş haline döndü. Yerel dosyanız duruyor.';
    }),
  );

  return sunucu;
}
