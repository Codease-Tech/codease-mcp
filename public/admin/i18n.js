/*
 * Admin panel i18n. The server injects the catalogs (src/i18n, keys without the 'adminUi.' prefix) in place of the placeholder.
 * Language before login: the CodEase `cultPref` cookie if this page can read it, else the language picked in the selector
 * (localStorage), else the browser language, else English. The chosen locale is also sent to the server as X-Codease-Culture,
 * so API error messages come back in the same language.
 */
(function (global) {
  'use strict';

  var CATALOGS = '__CODEASE_I18N__';
  var LOCALES = ['en', 'tr', 'de', 'fi'];
  var STORAGE_KEY = 'codease-mcp-admin-locale';

  /** Same rule as the server's resolveLocale: language part before "-" or "_", case-insensitive; unsupported → null. */
  function reduce(value) {
    if (typeof value !== 'string') return null;
    var language = value.trim().split(/[-_]/)[0].toLowerCase();
    return LOCALES.indexOf(language) >= 0 ? language : null;
  }

  function cookieValue(cookies, name) {
    var parts = String(cookies || '').split(';');
    for (var i = 0; i < parts.length; i++) {
      var eq = parts[i].indexOf('=');
      if (eq > 0 && parts[i].slice(0, eq).trim() === name) {
        try { return decodeURIComponent(parts[i].slice(eq + 1).trim()); } catch (e) { return parts[i].slice(eq + 1).trim(); }
      }
    }
    return null;
  }

  /** Picks the panel language from { cookie, stored, navigatorLanguage }; returns { locale, source }. */
  function pickLocale(o) {
    var fromCookie = reduce(cookieValue(o.cookie, 'cultPref'));
    if (fromCookie) return { locale: fromCookie, source: 'cookie' };
    var stored = reduce(o.stored);
    if (stored) return { locale: stored, source: 'stored' };
    var browser = reduce(o.navigatorLanguage);
    if (browser) return { locale: browser, source: 'browser' };
    return { locale: 'en', source: 'default' };
  }

  /** Strings of a locale, falling back to English per key. */
  function stringsFor(locale) {
    var all = typeof CATALOGS === 'object' && CATALOGS ? CATALOGS : {};
    var en = all.en || {};
    var own = all[locale] || {};
    var out = {};
    for (var key in en) if (Object.prototype.hasOwnProperty.call(en, key)) out[key] = own[key] || en[key];
    return out;
  }

  /** Replaces `{name}` placeholders. */
  function format(template, params) {
    return String(template).replace(/\{(\w+)\}/g, function (whole, name) {
      return params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole;
    });
  }

  function storedLocale() {
    try { return global.localStorage ? global.localStorage.getItem(STORAGE_KEY) : null; } catch (e) { return null; }
  }

  function storeLocale(locale) {
    try { if (global.localStorage) global.localStorage.setItem(STORAGE_KEY, locale); } catch (e) { /* storage unavailable */ }
  }

  global.CodeaseAdminI18n = {
    LOCALES: LOCALES,
    reduce: reduce,
    pickLocale: pickLocale,
    stringsFor: stringsFor,
    format: format,
    storedLocale: storedLocale,
    storeLocale: storeLocale,
  };
})(window);
