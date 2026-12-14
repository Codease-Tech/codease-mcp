import { de } from './de.ts';
import { en, type MessageKey, type Messages } from './en.ts';
import { fi } from './fi.ts';
import { tr } from './tr.ts';

export type { MessageKey, Messages };

/** Supported UI languages. English is the source of truth and the fallback. */
export const LOCALES = ['en', 'tr', 'de', 'fi'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'en';

export const CATALOGS: Readonly<Record<Locale, Messages>> = { en, tr, de, fi };

export type MessageParams = Record<string, string | number>;

/**
 * Reduces a CodEase culture (the `cultPref` cookie, e.g. "tr-TR") to a supported locale. The language part is everything
 * before the first "-" or "_", compared case-insensitively ("de-DE", "de_DE", "DE", "FI-fi"); anything else is English.
 * This is the only place that maps cultures to locales: HTTP requests, the widget and the admin panel all go through it.
 */
export function resolveLocale(culture: unknown): Locale {
  if (typeof culture !== 'string') return DEFAULT_LOCALE;

  const language = culture.trim().split(/[-_]/)[0].toLowerCase();

  return (LOCALES as readonly string[]).includes(language) ? (language as Locale) : DEFAULT_LOCALE;
}

/** A parameter value that is itself a catalog message, translated with the rest (e.g. a field name): `msg('field.model')`. */
export const msg = (key: MessageKey): string => `@${key}`;

/**
 * Message `key` in `locale` with `{placeholder}`s filled from `params`; unknown placeholders are left as they are.
 * A parameter written with `msg(key)` is replaced by that message in the same locale.
 */
export function t(locale: Locale, key: MessageKey, params: MessageParams = {}): string {
  const template = CATALOGS[locale]?.[key] ?? en[key];

  return template.replace(/\{(\w+)\}/g, (whole, name: string) => {
    if (!Object.hasOwn(params, name)) return whole;

    const value = String(params[name]);
    const nested = value.startsWith('@') ? value.slice(1) : '';

    return Object.hasOwn(en, nested) ? t(locale, nested as MessageKey) : value;
  });
}

/** The `{placeholder}` names used in a message template, sorted. */
export function placeholdersOf(template: string): string[] {
  return [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
}

/** Messages of one locale whose key starts with one of `prefixes` (served to the widget and the admin panel). */
export function messagesFor(locale: Locale, prefixes: readonly string[]): Record<string, string> {
  return Object.fromEntries(Object.entries(CATALOGS[locale]).filter(([key]) => prefixes.some((p) => key.startsWith(p))));
}
