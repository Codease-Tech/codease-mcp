import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AppError } from './hatalar.ts';

export interface Ortam {
  ad: string;
  /** Site kökü, sonunda "/" ile (ör. "https://ornek.codease.io/"). */
  adres: string;
  kullanici?: string;
  /** Yazmaya açık klasörler (ad ya da "Üst / Alt" yolu). Boşsa bu ortamda yazma kapalıdır. */
  yazmaKlasorleri: string[];
}

/** Ayar, token ve çalışma dosyalarının kökü. Testlerde CODEASE_MCP_HOME ile değiştirilir. */
export function kokDizin(): string {
  return process.env.CODEASE_MCP_HOME || join(homedir(), '.codease-mcp');
}

const ortamDosyasi = (): string => join(kokDizin(), 'ortamlar.json');
const tokenDosyasi = (): string => join(kokDizin(), 'tokenlar.json');

const ORNEK = '{ "ortamlar": { "ornek": { "adres": "https://ornek.codease.io/", "kullanici": "ad.soyad" } } }';

function adresDuzelt(ad: string, ham: unknown): string {
  if (typeof ham !== 'string' || !ham.trim()) throw new AppError(`"${ad}" ortamının adres alanı boş (${ortamDosyasi()}).`);

  let url: URL;

  try {
    url = new URL(ham.trim());
  } catch {
    throw new AppError(`"${ad}" ortamının adresi geçerli bir adres değil: ${ham}`);
  }

  const yerel = url.hostname === 'localhost' || url.hostname === '127.0.0.1';

  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && yerel)) {
    throw new AppError(`"${ad}" ortamının adresi https:// ile başlamalı: ${ham}`);
  }

  if (url.username || url.password || url.search || url.hash) {
    throw new AppError(`"${ad}" ortamının adresi yalnızca site adresi olmalı (kullanıcı, parola ya da sorgu içeremez).`);
  }

  // RPC tabanı site köküdür: <kök>rpc/<Servis>/<metot>. "/app/" altı 401 döner.
  if (url.pathname !== '/' && url.pathname !== '') {
    throw new AppError(`"${ad}" ortamının adresi site kökü olmalı ("${url.origin}/"), "${url.pathname}" yolu olmadan.`);
  }

  return `${url.origin}/`;
}

export function ortamlariOku(): Ortam[] {
  const dosya = ortamDosyasi();

  if (!existsSync(dosya)) return [];

  let veri: unknown;

  try {
    veri = JSON.parse(readFileSync(dosya, 'utf8'));
  } catch (e) {
    throw new AppError(`${dosya} okunamadı: geçerli JSON değil (${(e as Error).message}). Örnek: ${ORNEK}`);
  }

  const ortamlar = (veri as { ortamlar?: unknown } | null)?.ortamlar;

  if (!ortamlar || typeof ortamlar !== 'object' || Array.isArray(ortamlar)) {
    throw new AppError(`${dosya} içinde "ortamlar" nesnesi yok. Örnek: ${ORNEK}`);
  }

  return Object.entries(ortamlar as Record<string, { adres?: unknown; kullanici?: unknown; yazmaKlasorleri?: unknown } | null>).map(([ad, o]) => {
    const klasorler = o?.yazmaKlasorleri ?? [];

    if (!Array.isArray(klasorler) || klasorler.some((k) => typeof k !== 'string')) {
      throw new AppError(`"${ad}" ortamının yazmaKlasorleri alanı klasör adlarından oluşan bir liste olmalı (${dosya}).`);
    }

    return {
      ad,
      adres: adresDuzelt(ad, o?.adres),
      ...(typeof o?.kullanici === 'string' && o.kullanici ? { kullanici: o.kullanici } : {}),
      yazmaKlasorleri: (klasorler as string[]).map((k) => k.trim()).filter(Boolean),
    };
  });
}

export function ortamBul(ad: string): Ortam {
  const ortamlar = ortamlariOku();

  if (ortamlar.length === 0) {
    throw new AppError(`Tanımlı ortam yok. ${ortamDosyasi()} dosyasını oluşturun. Örnek: ${ORNEK}`);
  }

  const aranan = ad.trim().toLowerCase();
  const bulunan = ortamlar.find((o) => o.ad.toLowerCase() === aranan);

  if (!bulunan) throw new AppError(`"${ad}" adında ortam yok. Tanımlı ortamlar: ${ortamlar.map((o) => o.ad).join(', ')}`);

  return bulunan;
}

function tokenlar(): Record<string, string> {
  const dosya = tokenDosyasi();

  if (!existsSync(dosya)) return {};

  try {
    const veri = JSON.parse(readFileSync(dosya, 'utf8')) as unknown;

    return veri && typeof veri === 'object' && !Array.isArray(veri) ? (veri as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function tokenlariYaz(veri: Record<string, string>): void {
  mkdirSync(kokDizin(), { recursive: true, mode: 0o700 });

  const dosya = tokenDosyasi();

  writeFileSync(dosya, JSON.stringify(veri, null, 2), { mode: 0o600 });
  chmodSync(dosya, 0o600);
}

export function tokenOku(ortam: string): string | null {
  const token = tokenlar()[ortam.trim().toLowerCase()];

  return typeof token === 'string' && token ? token : null;
}

export function tokenYaz(ortam: string, token: string): void {
  tokenlariYaz({ ...tokenlar(), [ortam.trim().toLowerCase()]: token });
}

export function tokenSil(ortam: string): void {
  const veri = tokenlar();

  delete veri[ortam.trim().toLowerCase()];
  tokenlariYaz(veri);
}
