import { AppError } from './hatalar.ts';

const TR: Record<string, string> = { İ: 'i', I: 'i', ı: 'i', Ş: 's', ş: 's', Ğ: 'g', ğ: 'g', Ü: 'u', ü: 'u', Ö: 'o', ö: 'o', Ç: 'c', ç: 'c' };

/** Büyük/küçük harf ve Türkçe harf farkını yok sayan karşılaştırma anahtarı (kısaltma yok; boş dönebilir). */
export const sade = (metin: string): string =>
  metin
    .replace(/[İIıŞşĞğÜüÖöÇç]/g, (h) => TR[h])
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Kullanıcının verdiği arama metninin anahtarı; harf ya da rakam içermiyorsa her şeyle eşleşmesin diye reddedilir. */
export function aramaAnahtari(metin: string, alan: string): string {
  const anahtar = sade(metin);

  if (!anahtar) throw new AppError(`${alan} en az bir harf ya da rakam içermeli: "${metin}"`);

  return anahtar;
}

/** Klasör yolunun ("Üst / Alt") bölüm bölüm sadeleştirilmiş hali; bölümler " / " ile ayrılır. */
export const yolAnahtari = (yol: string): string =>
  yol
    .split('/')
    .map(sade)
    .filter(Boolean)
    .join(' / ');
