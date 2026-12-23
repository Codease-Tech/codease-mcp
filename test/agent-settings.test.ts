import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SettingsStore, tenantEnvironment } from '../src/agent/settings.ts';
import { AppError } from '../src/errors.ts';

const newDir = () => mkdtempSync(join(tmpdir(), 'agent-settings-'));
const state = (fn: () => unknown) => { try { fn(); } catch (e) { return (e as { status?: number }).status; } return undefined; };

test('without a file the defaults are returned and no file is created', () => {
  const dir = newDir();
  const d = new SettingsStore(join(dir, 'settings.json'));
  const a = d.read();

  assert.deepEqual(a, {
    provider: 'openrouter',
    openrouterApiKey: '',
    geminiApiKey: '',
    anthropicApiKey: '',
    anthropicEffort: 'high',
    model: 'anthropic/claude-sonnet-5.5',
    tenants: [],
    allowedOrigins: [],
    tenantDailyMessageLimit: 0,
    stepLimit: 40,
    historyLimit: 40,
    sessionMinutes: 120,
    workRoot: join(dir, 'sessions'),
    platformKnowledgePath: '../codease-platform/SKILL.md',
  });
  assert.ok(!existsSync(join(dir, 'settings.json')));
});

test('seed tenants are written when there is no file or the tenant list is empty; a non-empty list is left alone', () => {
  const dir = newDir();
  const file = join(dir, 'settings.json');
  new SettingsStore(file, { tenants: ['https://a.codease.io'] });
  assert.deepEqual(new SettingsStore(file).read().tenants, [{ address: 'https://a.codease.io/', writeEnabled: true }]);

  // non-empty list: the seed is ignored
  new SettingsStore(file, { tenants: ['https://b.codease.io'] });
  assert.deepEqual(new SettingsStore(file).read().tenants.map((k) => k.address), ['https://a.codease.io/']);

  // empty list: the seed is written
  const d = new SettingsStore(file);
  d.write({ tenants: [] });
  new SettingsStore(file, { tenants: ['https://c.codease.io'] });
  assert.deepEqual(new SettingsStore(file).read().tenants.map((k) => k.address), ['https://c.codease.io/']);
});

test('an invalid seed address does not break startup: the seed is skipped', () => {
  const file = join(newDir(), 'settings.json');
  const d = new SettingsStore(file, { tenants: ['ftp://wrong'] });
  assert.deepEqual(d.read().tenants, []);
});

test('write: atomic (temp file + rename, nothing left behind) and 0600', () => {
  const dir = newDir();
  const file = join(dir, 'settings.json');
  const d = new SettingsStore(file);
  d.write({ openrouterApiKey: 'sk-or-v1-abcdef1234', model: 'google/gemini-3.8-flash' });

  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(dir), ['settings.json']);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).model, 'google/gemini-3.8-flash');
  assert.equal(d.read().openrouterApiKey, 'sk-or-v1-abcdef1234');

  // an existing file with loose permissions is tightened to 0600 too
  writeFileSync(file, readFileSync(file), { mode: 0o644 });
  d.write({ stepLimit: 10 });
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test('masked: hides the key (only the last 4 characters), empty stays empty; other fields unchanged', () => {
  const d = new SettingsStore(join(newDir(), 'settings.json'));
  assert.equal(d.masked().openrouterApiKey, '');

  d.write({ openrouterApiKey: 'sk-or-v1-abcdef1234' });
  const m = d.masked();
  assert.equal(m.openrouterApiKey, '••••1234');
  assert.ok(!JSON.stringify(m).includes('abcdef'));
  assert.equal(m.model, 'anthropic/claude-sonnet-5.5');

  d.write({ openrouterApiKey: 'sk-or-1' });
  assert.equal(d.masked().openrouterApiKey, '••••');
});

test('write: the current key is kept when the key field is missing, "" or the masked value; a new value replaces it', () => {
  const d = new SettingsStore(join(newDir(), 'settings.json'));
  d.write({ openrouterApiKey: 'sk-or-v1-abcdef1234' });

  d.write({ model: 'x/y' });
  assert.equal(d.read().openrouterApiKey, 'sk-or-v1-abcdef1234');
  d.write({ openrouterApiKey: '' });
  assert.equal(d.read().openrouterApiKey, 'sk-or-v1-abcdef1234');
  d.write({ openrouterApiKey: d.masked().openrouterApiKey });
  assert.equal(d.read().openrouterApiKey, 'sk-or-v1-abcdef1234');
  d.write({ openrouterApiKey: 'sk-or-v1-new000009999' });
  assert.equal(d.read().openrouterApiKey, 'sk-or-v1-new000009999');
});

test('the tenant address is normalised; origins take the new URL().origin form', () => {
  const d = new SettingsStore(join(newDir(), 'settings.json'));
  d.write({ tenants: [{ address: 'https://Example.codease.io', writeEnabled: false }], allowedOrigins: ['https://Portal.Example.com/', 'http://localhost:5173'] });
  const a = d.read();

  assert.deepEqual(a.tenants, [{ address: 'https://example.codease.io/', writeEnabled: false }]);
  assert.deepEqual(a.allowedOrigins, ['https://portal.example.com', 'http://localhost:5173']);
});

test('an invalid address/limit/origin is rejected (400) and the file is unchanged', () => {
  const file = join(newDir(), 'settings.json');
  const d = new SettingsStore(file);
  d.write({ stepLimit: 30 });
  const before = readFileSync(file, 'utf8');

  const bad: Array<Partial<Parameters<SettingsStore['write']>[0]>> = [
    { tenants: [{ address: 'http://remote.example.com', writeEnabled: true }] },
    { tenants: [{ address: 'https://x.io/app/', writeEnabled: true }] },
    { tenants: [{ address: 'this is not an address', writeEnabled: true }] },
    { stepLimit: 0 }, { stepLimit: 201 }, { stepLimit: 2.5 },
    { historyLimit: 3 }, { historyLimit: 201 },
    { sessionMinutes: 4 }, { sessionMinutes: 1441 },
    { allowedOrigins: ['not-an-origin'] }, { allowedOrigins: ['javascript:alert(1)'] },
    { model: '' },
  ];

  for (const k of bad) assert.equal(state(() => d.write(k)), 400, JSON.stringify(k));

  assert.equal(readFileSync(file, 'utf8'), before);
});

test('a local http address (localhost/127.0.0.1) is accepted as a tenant', () => {
  const d = new SettingsStore(join(newDir(), 'settings.json'));
  d.write({ tenants: [{ address: 'http://127.0.0.1:8080', writeEnabled: true }] });
  assert.equal(d.read().tenants[0].address, 'http://127.0.0.1:8080/');
});

test('a corrupt JSON file gives an AppError (no silent fallback to defaults) and write does not overwrite it', () => {
  const file = join(newDir(), 'settings.json');
  writeFileSync(file, '{broken', { mode: 0o600 });
  const d = new SettingsStore(file);

  assert.throws(() => d.read(), (e: Error) => e instanceof AppError && /settings file/i.test(e.message) && (e as AppError).key === 'settings.fileUnreadable');
  assert.throws(() => d.write({ stepLimit: 5 }), AppError);
  assert.equal(readFileSync(file, 'utf8'), '{broken');
  assert.ok(!JSON.stringify(readdirSync(join(file, '..'))).includes('tmp'));
});

test('tenantEnvironment: name is the host; writing is open in every folder (writeAll) only when the tenant allows writing', () => {
  assert.deepEqual(tenantEnvironment({ address: 'https://example.codease.io/', writeEnabled: true }), { name: 'example.codease.io', address: 'https://example.codease.io/', writeFolders: [], writeAll: true });
  assert.deepEqual(tenantEnvironment({ address: 'https://example.codease.io/', writeEnabled: false }), { name: 'example.codease.io', address: 'https://example.codease.io/', writeFolders: [], writeAll: false });
  assert.equal(tenantEnvironment({ address: 'http://127.0.0.1:8080/', writeEnabled: true }).name, '127.0.0.1:8080');
});

test('tenant patterns: normalised on save, round trip through the file and the mask; the daily limit defaults and validates', () => {
  const file = join(newDir(), 'settings.json');
  const d = new SettingsStore(file);

  d.write({
    openrouterApiKey: 'sk-or-v1-abcdef1234',
    tenants: [{ address: 'ACME.codease.io', writeEnabled: false }, { address: '*.codease.io', writeEnabled: true }],
    allowedOrigins: ['https://*.codease.io/', 'http://localhost:5173'],
    tenantDailyMessageLimit: 50,
  });

  const expectedTenants = [{ address: 'https://acme.codease.io/', writeEnabled: false }, { address: 'https://*.codease.io/', writeEnabled: true }];
  assert.deepEqual(new SettingsStore(file).read().tenants, expectedTenants);
  assert.deepEqual(d.masked().tenants, expectedTenants);
  assert.deepEqual(d.masked().allowedOrigins, ['https://*.codease.io', 'http://localhost:5173']);
  assert.equal(d.masked().tenantDailyMessageLimit, 50);
  assert.equal(d.masked().openrouterApiKey, '••••1234');
});

test('invalid tenant / origin entries are rejected at save time with a 400 naming the entry; nothing is written', () => {
  const file = join(newDir(), 'settings.json');
  const d = new SettingsStore(file);
  const err = (fn: () => unknown) => { try { fn(); } catch (e) { return e as AppError & { key?: string; params?: Record<string, unknown> }; } assert.fail('expected an error'); };

  for (const address of ['*', '*.com', 'http://acme.codease.io', '10.0.0.1', 'https://a.codease.io/app/', 'a.*.io']) {
    const e = err(() => d.write({ tenants: [{ address, writeEnabled: true }] }));
    assert.equal(e.status, 400, address);
    assert.match(e.message, new RegExp(address.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')), address);
  }
  assert.equal(err(() => d.write({ tenants: [{ address: 'a.codease.io', writeEnabled: true }, { address: 'https://A.codease.io/', writeEnabled: true }] })).status, 400);
  for (const origin of ['http://portal.example.com', 'https://*.com', '*', 'https://x.io/path']) {
    assert.equal(err(() => d.write({ allowedOrigins: [origin] })).status, 400, origin);
  }
  assert.equal(err(() => d.write({ tenantDailyMessageLimit: -1 })).status, 400);
  assert.equal(err(() => d.write({ tenantDailyMessageLimit: 1.5 })).status, 400);
  assert.ok(!existsSync(file));
});

test('read is lenient: entries an older version accepted but the new rules reject are skipped, the rest still works', () => {
  const file = join(newDir(), 'settings.json');
  writeFileSync(file, JSON.stringify({ tenants: [{ address: 'https://10.0.0.5/', writeEnabled: true }, { address: 'https://a.codease.io/', writeEnabled: true }], allowedOrigins: ['http://intranet:8080', 'https://portal.example.com'] }), { mode: 0o600 });

  const a = new SettingsStore(file).read();
  assert.deepEqual(a.tenants.map((k) => k.address), ['https://a.codease.io/']);
  assert.deepEqual(a.allowedOrigins, ['https://portal.example.com']);
});

test('write: text pasted into a key field is refused, the current key stays and the value is not echoed', () => {
  const d = new SettingsStore(join(newDir(), 'settings.json'));
  d.write({ openrouterApiKey: 'sk-or-v1-abcdef1234', geminiApiKey: 'AIzaGoodKey' });

  const pasted = 'Süreç tasarımı için **ilk tercih**: panelden geç';

  for (const partial of [{ openrouterApiKey: pasted }, { openrouterApiKey: 'AIzaGoodKey' }, { openrouterApiKey: 'sk-or-v1-ab cd' }, { geminiApiKey: pasted }, { geminiApiKey: 'sk-ant-api03-abc' }]) {
    assert.throws(() => d.write(partial), (e: Error & { status?: number }) => e.status === 400 && !e.message.includes('tercih') && !e.message.includes('GoodKey'));
  }

  assert.equal(d.read().openrouterApiKey, 'sk-or-v1-abcdef1234');
  assert.equal(d.read().geminiApiKey, 'AIzaGoodKey');
});

test('read: a stored value that is not a key counts as no key, and a real key can be saved over it', () => {
  const file = join(newDir(), 'settings.json');
  writeFileSync(file, JSON.stringify({ openrouterApiKey: 'bu bir anahtar değil' }));
  const d = new SettingsStore(file);

  assert.equal(d.masked().openrouterApiKey, '');
  d.write({ openrouterApiKey: 'sk-or-v1-abcdef1234' });
  assert.equal(d.masked().openrouterApiKey, '••••1234');
});
