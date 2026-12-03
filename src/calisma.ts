import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { kokDizin, type Ortam } from './ayar.ts';
import type { Durum, Surec, Surum } from './codease/platform.ts';
import { AppError } from './hatalar.ts';

/** Çekilen dosyanın nereden, ne zaman ve hangi içerikle geldiği. Aşama 2'de gönderim bu künyeye bakar. */
export interface Kunye {
  ortam: string;
  adres: string;
  surecId: string;
  surecAdi: string;
  surumId: string;
  surumNo: string;
  durum: Durum;
  sonDegisiklik: string | null;
  cekilmeZamani: string;
  sha256: string;
}

const TR: Record<string, string> = { İ: 'i', I: 'i', ı: 'i', Ş: 's', ş: 's', Ğ: 'g', ğ: 'g', Ü: 'u', ü: 'u', Ö: 'o', ö: 'o', Ç: 'c', ç: 'c' };

/** Süreç adından dosya sistemi için güvenli, küçük harfli, ASCII klasör adı. */
export function guvenliAd(ad: string): string {
  const sade = ad
    .replace(/[İIıŞşĞğÜüÖöÇç]/g, (h) => TR[h])
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');

  return sade || 'surec';
}

const kisaId = (id: string): string => id.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || '0';

const guvenliNo = (no: string): string => no.replace(/[^0-9A-Za-z.]/g, '').replace(/\.{2,}/g, '.').replace(/^\.+|\.+$/g, '') || '0';

export const ozet = (icerik: string | Buffer): string => createHash('sha256').update(icerik).digest('hex');

const iki = (n: number): string => String(n).padStart(2, '0');

const damga = (t: Date): string =>
  `${t.getFullYear()}${iki(t.getMonth() + 1)}${iki(t.getDate())}-${iki(t.getHours())}${iki(t.getMinutes())}${iki(t.getSeconds())}`;

const kunyeYolu = (dosya: string): string => dosya.replace(/\.xml$/i, '') + '.kunye.json';

function gitDeposundaMi(dizin: string): string | null {
  let d = resolve(dizin);

  for (;;) {
    if (existsSync(join(d, '.git'))) return d;

    const ust = dirname(d);

    if (ust === d) return null;

    d = ust;
  }
}

export function kunyeOku(dosya: string): Kunye | null {
  const yol = kunyeYolu(dosya);

  if (!existsSync(yol)) return null;

  try {
    const veri = JSON.parse(readFileSync(yol, 'utf8')) as Kunye;

    return veri && typeof veri === 'object' && typeof veri.sha256 === 'string' && typeof veri.surumId === 'string' ? veri : null;
  } catch {
    return null;
  }
}

/** Dosya, künyesindeki özetle birebir aynı mı? (Çekildiğinden beri elle değişmemiş.) */
function degismemis(dosya: string): boolean {
  const kunye = kunyeOku(dosya);

  return kunye !== null && kunye.sha256 === ozet(readFileSync(dosya));
}

/**
 * Çekilen XML'i çalışma klasörüne yazar:
 *   <kök>/calisma/<ortam>/<süreç adı>-<süreç Id 8>/v<sürüm no>-<sürüm Id 8>.xml  (+ aynı adla .kunye.json)
 * Yerelde düzenlenmiş dosyanın üzerine yazmaz; yeni çekimi zaman damgalı ayrı dosyaya koyar.
 * Çekilen dosyalar gerçek anahtar içerebileceğinden hedef bir git deposunun içindeyse reddeder.
 */
export function dosyaKaydet(ortam: Ortam, surec: Surec, surum: Surum, xml: string, simdi: Date = new Date()): { dosya: string; kunyeDosyasi: string; not: string | null } {
  const dizin = join(kokDizin(), 'calisma', guvenliAd(ortam.ad), `${guvenliAd(surec.ad)}-${kisaId(surec.id)}`);
  const depo = gitDeposundaMi(dizin);

  if (depo) {
    throw new AppError(
      `Çalışma klasörü bir git deposunun içinde (${depo}). Çekilen süreçler gerçek anahtar içerebilir; CODEASE_MCP_HOME'u depo dışında bir dizine alın.`,
    );
  }

  const taban = `v${guvenliNo(surum.no)}-${kisaId(surum.id)}`;
  const asil = join(dizin, `${taban}.xml`);
  let dosya = asil;
  let not: string | null = null;

  if (existsSync(asil) && !degismemis(asil)) {
    let sira = 0;

    do {
      dosya = join(dizin, `${taban}-${damga(simdi)}${sira ? `-${sira}` : ''}.xml`);
      sira++;
    } while (existsSync(dosya));

    not = `Yerelde düzenlenmiş dosyaya dokunulmadı: ${asil}. Sunucudaki güncel içerik ayrı dosyaya yazıldı.`;
  }

  mkdirSync(dizin, { recursive: true, mode: 0o700 });
  writeFileSync(dosya, xml, { encoding: 'utf8', mode: 0o600 });

  const kunye: Kunye = {
    ortam: ortam.ad,
    adres: ortam.adres,
    surecId: surec.id,
    surecAdi: surec.ad,
    surumId: surum.id,
    surumNo: surum.no,
    durum: surum.durum,
    sonDegisiklik: surum.sonDegisiklik,
    cekilmeZamani: simdi.toISOString(),
    sha256: ozet(Buffer.from(xml, 'utf8')),
  };
  const kunyeDosyasi = kunyeYolu(dosya);

  writeFileSync(kunyeDosyasi, JSON.stringify(kunye, null, 2), { encoding: 'utf8', mode: 0o600 });

  return { dosya, kunyeDosyasi, not };
}

/** Künyeyi günceller (ör. kaydetmeden sonra sunucudaki yeni tarih). */
export function kunyeYaz(dosya: string, kunye: Kunye): void {
  writeFileSync(kunyeYolu(dosya), JSON.stringify(kunye, null, 2), { encoding: 'utf8', mode: 0o600 });
}
