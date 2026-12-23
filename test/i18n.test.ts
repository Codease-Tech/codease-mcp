import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { CATALOGS, LOCALES, messagesFor, placeholdersOf, resolveLocale, t, type Locale } from '../src/i18n/index.ts';
import { en } from '../src/i18n/en.ts';

const WIDGET = readFileSync(new URL('../public/widget.js', import.meta.url), 'utf8');
const ADMIN_I18N = readFileSync(new URL('../public/admin/i18n.js', import.meta.url), 'utf8');

/** The served form of a public script: the placeholder replaced by every catalog for `prefix` (as src/agent/http.ts does). */
function served(source: string, prefix: string): string {
  const catalogs = Object.fromEntries(LOCALES.map((l) => [l, Object.fromEntries(Object.entries(messagesFor(l, [prefix])).map(([k, v]) => [k.slice(prefix.length), v]))]));

  return source.replace("'__CODEASE_I18N__'", JSON.stringify(catalogs));
}

test('catalogs: every locale has exactly the English keys and the same placeholders, no empty text', () => {
  const keys = Object.keys(en).sort();

  for (const locale of LOCALES) {
    const catalog = CATALOGS[locale] as Record<string, string>;

    assert.deepEqual(Object.keys(catalog).sort(), keys, locale);
    for (const key of keys) {
      assert.ok(catalog[key].trim(), `${locale}.${key} is empty`);
      assert.deepEqual(placeholdersOf(catalog[key]), placeholdersOf(en[key as keyof typeof en]), `${locale}.${key}`);
    }
  }
});

test('resolveLocale: cultures reduce to tr/en/de/fi, anything else is English', () => {
  const table: Array<[unknown, Locale]> = [
    ['tr-TR', 'tr'], ['de_DE', 'de'], ['DE', 'de'], ['fi', 'fi'], ['FI-fi', 'fi'], ['en-GB', 'en'], ['fr-FR', 'en'],
    [null, 'en'], [undefined, 'en'], ['', 'en'], ['garbage', 'en'], ['  tr  ', 'tr'], [42, 'en'], ['de-', 'de'], ['-de', 'en'],
  ];

  for (const [culture, expected] of table) assert.equal(resolveLocale(culture), expected, String(culture));
});

test('t: fills placeholders, translates msg() parameters, falls back to English', () => {
  assert.equal(t('en', 'chat.sessionLimit', { limit: 5 }), 'You can have at most 5 open chat sessions; you can open a new one when older ones expire.');
  assert.match(t('de', 'settings.intRange', { field: '@field.stepLimit', min: 1, max: 100 }), new RegExp(t('de', 'field.stepLimit')));
  assert.equal(t('en', 'chat.sessionLimit'), 'You can have at most {limit} open chat sessions; you can open a new one when older ones expire.', 'missing params stay visible');
});

/** A minimal DOM: enough for widget.js to mount and for the test to read back the rendered texts. */
function fakeDom() {
  class Node {
    children: Node[] = [];
    parentNode: Node | null = null;
    textContent = '';
    className = '';
    placeholder = '';
    type = '';
    value = '';
    rows = 0;
    disabled = false;
    scrollTop = 0;
    scrollHeight = 0;
    style: Record<string, string> = {};
    scrollHeight2 = 0;
    attributes: Record<string, string> = {};
    listeners: Record<string, Array<(e: unknown) => void>> = {};
    constructor(readonly tag: string) {}
    appendChild(child: Node) { child.parentNode?.removeChild(child); child.parentNode = this; this.children.push(child); return child; }
    removeChild(child: Node) { this.children = this.children.filter((c) => c !== child); return child; }
    setAttribute(name: string, value: string) { this.attributes[name] = value; }
    addEventListener(type: string, fn: (e: unknown) => void) { (this.listeners[type] ??= []).push(fn); }
    focus() {}
    all(): Node[] { return [this, ...this.children.flatMap((c) => c.all())]; }
  }

  return { Node, document: { currentScript: null, createElement: (tag: string) => new Node(tag), createElementNS: (_ns: string, tag: string) => new Node(tag), createTextNode: (text: string) => { const n = new Node('#text'); n.textContent = text; return n; } } };
}

function loadWidget(respond?: () => unknown) {
  const dom = fakeDom();
  const registered: Array<{ id: string; mount: (root: unknown, ctx: unknown) => void; init: (ctx: unknown) => void }> = [];
  const requests: Array<{ url: string; headers: Record<string, string> }> = [];
  const window = { CodeaseShell: { register: (m: (typeof registered)[number]) => registered.push(m) } };
  const fetch = (url: string, init: { headers: Record<string, string> }) => {
    requests.push({ url, headers: init.headers });

    if (respond) return Promise.resolve(respond());

    return Promise.resolve({ ok: false, status: 418, json: () => Promise.resolve({}) });
  };

  runInNewContext(served(WIDGET, 'widget.'), { window, document: dom.document, location: { origin: 'https://assistant.example' }, fetch, AbortController, TextDecoder, Promise, URL, console });

  return { dom, module: registered[0], requests };
}

const ctxFor = (locale: string, culture: string | null) => ({
  tenant: 't', codeaseRoot: 'https://a.codease.io/', culture, locale, payload: null,
  getToken: () => 'TOKEN', show: () => {}, open: () => {}, close: () => {},
});

for (const locale of LOCALES) {
  test(`widget (${locale}): UI strings follow ctx.locale and requests carry X-Codease-Culture`, async () => {
    const { dom, module, requests } = loadWidget();
    const root = new dom.Node('shadow-root');
    const culture = { en: 'en-US', tr: 'tr-TR', de: 'de-AT', fi: 'fi-FI' }[locale];

    assert.equal(module.id, 'mcp-process');
    module.mount(root, ctxFor(locale, culture));

    const nodes = root.all();
    const texts = nodes.map((n) => n.textContent);
    const textarea = nodes.find((n) => n.tag === 'textarea')!;

    assert.ok(texts.includes(t(locale, 'widget.hero')));
    assert.ok(texts.includes(t(locale, 'widget.newChat')));
    assert.ok(texts.includes(t(locale, 'widget.historyTitle')));
    assert.ok(texts.includes(t(locale, 'widget.noChats')));
    assert.equal(nodes.find((n) => n.tag === 'button' && n.attributes['aria-label'] && n.type === 'submit')!.attributes['aria-label'], t(locale, 'widget.send'));
    assert.equal(nodes.find((n) => n.tag === 'button' && n.attributes['aria-expanded'])!.attributes['aria-label'], t(locale, 'widget.menuCollapse'));
    assert.equal(textarea.placeholder, t(locale, 'widget.placeholder'));

    textarea.value = 'hello';
    for (const fn of nodes.find((n) => n.tag === 'form')!.listeners.submit) fn({ preventDefault() {} });
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(requests[0].url, 'https://assistant.example/api/chat');
    assert.equal(requests[0].headers['x-codease-culture'], culture);
    assert.equal(requests[0].headers['x-codease-root'], 'https://a.codease.io/');
    assert.ok(root.all().some((n) => n.textContent === t(locale, 'widget.requestFailed', { status: 418 })), 'error text in the same locale');
  });
}

test('widget: unknown ctx.locale falls back to English; raw file (no injected catalogs) still mounts', () => {
  const { dom, module } = loadWidget();
  const root = new dom.Node('root');
  module.mount(root, ctxFor('xx', null));
  assert.ok(root.all().some((n) => n.textContent === t('en', 'widget.hero')));

  const raw = fakeDom();
  const registered: Array<{ mount: (r: unknown, c: unknown) => void }> = [];
  runInNewContext(WIDGET, { window: { CodeaseShell: { register: (m: (typeof registered)[number]) => registered.push(m) } }, document: raw.document, location: { origin: 'x' } });
  assert.doesNotThrow(() => registered[0].mount(new raw.Node('root'), ctxFor('tr', 'tr-TR')));
});

function loadAdminI18n() {
  const window: Record<string, any> = {};
  runInNewContext(served(ADMIN_I18N, 'adminUi.'), { window });

  return window.CodeaseAdminI18n as {
    pickLocale(o: { cookie?: string; stored?: string | null; navigatorLanguage?: string }): { locale: string; source: string };
    stringsFor(locale: string): Record<string, string>;
    format(template: string, params: Record<string, unknown>): string;
  };
}

test('admin panel language: cultPref cookie, else stored choice, else browser language, else English', () => {
  const i18n = loadAdminI18n();
  const pick = (o: Parameters<typeof i18n.pickLocale>[0]) => ({ ...i18n.pickLocale(o) });

  assert.deepEqual(pick({ cookie: 'a=1; cultPref=de-DE; b=2', stored: 'fi', navigatorLanguage: 'tr-TR' }), { locale: 'de', source: 'cookie' });
  assert.deepEqual(pick({ cookie: 'cultPref=fr-FR', stored: 'fi', navigatorLanguage: 'tr-TR' }), { locale: 'fi', source: 'stored' });
  assert.deepEqual(pick({ cookie: '', stored: null, navigatorLanguage: 'tr-TR' }), { locale: 'tr', source: 'browser' });
  assert.deepEqual(pick({ cookie: '', stored: 'xx', navigatorLanguage: 'ja-JP' }), { locale: 'en', source: 'default' });
});

test('admin panel strings: every locale has every adminUi key; requestFailed is formatted', () => {
  const i18n = loadAdminI18n();

  for (const locale of LOCALES) {
    const strings = i18n.stringsFor(locale);
    for (const key of Object.keys(en).filter((k) => k.startsWith('adminUi.'))) assert.equal(strings[key.slice(8)], t(locale, key as keyof typeof en));
    assert.equal(i18n.format(strings.requestFailed, { status: 500 }), t(locale, 'adminUi.requestFailed', { status: 500 }));
  }
});

test('admin HTML: every data-i18n key exists in the catalog', () => {
  const html = readFileSync(new URL('../public/admin/index.html', import.meta.url), 'utf8');
  const keys = [...html.matchAll(/data-i18n="([^"]+)"/g)].map((m) => m[1]);

  assert.ok(keys.length > 15);
  for (const key of keys) assert.ok(`adminUi.${key}` in en, key);
});

test('widget: a running turn shows only "Thinking…" (from the send on, always last), action notes are ignored, and it disappears at the end', async () => {
  let push!: (chunk: string | null) => void;
  const queue: Array<Promise<{ done: boolean; value?: Uint8Array }>> = [];
  const next = () => queue.push(new Promise((resolve) => { push = (chunk) => { if (chunk !== null) next(); resolve(chunk === null ? { done: true } : { done: false, value: new TextEncoder().encode(chunk) }); }; }));
  next();
  const { dom, module } = loadWidget(() => ({ ok: true, body: { getReader: () => ({ read: () => queue.shift() }) } }));
  const root = new dom.Node('shadow-root');
  module.mount(root, ctxFor('tr', 'tr-TR'));

  const send = async (chunk: string | null) => { push(chunk); await new Promise((r) => setTimeout(r, 5)); };
  const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  const lines = () => root.all().filter((n) => n.className === 'status');

  root.all().find((n) => n.tag === 'textarea')!.value = 'merhaba';
  for (const fn of root.all().find((n) => n.tag === 'form')!.listeners.submit) fn({ preventDefault() {} });
  assert.deepEqual(lines().map((n) => n.textContent), ['Düşünüyor…'], 'shown right after sending');
  await new Promise((r) => setTimeout(r, 5));

  await send(sse('auto', { label: 'Süreç sunucuya gönderildi' }) + sse('status', { text: 'Başka metin' }) + sse('chunk', { text: 'Bakıyorum' }));
  assert.deepEqual(lines().map((n) => n.textContent), ['Düşünüyor…']);
  assert.equal(lines()[0].parentNode!.children.at(-1), lines()[0], 'stays below the text');
  assert.ok(!root.all().some((n) => n.textContent.includes('sunucuya gönderildi')));

  await send(sse('done', { text: 'Bitti', sessionId: 's' }));
  await send(null);
  assert.equal(lines().length, 0);
});
