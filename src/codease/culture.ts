import type { CookieJar } from './cookies.ts';

/**
 * CodEase kullanıcının kültürünü `cultPref` çerezinde tutar (ör. "tr-TR"); sunucu yanıtlarını (süreç ve eylem adları, form
 * başlıkları, doğrulama iletileri) bu çereze göre yerelleştirir. Çerez gelmezse varsayılan kültürle (İngilizce) yanıt verir.
 * Şifreyle girişte sunucu çerezi kendisi yazar; SSO'da gömen sayfa bildirir.
 */
export const CULTURE_COOKIE = 'cultPref';

/** Geçerli bir kültür adıysa ("tr", "tr-TR", "sr-Latn-RS") onu, değilse null döndürür: değer istek başlığına yazılır. */
export function cultureOf(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim() : '';

  return /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/.test(text) ? text : null;
}

/** Giriş zincirinde toplanan çerezlerden kültür. */
export const cultureFromJar = (jar: CookieJar): string | null => cultureOf(jar.get(CULTURE_COOKIE));

/** "ad=değer; ad2=değer2" biçimindeki çerez metninden kültür (SSO kanıtı bütün çerez başlığı olarak gelirse). */
export function cultureFromCookieHeader(header: string): string | null {
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');

    if (eq > 0 && part.slice(0, eq).trim() === CULTURE_COOKIE) return cultureOf(part.slice(eq + 1));
  }

  return null;
}

/** Kültürün dili ("tr-TR" → "tr"). */
export const languageOf = (culture: string): string => culture.split('-')[0].toLowerCase();
