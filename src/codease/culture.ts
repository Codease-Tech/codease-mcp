import type { CookieJar } from './cookies.ts';

/**
 * CodEase keeps the user's culture in the `cultPref` cookie (e.g. "tr-TR") and localises server responses (process and action names,
 * form captions, validation messages) by it. Without the cookie it answers in the default culture (English).
 * On password login the server sets the cookie itself; with SSO the embedding page reports it.
 */
export const CULTURE_COOKIE = 'cultPref';

/** Returns the value if it is a valid culture name ("tr", "tr-TR", "sr-Latn-RS"), otherwise null: the value is written into a request header. */
export function cultureOf(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim() : '';

  return /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/.test(text) ? text : null;
}

/** The culture from the cookies collected during the login chain. */
export const cultureFromJar = (jar: CookieJar): string | null => cultureOf(jar.get(CULTURE_COOKIE));

/** The culture from a cookie string "name=value; name2=value2" (when the SSO proof arrives as a whole cookie header). */
export function cultureFromCookieHeader(header: string): string | null {
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');

    if (eq > 0 && part.slice(0, eq).trim() === CULTURE_COOKIE) return cultureOf(part.slice(eq + 1));
  }

  return null;
}

/** The language of a culture ("tr-TR" → "tr"). */
export const languageOf = (culture: string): string => culture.split('-')[0].toLowerCase();
