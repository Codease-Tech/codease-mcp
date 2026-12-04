import { DOMParser, XMLSerializer, type Element as XElement } from '@xmldom/xmldom';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Ortam } from '../ayar.ts';
import { dosyaKaydet, kunyeOku, kunyeYaz, ozet } from '../calisma.ts';
import { gonderimOku, gonderimSil, gonderimYaz, gunlugeYaz, type Gonderim } from '../gunluk.ts';
import { AppError, CodeaseError } from '../hatalar.ts';
import { betikMetinleri, etiketSayilari, iskeletCikar, type Iskelet } from '../iskelet.ts';
import { sade } from '../metin.ts';
import type { Platform, Surec, Surum } from './platform.ts';
import type { RpcTransport } from './rpc.ts';

/** Yazıcının okuma için kullandığı kadarı (salt okunur kapıdan geçer). */
export type OkumaKapisi = Pick<Platform, 'klasorler' | 'surecler' | 'surumler' | 'surumBul' | 'xmlOku' | 'onbellegiTemizle'>;

export interface Denetim {
  tur: 'Bilgi' | 'Uyarı' | 'Hata';
  aciklama: string;
  nesne: string;
}

const BEKLEME_MS = 5_000;
const BOYUT_SINIRI = 20 * 1024 * 1024;
/** codease-platform deposundaki maskeleme biçimi: tırnak içinde yalnızca yıldızlar. */
const MASKE = /(['"])\*{3,}\1/;
/** Kaydetme sırasında sunucunun dış adresten indirip sakladığı form kaynağı (Store). En iyi çaba: öznitelik biçimi gerçek sunucuda doğrulanmadı. */
const DIS_KAYNAK = /<Resource\b[^>]*\bStore\s*=\s*"\s*true\s*"/i;
/** İçeriğini bilmediğimiz (özeti olmayan) gönderim kaydına bu kadar süre güvenilir. */
const KAYIT_OMRU_MS = 15 * 60_000;

/** Klasör yolu anahtarı: bölümler kırpılır, küçük harfe çevrilir; bunun dışında birebir karşılaştırılır. */
const yolAnahtari = (yol: string): string =>
  yol
    .split('/')
    .map((b) => b.trim().replace(/\s+/g, ' ').toLowerCase())
    .filter(Boolean)
    .join(' / ');

export interface GonderimSonucu {
  farklar: string[];
  /** false ise sunucunun sakladığı içerik geri okunamadı; "fark yok" denemez ve kaydetme reddedilir. */
  karsilastirildi: boolean;
  denetim: Denetim[];
  /** true ise gönderim sunucudan geri alındı (denetim kaydı boş değildi); sürüm Editing'de beklemiyor. */
  geriAlindi: boolean;
  notlar: string[];
}

function denetimOf(ham: unknown): Denetim[] {
  if (!Array.isArray(ham)) return [];

  return ham.map((h) => {
    const k = (h ?? {}) as Record<string, unknown>;
    const tur = String(k.Type ?? k.type ?? '').toLowerCase();

    return {
      // Sunucu varsayılan değeri (Information = 0) JSON'a yazmaz: alan yoksa "Bilgi"dir.
      tur: tur === '' || tur === '0' || tur === 'information' ? 'Bilgi' : tur === '2' || tur === 'error' ? 'Hata' : 'Uyarı',
      aciklama: String(k.Description ?? k.description ?? ''),
      nesne: String(k.ObjectName ?? k.objectName ?? ''),
    };
  });
}

export const denetimSatiri = (d: Denetim): string => `${d.tur}: ${d.aciklama}${d.nesne ? ` (${d.nesne})` : ''}`;

function listeFarki(ne: string, gonderilen: string[], saklanan: string[], sonuc: string[]): void {
  const kalan = [...saklanan];

  for (const ad of gonderilen) {
    const i = kalan.indexOf(ad);

    if (i >= 0) kalan.splice(i, 1);
    else sonuc.push(`${ne} sunucuda yok: ${ad}`);
  }

  for (const ad of kalan) sonuc.push(`${ne} sunucuda fazladan var: ${ad}`);
}

/**
 * Gönderilen XML ile sunucunun sakladığını yapı olarak karşılaştırır. Sunucu XML'i nesne modeline çevirip yeniden
 * yazdığı için metin karşılaştırması anlamsızdır; modelin tanımadığı şey sessizce düşer. Bakılanlar: havuzlar,
 * adımlar, aksiyonlar, roller, formlar, ekranlar, şemalar, kütüphaneler ve bütün betik metinleri.
 */
export function farklariBul(gonderilen: string, saklanan: string): string[] {
  let a: Iskelet;
  let b: Iskelet;
  let betikA: string[];
  let betikB: string[];

  try {
    a = iskeletCikar(gonderilen);
    betikA = betikMetinleri(gonderilen);
  } catch (e) {
    return [`Gönderilen XML okunamadı: ${(e as Error).message}`];
  }

  try {
    b = iskeletCikar(saklanan);
    betikB = betikMetinleri(saklanan);
  } catch (e) {
    return [`Sunucunun sakladığı XML okunamadı: ${(e as Error).message}`];
  }

  const sonuc: string[] = [];

  listeFarki('Havuz', a.havuzlar.map((h) => h.ad), b.havuzlar.map((h) => h.ad), sonuc);

  for (const ha of a.havuzlar) {
    const hb = b.havuzlar.find((h) => h.ad === ha.ad);

    if (!hb) continue;

    const on = `Havuz "${ha.ad}":`;

    listeFarki(`${on} adım`, ha.adimlar.map((x) => x.ad), hb.adimlar.map((x) => x.ad), sonuc);
    listeFarki(`${on} rol`, ha.roller.map((x) => x.ad), hb.roller.map((x) => x.ad), sonuc);
    listeFarki(`${on} form`, ha.formlar.map((x) => x.ad), hb.formlar.map((x) => x.ad), sonuc);

    for (const ad of ha.adimlar) {
      const bd = hb.adimlar.find((x) => x.ad === ad.ad);

      if (!bd) continue;

      const aksiyon = (x: { baslik: string; hedefler: string[] }): string => `${x.baslik} → ${x.hedefler.join(', ') || '(rota yok)'}`;

      listeFarki(`${on} adım "${ad.ad}": aksiyon`, ad.aksiyonlar.map(aksiyon), bd.aksiyonlar.map(aksiyon), sonuc);

      if (ad.rol !== bd.rol) sonuc.push(`${on} adım "${ad.ad}": rol ${ad.rol ?? '—'} yerine ${bd.rol ?? '—'}`);
    }
  }

  listeFarki('Ekran', a.ekranlar.map((x) => x.ad), b.ekranlar.map((x) => x.ad), sonuc);
  listeFarki('Şema', a.semalar.map((x) => `${x.ad} (${x.tabloSayisi} tablo)`), b.semalar.map((x) => `${x.ad} (${x.tabloSayisi} tablo)`), sonuc);
  listeFarki('Kütüphane işlemi', a.kutuphaneler.map((x) => x.ad), b.kutuphaneler.map((x) => x.ad), sonuc);

  const kalan = [...betikB];
  let eksik = 0;

  for (const metin of betikA) {
    const i = kalan.indexOf(metin);

    if (i >= 0) kalan.splice(i, 1);
    else eksik++;
  }

  if (eksik > 0 || kalan.length > 0) {
    sonuc.push(`Betik metinleri farklı: gönderilen ${betikA.length} betikten ${eksik} tanesi sunucuda aynen yok; sunucuda ${kalan.length} farklı betik var.`);
  }

  // Yukarıdaki listelerin görmediği yerler (alanlar, ilişkiler, değişkenler, ayarlar…): eleman türü bazında eksilenler.
  try {
    const sb = etiketSayilari(saklanan);

    for (const [ad, n] of etiketSayilari(gonderilen)) {
      const m = sb.get(ad) ?? 0;

      if (m < n) sonuc.push(`<${ad}> elemanı: gönderilen ${n}, sunucuda ${m} (${n - m} eksik)`);
    }
  } catch {
    // iki belge de yukarıda ayrıştırıldı; buraya düşmez
  }

  return sonuc;
}

const surumNoKarsilastir = (x: string, y: string): number => {
  const [a, b] = [x, y].map((n) => n.split('.').map((p) => Number(p) || 0));

  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0);
  }

  return 0;
};

/**
 * Sunucuya yazan tek yer. Her işlem önce taze okur ve denetler; denetimden geçmeyen işlem sunucuya hiç gitmez.
 * Aktif yapma, arşivleme, sürüm ve süreç silme burada yoktur ve alttaki yazma kapısı da onları reddeder.
 */
export class Yazici {
  private sonYazma = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly ortam: Ortam,
    private readonly oku: OkumaKapisi,
    private readonly rpc: RpcTransport,
    private readonly saat: () => number = () => Date.now(),
  ) {}

  private acikMi(): void {
    if (this.ortam.yazmaKlasorleri.length === 0) {
      throw new AppError(
        `"${this.ortam.ad}" ortamında yazma kapalı. Açmak için ortamlar.json'da bu ortama "yazmaKlasorleri": ["<klasör adı>"] ekleyin; yalnızca o klasördeki süreçlere yazılır.`,
        403,
      );
    }
  }

  private klasorIzinli(klasorYolu: string): void {
    const anahtar = yolAnahtari(klasorYolu);
    const izinli = anahtar !== '' && this.ortam.yazmaKlasorleri.map(yolAnahtari).some((k) => k !== '' && (anahtar === k || anahtar.startsWith(`${k} / `)));

    if (!izinli) {
      throw new AppError(
        `"${klasorYolu || '(bilinmeyen klasör)'}" klasörü yazmaya açık değil. Yazmaya açık klasörler: ${this.ortam.yazmaKlasorleri.join(', ')}.`,
        403,
      );
    }
  }

  private beklemeDoldu(): void {
    const kalan = BEKLEME_MS - (this.saat() - this.sonYazma);

    if (kalan > 0) throw new AppError(`Sunucuyu yormamak için iki yazma işlemi arasında 5 saniye beklenir; ${Math.ceil(kalan / 1000)} sn sonra yeniden deneyin (bekleyin).`, 429);
  }

  /** Sunucuya ilk yazma çağrısından hemen önce çağrılır. */
  private yazmaBasliyor(): void {
    this.sonYazma = this.saat();
  }

  private gunluk(islem: string, ek: Record<string, unknown>): void {
    gunlugeYaz({ zaman: new Date(this.saat()).toISOString(), ortam: this.ortam.ad, islem, ...ek });
  }

  private async taze(surumId: string): Promise<{ surec: Surec; surum: Surum }> {
    this.oku.onbellegiTemizle();

    return this.oku.surumBul(surumId);
  }

  private async denetle(surecId: string, surumId: string): Promise<Denetim[]> {
    return denetimOf(await this.rpc.call<unknown>('ProcessVersions', 'validateForPublish', { processId: surecId, versionId: surumId }));
  }

  async surecOlustur(klasor: string, ad: string): Promise<{ surec: Surec; surum: Surum; dosya: string }> {
    this.acikMi();

    const temizAd = ad.trim();

    if (!temizAd || temizAd.length > 100 || /[<>]/.test(temizAd)) throw new AppError('Süreç adı boş olamaz, 100 karakteri geçemez ve < > içeremez.');

    this.oku.onbellegiTemizle();

    const anahtar = yolAnahtari(klasor);
    const bulunan = (await this.oku.klasorler()).filter((k) => yolAnahtari(k.yol) === anahtar);

    if (bulunan.length !== 1) throw new AppError(`Klasör bulunamadı ya da tek değil: "${klasor}". Klasörün tam yolunu verin (ör. "Üst / Alt").`, 404);

    this.klasorIzinli(bulunan[0].yol);

    if ((await this.oku.surecler(bulunan[0].id)).some((s) => sade(s.ad) === sade(temizAd))) {
      throw new AppError(`"${bulunan[0].yol}" klasöründe aynı adda bir süreç zaten var: ${temizAd}`);
    }

    this.beklemeDoldu();
    this.yazmaBasliyor();

    const yanit = await this.rpc.call<{ id?: unknown; Id?: unknown } | null>('Processes', 'create', { folderId: bulunan[0].id, name: temizAd });
    const surecId = String(yanit?.id ?? yanit?.Id ?? '');

    if (!surecId) throw new AppError('Sunucu süreci oluşturdu ama kimliğini döndürmedi; platformdan kontrol edin.', 502);

    this.oku.onbellegiTemizle();

    const { surec, surumler } = await this.oku.surumler(surecId);
    const surum = surumler[0];

    if (!surum) throw new AppError(`Süreç oluşturuldu (${surecId}) ama sürümü bulunamadı; platformdan kontrol edin.`, 502);

    const { dosya } = dosyaKaydet(this.ortam, surec, surum, await this.oku.xmlOku(surum.id));

    this.gunluk('surecOlustur', { surecId, surecAdi: temizAd, klasor: bulunan[0].yol, surumId: surum.id });

    return { surec, surum, dosya };
  }

  async surumAc(surecId: string, aciklama: string, kaynakSurumId?: string): Promise<{ surec: Surec; surum: Surum; dosya: string; kaynak: string }> {
    this.acikMi();
    this.oku.onbellegiTemizle();

    const once = await this.oku.surumler(surecId);

    this.klasorIzinli(once.surec.klasorYolu);

    const kaynak = kaynakSurumId
      ? once.surumler.find((s) => s.id.toLowerCase() === kaynakSurumId.toLowerCase())
      : once.surumler.find((s) => s.durum === 'Active');

    if (!once.surumler.some((s) => s.durum === 'Active')) {
      const mevcut = [...once.surumler].sort((a, b) => surumNoKarsilastir(b.no, a.no))[0];

      throw new AppError(
        `"${once.surec.ad}" sürecinin aktif sürümü yok. Platform böyle süreçte en yeni deneme sürümünü geçerli sayar; yeni açılan BOŞ sürüm hemen geçerli sürüm olur ve süreç çalışmaz hale gelir. ` +
          (mevcut ? `Yeni sürüm açmak yerine mevcut deneme sürümüne gönderin: v${mevcut.no} (${mevcut.id}).` : 'Önce platformdan bakın.'),
        409,
      );
    }

    if (!kaynak) throw new AppError(`Kaynak sürüm bulunamadı${kaynakSurumId ? `: ${kaynakSurumId}` : ''}.`, 404);

    const xml = await this.oku.xmlOku(kaynak.id);

    this.beklemeDoldu();
    this.yazmaBasliyor();

    const yanit = await this.rpc.call<{ id?: unknown; Id?: unknown } | null>('ProcessVersions', 'createVersion', {
      processId: once.surec.id,
      version: '',
      description: aciklama.trim().slice(0, 200),
    });
    const yeniId = String(yanit?.id ?? yanit?.Id ?? '');

    this.oku.onbellegiTemizle();

    const sonra = await this.oku.surumler(surecId);
    const surum = sonra.surumler.find((s) => s.id.toLowerCase() === yeniId.toLowerCase());

    if (!surum) throw new AppError('Sunucu yeni sürümü açtı ama listede bulunamadı; platformdan kontrol edin.', 502);

    const { dosya } = dosyaKaydet(this.ortam, sonra.surec, surum, xml);

    this.gunluk('surumAc', { surecId: sonra.surec.id, surumId: surum.id, surumNo: surum.no, kaynakSurumId: kaynak.id });

    return { surec: sonra.surec, surum, dosya, kaynak: `v${kaynak.no} (${kaynak.durum})` };
  }

  /** Bu sürüm için güvenilir gönderim kaydı. Sürüm Editing değilse kayıt bayattır ve silinir. */
  private kayit(surum: Surum): Gonderim | null {
    const g = gonderimOku(this.ortam.ad, surum.id);

    if (!g) return null;

    if (surum.durum !== 'Editing') {
      gonderimSil(this.ortam.ad, surum.id);

      return null;
    }

    // Sunucudaki içeriği bilmediğimiz kayıt (yarıda kalmış gönderim) yalnızca kısa süre bizim sayılır.
    if (g.saklananSha === null && this.saat() - Date.parse(g.zaman) > KAYIT_OMRU_MS) return null;

    return g;
  }

  private async kilitle(surum: Surum): Promise<{ kilit: unknown; graph: string | null }> {
    const yanit = await this.rpc.call<Record<string, unknown> | null>('ProcessVersions', 'editGraph', { versionId: surum.id, format: false, readOnly: false });
    const kilit = yanit?.lockId ?? yanit?.LockId;

    if (!kilit) {
      const kim = (yanit?.lockedBy ?? yanit?.LockedBy) as { caption?: unknown; name?: unknown } | string | undefined;
      const ad = typeof kim === 'object' && kim ? String(kim.caption ?? kim.name ?? 'başka bir kullanıcı') : String(kim ?? 'başka bir kullanıcı');

      throw new AppError(`v${surum.no} sürümü şu an ${ad} tarafından kilitli; işlem yapılmadı.`, 409);
    }

    const graph = yanit?.graph ?? yanit?.Graph;

    return { kilit, graph: typeof graph === 'string' ? graph : null };
  }

  /** Kilidi bırakmayı dener; olmazsa nedenini döner. */
  private async birak(kilit: unknown): Promise<string | null> {
    try {
      await this.rpc.call('Locks', 'release', { id: kilit });

      return null;
    } catch (e) {
      return `Kilit bırakılamadı (${(e as Error).message}); kilit süresi dolunca kendiliğinden kalkar.`;
    }
  }

  /** Düzenleme kopyasını atar (sürüm TestMode'a döner, kilit kalkar) ve gönderim kaydını siler; olmazsa nedenini döner. */
  private async geriAl(surum: Surum): Promise<string | null> {
    try {
      await this.rpc.call('ProcessVersions', 'discardGraph', { versionId: surum.id });
      gonderimSil(this.ortam.ad, surum.id);

      return null;
    } catch (e) {
      return (e as Error).message;
    }
  }

  /** Kilitli okunan düzenleme kopyası, kaydımızdaki içerikle aynı değilse araya başkası girmiştir. */
  private async bizimMi(surum: Surum, g: Gonderim, kilit: unknown, graph: string | null): Promise<void> {
    if (g.saklananSha === null || (graph !== null && ozet(Buffer.from(graph, 'utf8')) === g.saklananSha)) return;

    await this.birak(kilit);
    gonderimSil(this.ortam.ad, surum.id);

    throw new AppError(
      `v${surum.no} sürümünün sunucudaki içeriği, bu aracın son gönderiminden sonra platformda değişmiş (başka biri tasarımcıdan düzenlemiş olabilir). ` +
        'Üzerine yazılmadı, kaydedilmedi, atılmadı. Platformdan durumuna bakın; sürüm yeniden TestMode olduğunda baştan çekip gönderin.',
      409,
    );
  }

  async gonder(surumId: string, dosya: string): Promise<GonderimSonucu> {
    this.acikMi();

    // 1) Hedef sürüm: taze oku ve denetle.
    const { surec, surum } = await this.taze(surumId);

    this.klasorIzinli(surec.klasorYolu);

    if (surum.durum === 'Active') throw new AppError(`v${surum.no} sürümü Active; aktif sürüme yazılmaz. surum_ac ile yeni bir deneme sürümü açıp ona gönderin.`, 403);
    if (surum.durum !== 'TestMode' && surum.durum !== 'Editing') throw new AppError(`v${surum.no} sürümünün durumu ${surum.durum}; yalnızca TestMode sürüme yazılır.`, 403);

    const onceki = this.kayit(surum);

    if (surum.durum === 'Editing' && !onceki) {
      throw new AppError(`v${surum.no} sürümü şu an düzenleniyor ve bu düzenlemeyi başka biri (ya da platformdaki tasarımcı) başlatmış; üzerine yazılmaz.`, 409);
    }

    if (!surum.duzenlenebilir) throw new AppError(`v${surum.no} sürümü düzenlemeye kapalı.`, 403);

    // 2) Dosya.
    const yol = resolve(dosya);

    if (!existsSync(yol)) throw new AppError(`Dosya bulunamadı: ${yol}`, 404);
    if (statSync(yol).size > BOYUT_SINIRI) throw new AppError('Dosya 20 MB sınırını aşıyor.');

    const kunye = kunyeOku(yol);

    if (!kunye) throw new AppError('Bu dosyanın künyesi yok: yalnızca surec_cek, surum_ac ya da surec_olustur ile üretilmiş dosyalar gönderilebilir.', 403);
    if (kunye.ortam.toLowerCase() !== this.ortam.ad.toLowerCase()) throw new AppError(`Bu dosya "${kunye.ortam}" ortamından çekilmiş; "${this.ortam.ad}" ortamına gönderilemez.`, 403);
    if (kunye.surecId.toLowerCase() !== surec.id.toLowerCase()) throw new AppError(`Bu dosya başka bir sürece ait (${kunye.surecAdi}); "${surec.ad}" sürecine gönderilemez.`, 403);

    const tumSurumler = (await this.oku.surumler(surec.id)).surumler;
    const kaynak = tumSurumler.find((s) => s.id.toLowerCase() === kunye.surumId.toLowerCase());

    if (kaynak && kaynak.sonDegisiklik !== kunye.sonDegisiklik) {
      throw new AppError(`v${kaynak.no} sürümü, dosya çekildikten sonra platformda değişmiş (${kaynak.sonDegistiren ?? 'bilinmiyor'}, ${kaynak.sonDegisiklik ?? '—'}). Yeniden çekip değişikliği güncel hale uygulayın.`, 409);
    }

    const xml = readFileSync(yol, 'utf8');
    const iskelet = iskeletCikar(xml);

    if (iskelet.zamanlanmis.length > 0) {
      throw new AppError(`Zamanlanmış görev içeren süreç MCP ile gönderilmez (kaydedilince sunucuda ikinci bir zamanlanmış iş açılır): ${iskelet.zamanlanmis.join('; ')}`, 403);
    }

    if (iskelet.olaylar.length > 0) throw new AppError(`Olay dinleyicisi içeren süreç MCP ile gönderilmez: ${iskelet.olaylar.join('; ')}`, 403);
    if (MASKE.test(xml)) throw new AppError("Dosyada maskeli değer ('***') var; gönderilirse sunucudaki gerçek anahtarın üzerine yazılır. Dosyayı platformdan yeniden çekin.", 403);
    if (DIS_KAYNAK.test(xml)) throw new AppError('Dosyada "Store" işaretli dış form kaynağı var; kaydedilince sunucu o adresten dosya indirip saklar. Bu, MCP ile yapılmaz.', 403);

    this.beklemeDoldu();

    const sha256 = ozet(Buffer.from(xml, 'utf8'));
    const kayitYaz = (saklananSha: string | null): void =>
      gonderimYaz({ ortam: this.ortam.ad, surecId: surec.id, surumId: surum.id, dosya: yol, sha256, saklananSha, zaman: new Date(this.saat()).toISOString() });

    // 3) Kilitle. Sunucu bu çağrıda sürümü Editing yapar; yanıt kaybolsa bile sürümün bizim olduğu bilinsin diye niyet kaydı önce yazılır.
    this.yazmaBasliyor();

    if (!onceki) kayitYaz(null);

    let ilk: { kilit: unknown; graph: string | null };

    try {
      ilk = await this.kilitle(surum);
    } catch (e) {
      // Sürüm Editing olmadıysa niyet kaydı bayat kalmasın.
      if (!onceki && (e instanceof AppError || (await this.taze(surum.id).catch(() => null))?.surum.durum !== 'Editing')) gonderimSil(this.ortam.ad, surum.id);

      throw e;
    }

    if (onceki) await this.bizimMi(surum, onceki, ilk.kilit, ilk.graph);

    // 4) Kaydet (düzenleme kopyasına). Hata olursa geri al.
    try {
      await this.rpc.call('ProcessVersions', 'saveGraph', { versionId: surum.id, graph: xml, keepLocked: true });
    } catch (e) {
      const sorun = await this.geriAl(surum);
      let geriAlma = 'sürüm geri alındı (TestMode), sunucuda değişiklik kalmadı';

      if (sorun !== null) {
        await this.birak(ilk.kilit);
        kayitYaz(null);
        geriAlma = `geri alma da başarısız oldu (${sorun}); sürüm Editing durumunda kalmış olabilir. 15 dakika içinde surec_vazgec ile yeniden deneyin ya da platformdan kontrol edin`;
      }

      this.gunluk('gonder-hata', { surecId: surec.id, surumId: surum.id, hata: (e as Error).message });

      throw new AppError(`Sunucu XML'i kabul etmedi: ${(e as Error).message} — ${geriAlma}.`, e instanceof CodeaseError ? e.status : 502);
    }

    kayitYaz(null);

    // 5-6) Sunucunun sakladığını geri oku, kilidi bırak.
    const notlar: string[] = [];
    let saklanan: string | null = null;
    let kilit: unknown = ilk.kilit;

    try {
      const ikinci = await this.kilitle(surum);

      kilit = ikinci.kilit;
      saklanan = ikinci.graph;
    } catch (e) {
      notlar.push(`Sunucunun sakladığı içerik geri okunamadı (${(e as Error).message}).`);
    }

    const kilitSorunu = await this.birak(kilit);

    if (kilitSorunu) notlar.push(kilitSorunu);

    // 7) Sunucunun sakladığı hali de kurallardan geçir (sunucu eski biçimleri etkin göreve çevirebilir), sonra karşılaştır.
    if (saklanan !== null) {
      let yasak: string[] = [];

      try {
        const s = iskeletCikar(saklanan);

        yasak = [...s.zamanlanmis.map((z) => `zamanlanmış görev: ${z}`), ...s.olaylar.map((o) => `olay dinleyicisi: ${o}`)];
      } catch {
        // okunamayan içerik aşağıda fark olarak raporlanır
      }

      if (yasak.length > 0) {
        const sorun = await this.geriAl(surum);

        throw new AppError(
          `Sunucunun sakladığı içerikte ${yasak.join('; ')}. MCP ile kaydedilmez; ${sorun === null ? 'gönderim geri alındı' : `gönderim geri ALINAMADI (${sorun}), platformdan kontrol edin`}.`,
          403,
        );
      }
    }

    const farklar = saklanan === null ? [] : farklariBul(xml, saklanan);

    // 8) Platformun denetimi (deneme çalıştırması; veritabanına dokunmaz).
    let denetim: Denetim[] = [];

    try {
      denetim = await this.denetle(surec.id, surum.id);
    } catch (e) {
      notlar.push(`Platform denetimi çalıştırılamadı (${(e as Error).message}); kaydetmeden önce yeniden denenecek.`);
    }

    // Gönderilen içerik deneme akışlarında hemen kullanılır; kaydedilemeyecek içerik sunucuda bırakılmaz.
    let geriAlindi = false;

    if (denetim.length > 0) {
      const sorun = await this.geriAl(surum);

      geriAlindi = sorun === null;

      if (sorun !== null) notlar.push(`Denetim kaydı boş olmadığı için gönderim geri alınmak istendi ama alınamadı (${sorun}); surec_vazgec ile yeniden deneyin.`);
    }

    // 9) Kayıt.
    if (!geriAlindi) {
      kayitYaz(saklanan === null ? null : ozet(Buffer.from(saklanan, 'utf8')));

      const sonra = await this.taze(surum.id).catch(() => null);

      if (sonra && kunye.surumId.toLowerCase() === surum.id.toLowerCase()) kunyeYaz(yol, { ...kunye, sonDegisiklik: sonra.surum.sonDegisiklik, durum: sonra.surum.durum });

      notlar.push('Gönderilen içerik kaydedilmeden de bu sürümün deneme akışlarında hemen kullanılır.');

      if (!tumSurumler.some((s) => s.durum === 'Active')) {
        notlar.push('Bu sürecin aktif sürümü yok: platform en son deneme sürümünü geçerli sayar, yeni başlatılan akışlar şu andan itibaren gönderilen içeriği kullanır.');
      }
    }

    this.gunluk('gonder', { surecId: surec.id, surumId: surum.id, surumNo: surum.no, dosya: yol, sha256, fark: farklar.length, denetim: denetim.length, geriAlindi });

    return { farklar, karsilastirildi: saklanan !== null, denetim, geriAlindi, notlar };
  }

  async kaydet(surumId: string): Promise<{ surum: Surum }> {
    this.acikMi();

    const { surec, surum } = await this.taze(surumId);

    this.klasorIzinli(surec.klasorYolu);

    const gonderim = this.kayit(surum);

    if (!gonderim) {
      throw new AppError(`v${surum.no} için bu araçla yapılmış, bekleyen bir gönderim kaydı yok (durum: ${surum.durum}). Önce surec_gonder çalıştırın.`, 409);
    }

    if (gonderim.saklananSha === null) {
      throw new AppError('Son gönderimde sunucunun sakladığı içerik gönderilenle karşılaştırılamadı; neyin kaydedileceği bilinmiyor. Yeniden surec_gonder çalıştırın.', 409);
    }

    if (!existsSync(gonderim.dosya) || ozet(readFileSync(gonderim.dosya)) !== gonderim.sha256) {
      throw new AppError(`Dosya gönderimden sonra değişmiş (${gonderim.dosya}); sunucudaki içerik dosyayla aynı değil. Yeniden surec_gonder çalıştırın.`, 409);
    }

    this.beklemeDoldu();
    this.yazmaBasliyor();

    // Kilidi al ve kilit altında doğrula: kaydedilecek içerik, gönderimde gördüğümüz içerik mi?
    const { kilit, graph } = await this.kilitle(surum);

    await this.bizimMi(surum, gonderim, kilit, graph);

    let denetim: Denetim[];

    try {
      denetim = await this.denetle(surec.id, surum.id);
    } catch (e) {
      await this.birak(kilit);

      throw e;
    }

    if (denetim.length > 0) {
      await this.birak(kilit);

      throw new AppError(
        `Platform denetimi boş değil; kaydedilmedi. Kaydetmek veritabanı şemasını değiştirecek ya da hata verecekti:\n${denetim.map(denetimSatiri).join('\n')}\n` +
          'Şema değişikliği MCP ile yapılmaz; platformdan "Değişiklikleri Uygula" ile insan yapar. Gönderim sunucuda duruyor; surec_vazgec ile geri alın.',
        409,
      );
    }

    const tamam = await this.rpc.call<unknown>('ProcessVersions', 'commitGraph', { versionId: surum.id });

    if (tamam !== true) {
      await this.birak(kilit);
      this.gunluk('kaydet-hata', { surecId: surec.id, surumId: surum.id });

      throw new AppError('Sunucu sürümü kaydetmedi (commitGraph olumsuz döndü). Sürüm Editing durumunda duruyor; surec_gonder ile denetim kaydına yeniden bakın ya da surec_vazgec ile geri alın.', 502);
    }

    gonderimSil(this.ortam.ad, surum.id);
    this.gunluk('kaydet', { surecId: surec.id, surumId: surum.id, surumNo: surum.no, sha256: gonderim.sha256 });

    // Kaydetme oldu; bundan sonraki okuma hatası sonucu "başarısız" göstermemeli.
    const sonra = (await this.taze(surum.id).catch(() => null))?.surum ?? { ...surum, durum: 'TestMode' as const };
    const kunye = kunyeOku(gonderim.dosya);

    if (kunye && kunye.surumId.toLowerCase() === surum.id.toLowerCase()) {
      kunyeYaz(gonderim.dosya, { ...kunye, sonDegisiklik: sonra.sonDegisiklik, durum: sonra.durum, sha256: gonderim.sha256 });
    }

    return { surum: sonra };
  }

  async vazgec(surumId: string): Promise<void> {
    this.acikMi();

    const { surec, surum } = await this.taze(surumId);

    this.klasorIzinli(surec.klasorYolu);

    const gonderim = this.kayit(surum);

    if (!gonderim) {
      throw new AppError(`v${surum.no} için bu araçla yapılmış, bekleyen bir gönderim kaydı yok (durum: ${surum.durum}); geri alınacak bir şey yok.`, 409);
    }

    this.beklemeDoldu();
    this.yazmaBasliyor();

    // Atmadan önce kilit altında bak: atılacak içerik bizim gönderdiğimiz mi?
    const { kilit, graph } = await this.kilitle(surum);

    await this.bizimMi(surum, gonderim, kilit, graph);

    const sorun = await this.geriAl(surum);

    if (sorun !== null) {
      await this.birak(kilit);

      throw new AppError(`Gönderim geri alınamadı: ${sorun}`, 502);
    }

    this.oku.onbellegiTemizle();
    this.gunluk('vazgec', { surecId: surec.id, surumId: surum.id, surumNo: surum.no });
  }

  /**
   * Deneme (TestMode) sürümünü aktif yapar. Platform, sürecin önceki aktif sürümünü arşive alır.
   * Bekleyen gönderim, zamanlanmış görev, olay dinleyicisi ya da boş olmayan denetim kaydı varsa reddeder.
   */
  async aktifYap(surumId: string): Promise<{ surum: Surum; oncekiAktif: Surum | null }> {
    this.acikMi();

    const { surec, surum } = await this.taze(surumId);

    this.klasorIzinli(surec.klasorYolu);

    if (surum.durum === 'Active') throw new AppError(`v${surum.no} sürümü zaten aktif.`, 409);
    // Kaydedilmemiş gönderim varken sürüm Editing'dedir; o da burada reddedilir.
    if (surum.durum !== 'TestMode') throw new AppError(`v${surum.no} sürümünün durumu ${surum.durum}; yalnızca kaydedilmiş deneme (TestMode) sürümü aktif yapılır.`, 403);

    const iskelet = iskeletCikar(await this.oku.xmlOku(surum.id));

    if (iskelet.zamanlanmis.length > 0) throw new AppError(`Zamanlanmış görev içeren süreç MCP ile aktif yapılmaz: ${iskelet.zamanlanmis.join('; ')}`, 403);
    if (iskelet.olaylar.length > 0) throw new AppError(`Olay dinleyicisi içeren süreç MCP ile aktif yapılmaz: ${iskelet.olaylar.join('; ')}`, 403);

    const oncekiAktif = (await this.oku.surumler(surec.id)).surumler.find((s) => s.durum === 'Active' && s.id !== surum.id) ?? null;

    this.beklemeDoldu();
    this.yazmaBasliyor();

    const denetim = await this.denetle(surec.id, surum.id);

    if (denetim.length > 0) {
      throw new AppError(`Platform denetimi boş değil; aktif yapılmadı:\n${denetim.map(denetimSatiri).join('\n')}`, 409);
    }

    await this.rpc.call<unknown>('ProcessVersions', 'changeState', { processId: surec.id, versionId: surum.id, state: 'Active' });

    this.gunluk('aktif-yap', { surecId: surec.id, surumId: surum.id, surumNo: surum.no, oncekiAktifId: oncekiAktif?.id ?? null });

    // Aktif yapma oldu; bundan sonraki okuma hatası sonucu "başarısız" göstermemeli.
    const sonra = (await this.taze(surum.id).catch(() => null))?.surum ?? { ...surum, durum: 'Active' as const };
    const oncekiSonra = oncekiAktif
      ? ((await this.oku.surumler(surec.id).catch(() => null))?.surumler.find((s) => s.id === oncekiAktif.id) ?? oncekiAktif)
      : null;

    return { surum: sonra, oncekiAktif: oncekiSonra };
  }

  /**
   * Aktif ya da deneme (TestMode) sürümünü arşive alır. Platform arayüzü gibi önce denetimi çalıştırır.
   * Editing (bekleyen gönderim ya da başkasının düzenlemesi) ve zaten arşivdeki sürüm reddedilir. Silme yoktur.
   */
  async arsivle(surumId: string): Promise<{ surum: Surum; aktifKalmadi: boolean }> {
    this.acikMi();

    const { surec, surum } = await this.taze(surumId);

    this.klasorIzinli(surec.klasorYolu);

    const oncekiDurum = surum.durum;

    if (surum.durum === 'Archived') throw new AppError(`v${surum.no} sürümü zaten arşivde.`, 409);
    if (surum.durum !== 'Active' && surum.durum !== 'TestMode') {
      throw new AppError(`v${surum.no} sürümünün durumu ${surum.durum}; yalnızca aktif ya da kaydedilmiş deneme (TestMode) sürümü arşive alınır.`, 403);
    }

    this.beklemeDoldu();
    this.yazmaBasliyor();

    const denetim = await this.denetle(surec.id, surum.id);

    if (denetim.length > 0) {
      throw new AppError(`Platform denetimi boş değil; arşive alınmadı:\n${denetim.map(denetimSatiri).join('\n')}`, 409);
    }

    await this.rpc.call<unknown>('ProcessVersions', 'changeState', { processId: surec.id, versionId: surum.id, state: 'Archived' });

    this.gunluk('arsivle', { surecId: surec.id, surumId: surum.id, surumNo: surum.no, oncekiDurum });

    // Arşivleme oldu; bundan sonraki okuma hatası sonucu "başarısız" göstermemeli.
    const sonra = (await this.taze(surum.id).catch(() => null))?.surum ?? { ...surum, durum: 'Archived' as const };
    const kalan = await this.oku.surumler(surec.id).catch(() => null);

    return { surum: sonra, aktifKalmadi: oncekiDurum === 'Active' && !!kalan && !kalan.surumler.some((s) => s.durum === 'Active') };
  }

  /**
   * Aktif ya da arşivdeki sürümü deneme (TestMode) durumuna alır. Platform arayüzü gibi önce denetimi çalıştırır.
   * Editing ve zaten TestMode olan sürüm reddedilir.
   */
  async denemeyeAl(surumId: string): Promise<{ surum: Surum }> {
    this.acikMi();

    const { surec, surum } = await this.taze(surumId);

    this.klasorIzinli(surec.klasorYolu);

    const oncekiDurum = surum.durum;

    if (surum.durum === 'TestMode') throw new AppError(`v${surum.no} sürümü zaten deneme (TestMode) durumunda.`, 409);
    if (surum.durum !== 'Active' && surum.durum !== 'Archived') {
      throw new AppError(`v${surum.no} sürümünün durumu ${surum.durum}; yalnızca aktif ya da arşivdeki sürüm deneme durumuna alınır.`, 403);
    }

    this.beklemeDoldu();
    this.yazmaBasliyor();

    const denetim = await this.denetle(surec.id, surum.id);

    if (denetim.length > 0) {
      throw new AppError(`Platform denetimi boş değil; deneme durumuna alınmadı:\n${denetim.map(denetimSatiri).join('\n')}`, 409);
    }

    await this.rpc.call<unknown>('ProcessVersions', 'changeState', { processId: surec.id, versionId: surum.id, state: 'TestMode' });

    this.gunluk('deneme-yap', { surecId: surec.id, surumId: surum.id, surumNo: surum.no, oncekiDurum });

    // Durum değişti; bundan sonraki okuma hatası sonucu "başarısız" göstermemeli.
    const sonra = (await this.taze(surum.id).catch(() => null))?.surum ?? { ...surum, durum: 'TestMode' as const };

    return { surum: sonra };
  }

  /**
   * Bir süreçte yeni iş başlatır (platformdaki "başlat" bağlantısıyla aynı çağrı). Başlatılabilir adımlar klasörün
   * başlatma listesinden (getProcessStartInfo) alınır; birden çok varsa adım adı ister. Form verisi gönderilmez.
   */
  async isBaslat(surecId: string, adim?: string): Promise<{ surec: Surec; adim: string; surumId: string; deneme: boolean; isId: string }> {
    this.acikMi();

    const { surec } = await this.oku.surumler(surecId);

    this.klasorIzinli(surec.klasorYolu);

    const liste = await this.rpc.call<unknown>('Domain', 'getProcessStartInfo', { folderId: surec.klasorId });
    const adimlar = (Array.isArray(liste) ? liste : [])
      .map((h) => (h ?? {}) as Record<string, unknown>)
      .filter((h) => String(h.processId ?? '').toLowerCase() === surec.id.toLowerCase())
      .map((h) => ({ id: String(h.taskId ?? ''), ad: String(h.taskName ?? ''), surumId: String(h.versionId ?? ''), deneme: h.testMode === true }));

    if (adimlar.length === 0) {
      throw new AppError(`"${surec.ad}" sürecinde başlatılabilecek adım yok (geçerli sürüm yok ya da başlatıcı adımın formu yok).`, 404);
    }

    const aranan = adim?.trim().toLowerCase();
    const secilen = aranan ? adimlar.filter((a) => a.ad.toLowerCase() === aranan || a.id.toLowerCase() === aranan) : adimlar;

    if (secilen.length !== 1) {
      throw new AppError(
        `${aranan ? `"${adim}" adlı başlatıcı adım bulunamadı` : 'Birden çok başlatıcı adım var; adim verin'}. Başlatılabilir adımlar: ${adimlar.map((a) => a.ad).join(', ')}.`,
        400,
      );
    }

    const hedef = secilen[0];

    this.beklemeDoldu();
    this.yazmaBasliyor();

    const isId = await this.rpc.call<unknown>('Domain', 'initiateByProcess', { process: surec.id, task: hedef.id, version: hedef.surumId });

    if (typeof isId !== 'string' || isId === '') throw new AppError('Sunucu iş Id\'si döndürmedi; işin başlayıp başlamadığını platformdan kontrol edin.', 502);

    this.gunluk('is-baslat', { surecId: surec.id, surumId: hedef.surumId, adim: hedef.ad, isId });

    return { surec, adim: hedef.ad, surumId: hedef.surumId, deneme: hedef.deneme, isId };
  }

  /**
   * Bir işin formuna alan değerlerini yazar ve seçilen aksiyonu çalıştırır (platformdaki aksiyon düğmesiyle aynı çağrı).
   * Alanlar kök elemana göre yol olarak verilir ("Description", "Satirlar/Satir/Tutar"); yalnızca formda olan eleman yazılır, yeni eleman açılmaz.
   */
  async isAksiyon(
    isId: string,
    aksiyon: string,
    alanlar: Record<string, string> = {},
    yorum?: string,
  ): Promise<{ surec: Surec; is: string; aksiyon: string; sonrakiIsSayisi: number | null }> {
    this.acikMi();
    this.beklemeDoldu();

    const info = (await this.rpc.call<Record<string, unknown> | null>('WorkItems', 'getRenderInfo', { workItemId: isId })) ?? {};
    const kilit = info.lockId ?? null;
    const birak = async (): Promise<void> => {
      if (kilit) await this.rpc.call('Locks', 'release', { id: kilit }).catch(() => undefined);
    };

    let hazir: { surec: Surec; isAdi: string; aksiyonId: string; aksiyonAdi: string; xml: string };

    try {
      hazir = await this.isHazirla(info, aksiyon, alanlar, yorum);
    } catch (e) {
      await birak();

      throw e;
    }

    this.yazmaBasliyor();

    const sonuc = await this.rpc.call<unknown>('WorkItems', 'commit', {
      commitInfo: { lockId: kilit ?? undefined, workItemId: isId, selectedActionId: hazir.aksiyonId, data: hazir.xml, comments: yorum ?? '' },
    });

    this.gunluk('is-aksiyon', { surecId: hazir.surec.id, isId, aksiyon: hazir.aksiyonAdi, alanlar: Object.keys(alanlar) });

    return { surec: hazir.surec, is: hazir.isAdi, aksiyon: hazir.aksiyonAdi, sonrakiIsSayisi: Array.isArray(sonuc) ? sonuc.length : null };
  }

  private async isHazirla(
    info: Record<string, unknown>,
    aksiyon: string,
    alanlar: Record<string, string>,
    yorum?: string,
  ): Promise<{ surec: Surec; isAdi: string; aksiyonId: string; aksiyonAdi: string; xml: string }> {
    const surumId = String(info.processVersionId ?? '');

    if (!surumId) throw new AppError('İş bulunamadı ya da sunucu işin sürecini döndürmedi.', 404);

    const { surec } = await this.taze(surumId);

    this.klasorIzinli(surec.klasorYolu);

    const isBilgisi = (info.workItem ?? {}) as Record<string, unknown>;
    const isAdi = String(isBilgisi.caption ?? isBilgisi.name ?? '');

    if (info.isReadOnly === true) throw new AppError(`"${isAdi}" işi bu kullanıcı için salt okunur; aksiyon alınamaz.`, 403);

    const aksiyonlar = (Array.isArray(info.actions) ? info.actions : []).map((a) => (a ?? {}) as Record<string, unknown>);
    const aranan = aksiyon.trim().toLowerCase();
    const secilen = aksiyonlar.find((a) => String(a.name ?? '').toLowerCase() === aranan || String(a.id ?? '').toLowerCase() === aranan);

    if (!secilen) {
      throw new AppError(`"${aksiyon}" aksiyonu yok. Bu işin aksiyonları: ${aksiyonlar.map((a) => String(a.name ?? '')).join(', ') || '(yok)'}.`, 400);
    }

    if (secilen.requireComment === true && !yorum?.trim()) throw new AppError(`"${String(secilen.name)}" aksiyonu yorum ister; yorum verin.`, 400);

    const icerik = String(((info.data ?? {}) as Record<string, unknown>).contents ?? '');
    const belge = new DOMParser().parseFromString(icerik, 'text/xml');
    const kokAdi = String(info.dataRoot ?? '');
    const formKoku = belge.documentElement;
    const veriKoku = formKoku && kokAdi ? altEleman(formKoku, kokAdi) : null;

    if (!veriKoku) throw new AppError(`İşin verisinde "${kokAdi || '(kök yok)'}" kök elemanı bulunamadı.`, 502);

    for (const [yol, deger] of Object.entries(alanlar)) {
      let el: XElement | null = veriKoku;

      for (const parca of yol.split('/').map((p) => p.trim()).filter(Boolean)) {
        el = el ? altEleman(el, parca) : null;
      }

      if (!el || el === veriKoku) throw new AppError(`"${yol}" alanı işin verisinde yok; yalnızca formda olan alanlar yazılır.`, 400);

      while (el.firstChild) el.removeChild(el.firstChild);
      el.appendChild(belge.createTextNode(deger));
    }

    return { surec, isAdi, aksiyonId: String(secilen.id), aksiyonAdi: String(secilen.name), xml: new XMLSerializer().serializeToString(belge) };
  }
}

function altEleman(ust: XElement, ad: string): XElement | null {
  for (let n = ust.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 1 && (n as XElement).nodeName === ad) return n as XElement;
  }

  return null;
}
