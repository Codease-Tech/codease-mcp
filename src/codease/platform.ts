import { ortamBul, tokenOku } from '../ayar.ts';
import { AppError, CodeaseError } from '../hatalar.ts';
import { RpcClient, type RpcTransport } from './rpc.ts';
import { SaltOkunurRpc } from './salt-okunur.ts';

export type Durum = 'Active' | 'TestMode' | 'Editing' | 'Archived' | 'Bilinmiyor';

export interface Klasor {
  id: string;
  ad: string;
  /** "Üst / Alt" */
  yol: string;
}

export interface Surec {
  id: string;
  ad: string;
  klasorId: string;
  klasorYolu: string;
}

export interface Surum {
  id: string;
  surecId: string;
  no: string;
  durum: Durum;
  aciklama: string;
  duzenlenebilir: boolean;
  sonDegisiklik: string | null;
  sonDegistiren: string | null;
}

/** ProcessVersionState (Src/CodEase.Workflow/Business/ProcessVersionState.cs). */
const DURUMLAR: Record<string, Durum> = { '0': 'Active', '1': 'TestMode', '2': 'Editing', '9': 'Archived' };
const DURUM_ADLARI: readonly Durum[] = ['Active', 'TestMode', 'Editing', 'Archived'];

const ONBELLEK_MS = 30_000;

const girisKomutu = (ortam: string): string => `npm run giris -- ${ortam}`;

function durumOf(deger: unknown): Durum {
  if (typeof deger === 'number') return DURUMLAR[String(deger)] ?? 'Bilinmiyor';

  if (typeof deger === 'string') {
    return DURUMLAR[deger] ?? DURUM_ADLARI.find((d) => d.toLowerCase() === deger.toLowerCase()) ?? 'Bilinmiyor';
  }

  return 'Bilinmiyor';
}

function surumNo(deger: unknown): string {
  if (deger && typeof deger === 'object') {
    const n = deger as { major?: unknown; minor?: unknown; revision?: unknown };

    return [n.major ?? 0, n.minor ?? 0, n.revision ?? 0].join('.');
  }

  return deger === null || deger === undefined ? '' : String(deger);
}

function kimlikAdi(deger: unknown): string | null {
  if (deger === null || deger === undefined || deger === '') return null;

  if (typeof deger === 'object') {
    const k = deger as { caption?: unknown; name?: unknown; id?: unknown };
    const ad = k.caption ?? k.name ?? k.id;

    return ad === null || ad === undefined ? null : String(ad);
  }

  return String(deger);
}

const metin = (deger: unknown): string => (deger === null || deger === undefined ? '' : String(deger));

interface HamKlasor {
  id: unknown;
  name: unknown;
  folders?: HamKlasor[] | null;
}

/** Bir ortamdaki süreçleri okur. Yazan hiçbir çağrı içermez; alttaki taşıyıcı ayrıca reddeder. */
export class Platform {
  private readonly onbellek = new Map<string, { zaman: number; soz: Promise<unknown> }>();

  constructor(
    private readonly rpc: RpcTransport,
    private readonly ortamAdi: string,
    private readonly saat: () => number = Date.now,
  ) {}

  /** Yazma işlemlerinden önce ve sonra çağrılır: sonraki okumalar sunucudan gelir. */
  onbellegiTemizle(): void {
    this.onbellek.clear();
  }

  /** Önbellek sözü (Promise) tutar: aynı anda gelen aynı istekler tek çağrıya iner; hata önbelleğe alınmaz. */
  private cagir<T>(service: string, method: string, params: Record<string, unknown>, onbellekle: boolean): Promise<T> {
    if (!onbellekle) return this.gonder<T>(service, method, params);

    const anahtar = `${service}/${method}:${JSON.stringify(params)}`;
    const kayitli = this.onbellek.get(anahtar);

    if (kayitli && this.saat() - kayitli.zaman < ONBELLEK_MS) return kayitli.soz as Promise<T>;

    const soz = this.gonder<T>(service, method, params);

    this.onbellek.set(anahtar, { zaman: this.saat(), soz });
    soz.catch(() => {
      if (this.onbellek.get(anahtar)?.soz === soz) this.onbellek.delete(anahtar);
    });

    return soz;
  }

  private async gonder<T>(service: string, method: string, params: Record<string, unknown>): Promise<T> {
    try {
      return await this.rpc.call<T>(service, method, params);
    } catch (e) {
      if (e instanceof CodeaseError && e.httpStatus === 401) {
        throw new AppError(`"${this.ortamAdi}" oturumu geçersiz ya da süresi dolmuş. Terminalde şunu çalıştırın: ${girisKomutu(this.ortamAdi)}`, 401);
      }

      throw e;
    }
  }

  async klasorler(): Promise<Klasor[]> {
    const agac = await this.cagir<{ folders?: HamKlasor[] | null } | null>(
      'Folders',
      'getFolderTree',
      { parentId: null, recursive: true, hideHomePage: true },
      true,
    );
    const sonuc: Klasor[] = [];

    const gez = (liste: HamKlasor[] | null | undefined, ust: string): void => {
      for (const k of liste ?? []) {
        const yol = ust ? `${ust} / ${metin(k.name)}` : metin(k.name);

        sonuc.push({ id: metin(k.id), ad: metin(k.name), yol });
        gez(k.folders, yol);
      }
    };

    gez(agac?.folders, '');

    return sonuc;
  }

  async surecler(klasorId?: string): Promise<Surec[]> {
    const klasorler = await this.klasorler();
    const secilen = klasorId ? klasorler.filter((k) => k.id.toLowerCase() === klasorId.toLowerCase()) : klasorler;

    if (klasorId && secilen.length === 0) throw new AppError(`Klasör bulunamadı: ${klasorId}`, 404);

    const sonuc: Surec[] = [];

    for (const klasor of secilen) {
      const liste = await this.cagir<Array<{ id: unknown; name: unknown }> | null>('Folders', 'listProcesses', { folderId: klasor.id }, true);

      for (const s of liste ?? []) sonuc.push({ id: metin(s.id), ad: metin(s.name), klasorId: klasor.id, klasorYolu: klasor.yol });
    }

    return sonuc;
  }

  async surumler(surecId: string): Promise<{ surec: Surec; surumler: Surum[] }> {
    const ham = await this.cagir<{ id: unknown; name: unknown; folderId: unknown; versions?: Array<Record<string, unknown>> | null } | null>(
      'Processes',
      'get',
      { id: surecId },
      true,
    );

    if (!ham) throw new AppError(`Süreç bulunamadı: ${surecId}`, 404);

    const klasorId = metin(ham.folderId);
    const klasor = (await this.klasorler()).find((k) => k.id.toLowerCase() === klasorId.toLowerCase());

    return {
      surec: { id: metin(ham.id), ad: metin(ham.name), klasorId, klasorYolu: klasor?.yol ?? '' },
      surumler: (ham.versions ?? []).filter((v) => v !== null && typeof v === 'object').map((v) => ({
        id: metin(v.id),
        surecId: metin(v.processId) || metin(ham.id),
        no: surumNo(v.number),
        durum: durumOf(v.state),
        aciklama: metin(v.description),
        duzenlenebilir: v.editAllowed !== false,
        sonDegisiklik: v.lastUpdateDate ? metin(v.lastUpdateDate) : null,
        sonDegistiren: kimlikAdi(v.lastUpdatedBy),
      })),
    };
  }

  /** Sürüm Id'sinden sürecini ve sürüm bilgisini bulur (ProcessVersions.get → Processes.get). */
  async surumBul(surumId: string): Promise<{ surec: Surec; surum: Surum }> {
    const ham = await this.cagir<{ processId?: unknown } | null>('ProcessVersions', 'get', { id: surumId }, true);

    if (!ham || !ham.processId) throw new AppError(`Sürüm bulunamadı: ${surumId}`, 404);

    const { surec, surumler } = await this.surumler(metin(ham.processId));
    const surum = surumler.find((s) => s.id.toLowerCase() === surumId.toLowerCase());

    if (!surum) throw new AppError(`Sürüm bulunamadı: ${surumId} ("${surec.ad}" sürecinin sürümleri arasında yok).`, 404);

    return { surec, surum };
  }

  /**
   * Sürümün kayıtlı XML'i. `readOnly: true` ile kilit alınmaz, sürümün durumu değişmez
   * (ProcessVersionManager.EditGraph). Sunucu yine de yazma yetkisi ve EditAllowed ister.
   */
  async xmlOku(surumId: string): Promise<string> {
    let yanit: { graph?: unknown; Graph?: unknown } | null;

    try {
      yanit = await this.cagir<{ graph?: unknown; Graph?: unknown } | null>(
        'ProcessVersions',
        'editGraph',
        { versionId: surumId, format: true, readOnly: true },
        false,
      );
    } catch (e) {
      if (e instanceof CodeaseError) {
        throw new AppError(
          `${e.message} — Not: süreci okumak için de bu süreçte yazma yetkiniz olmalı ve sürüm düzenlemeye açık olmalıdır.`,
          e.status,
        );
      }

      throw e;
    }

    const xml = yanit?.graph ?? yanit?.Graph;

    if (typeof xml !== 'string' || !xml.trim()) throw new AppError(`Sunucu ${surumId} sürümü için boş içerik döndürdü.`, 502);

    return xml;
  }
}

/** Ortam adı → saklanan token'la, salt okunur kapıdan geçen Platform. Kendiliğinden giriş denemez. */
export function platformAc(ortamAdi: string, fetchImpl?: typeof fetch): Platform {
  const ortam = ortamBul(ortamAdi);
  const token = tokenOku(ortam.ad);

  if (!token) throw new AppError(`"${ortam.ad}" için giriş yapılmamış. Terminalde şunu çalıştırın: ${girisKomutu(ortam.ad)}`, 401);

  const istemci = new RpcClient({ baseUrl: ortam.adres, token, ...(fetchImpl ? { fetchImpl } : {}) });

  return new Platform(new SaltOkunurRpc(istemci), ortam.ad);
}
