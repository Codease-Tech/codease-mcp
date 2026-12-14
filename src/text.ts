import { AppError } from './errors.ts';

const TR_FOLD: Record<string, string> = { İ: 'i', I: 'i', ı: 'i', Ş: 's', ş: 's', Ğ: 'g', ğ: 'g', Ü: 'u', ü: 'u', Ö: 'o', ö: 'o', Ç: 'c', ç: 'c' };

/** Comparison key that ignores case, Turkish letters and diacritics (no abbreviation; may be empty). */
export const plain = (text: string): string =>
  text
    .replace(/[İIıŞşĞğÜüÖöÇç]/g, (ch) => TR_FOLD[ch])
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Key of a user-given search text; rejected if it has no letter or digit, so that it does not match everything. */
export function searchKey(text: string, field: string): string {
  const key = plain(text);

  if (!key) throw new AppError(`${field} must contain at least one letter or digit: "${text}"`);

  return key;
}

/** A folder path ("Parent / Child") simplified segment by segment; segments are joined with " / ". */
export const pathKey = (path: string): string =>
  path
    .split('/')
    .map(plain)
    .filter(Boolean)
    .join(' / ');
