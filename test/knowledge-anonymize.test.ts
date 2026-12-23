import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Anonymizer, discoverCustomers } from '../src/knowledge/anonymize.ts';

function fixture(t: TestContext): { base: string; root: string; aliasFile: string } {
  const base = mkdtempSync(join(tmpdir(), 'kanon-'));
  const root = join(base, 'kb');

  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(join(root, 'ortamlar'), { recursive: true });

  const o = (name: string, body: string): void => writeFileSync(join(root, 'ortamlar', name), body);

  o('metropol.md', '# Metropol (MetropolCard)\n\nbody');
  o('nezir-dernegi.md', '# Nezir Derneği\n');
  o('tk-teknoloji.md', '# TK Teknoloji\n\n**Anonimleştirme adları:** Tarım Kredi Teknoloji A.Ş., TK\n');
  o('demo-training.md', '<!-- anonim: hayir -->\n# Demo / Training\n');
  o('README.md', '# Ortamlar\n');
  o('SABLON.md', '# Şablon\n');

  return { base, root, aliasFile: join(base, 'aliases.json') };
}

function clock(): { now: () => number; tick: () => void } {
  let t = 1_000_000;

  return { now: () => t, tick: () => void (t += 5000) };
}

const addFile = (root: string, name: string, heading: string): void => writeFileSync(join(root, 'ortamlar', name), `# ${heading}\n`);

test('discoverCustomers returns the three customers with their terms', (t) => {
  const { root } = fixture(t);
  const found = discoverCustomers(root).sort((a, b) => a.key.localeCompare(b.key));

  assert.deepEqual(found, [
    { key: 'metropol', terms: ['Metropol', 'MetropolCard'] },
    { key: 'nezir-dernegi', terms: ['Nezir Derneği', 'Nezir'] },
    { key: 'tk-teknoloji', terms: ['TK Teknoloji', 'TK', 'Tarım Kredi Teknoloji A.Ş.'] },
  ]);
});

test('discoverCustomers is empty without an ortamlar folder', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'kanon-'));

  t.after(() => rmSync(base, { recursive: true, force: true }));
  assert.deepEqual(discoverCustomers(base), []);
});

test('text replaces terms with aliases, identifier contexts use FirmaX', (t) => {
  const { root } = fixture(t);
  const a = new Anonymizer(root, null);

  assert.equal(
    a.text('METROPOL ve ExpenseManagement_MetropolCard.xml, a@metropolcard.com'),
    'Firma A ve ExpenseManagement_FirmaA.xml, a@FirmaA.com',
  );
});

test('short terms match whole words only', (t) => {
  const { root } = fixture(t);
  const a = new Anonymizer(root, null);

  assert.equal(a.text('TKM ve TK'), 'TKM ve Firma C');
  assert.equal(a.text('Demo / Training'), 'Demo / Training');
});

test('turkish case folding and matching inside words for long terms', (t) => {
  const { root } = fixture(t);
  const a = new Anonymizer(root, null);

  assert.equal(a.text("Nezir'in"), "Firma B'in");
  assert.equal(a.text('İNEZİR'), 'İFirmaB');
  assert.equal(a.text('nezir derneği'), 'Firma B');
});

test('regex characters in terms are escaped and longer terms win', (t) => {
  const { root } = fixture(t);
  const a = new Anonymizer(root, null);

  assert.equal(a.text('Tarım Kredi Teknoloji A.Ş.'), 'Firma C');
  assert.equal(a.text('TK Teknoloji'), 'Firma C');
  assert.equal(a.text('Tarım Kredi Teknoloji AxŞx'), 'Tarım Kredi Teknoloji AxŞx');
});

test('dot followed by a letter is an identifier context', (t) => {
  const { root } = fixture(t);
  const a = new Anonymizer(root, null);

  assert.equal(a.text('metropol.com ve metropol. Son'), 'FirmaA.com ve Firma A. Son');
});

test('path and resolvePath map both ways', (t) => {
  const { root } = fixture(t);
  const a = new Anonymizer(root, null);

  assert.equal(a.path('ortamlar/metropol.md'), 'ortamlar/firma-a.md');
  assert.equal(a.resolvePath('ortamlar/firma-a.md'), 'ortamlar/metropol.md');
  assert.equal(a.path('referans/x.md'), 'referans/x.md');
  assert.equal(a.resolvePath('referans/x.md'), 'referans/x.md');
});

test('aliases persist, new customers get the next letter, deleted ones stay reserved', (t) => {
  const { root, aliasFile } = fixture(t);
  const a = new Anonymizer(root, aliasFile);

  assert.equal(a.text('Metropol Nezir TK'), 'Firma A Firma B Firma C');
  assert.equal(statSync(aliasFile).mode & 0o777, 0o600);

  const c = clock();
  const b = new Anonymizer(root, aliasFile, undefined, c.now);

  assert.equal(b.text('Metropol Nezir TK'), 'Firma A Firma B Firma C');

  addFile(root, 'yeni.md', 'Yeni');
  c.tick();
  assert.equal(b.text('Yeni Metropol'), 'Firma D Firma A');

  unlinkSync(join(root, 'ortamlar', 'nezir-dernegi.md'));
  c.tick();
  assert.equal(b.text('Nezir'), 'Nezir');

  addFile(root, 'zeta.md', 'Zeta');
  c.tick();
  assert.equal(b.text('Zeta'), 'Firma E');
  assert.equal(JSON.parse(readFileSync(aliasFile, 'utf8'))['nezir-dernegi'], 'Firma B');
});

test('labels continue after Z', (t) => {
  const { root } = fixture(t);

  for (let i = 0; i < 30; i++) addFile(root, `zz${String(i).padStart(2, '0')}.md`, `Qwerty${String(i).padStart(2, '0')}`);

  const a = new Anonymizer(root, null);

  assert.equal(a.text('Qwerty00'), 'Firma D');
  assert.equal(a.text('Qwerty22'), 'Firma Z');
  assert.equal(a.text('Qwerty23'), 'Firma AA');
  assert.equal(a.text('Qwerty29'), 'Firma AG');
});

test('missing ortamlar folder leaves text alone', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'kanon-'));

  t.after(() => rmSync(base, { recursive: true, force: true }));
  assert.equal(new Anonymizer(base, null).text('x'), 'x');
});

test('a corrupt alias file is never overwritten and warns once', (t) => {
  const { root, aliasFile } = fixture(t);
  const warnings: string[] = [];

  writeFileSync(aliasFile, '{not json');

  const c = clock();
  const a = new Anonymizer(root, aliasFile, (m) => warnings.push(m), c.now);

  assert.equal(a.text('Metropol'), 'Firma A');
  addFile(root, 'yeni.md', 'Yeni');
  c.tick();
  assert.equal(a.text('Yeni'), 'Firma D');
  assert.equal(warnings.length, 1);
  assert.equal(readFileSync(aliasFile, 'utf8'), '{not json');
});

test('an unwritable alias path keeps working in memory and warns', (t) => {
  const { root, base } = fixture(t);
  const blocker = join(base, 'file');
  const warnings: string[] = [];

  writeFileSync(blocker, 'x');

  const a = new Anonymizer(root, join(blocker, 'aliases.json'), (m) => warnings.push(m));

  assert.equal(a.text('Metropol'), 'Firma A');
  assert.ok(warnings.length >= 1);
});

test('two anonymizers on one alias file never share a letter', (t) => {
  const { root, aliasFile } = fixture(t);
  const c = clock();
  const a = new Anonymizer(root, aliasFile, undefined, c.now);
  const b = new Anonymizer(root, aliasFile, undefined, c.now);

  a.text('x');
  b.text('x');
  addFile(root, 'yeni1.md', 'Yenibir');
  c.tick();
  assert.equal(a.text('Yenibir'), 'Firma D');

  unlinkSync(join(root, 'ortamlar', 'yeni1.md'));
  addFile(root, 'yeni2.md', 'Yeniiki');
  c.tick();

  assert.equal(b.text('Yeniiki'), 'Firma E');

  const labels = Object.values(JSON.parse(readFileSync(aliasFile, 'utf8')) as Record<string, string>);

  assert.equal(new Set(labels).size, labels.length);
});

test('file stems and ortamlar paths are replaced and resolvable', (t) => {
  const { root } = fixture(t);
  const a = new Anonymizer(root, null);

  assert.equal(a.text('bkz. ortamlar/metropol.md'), 'bkz. ortamlar/firma-a.md');
  assert.equal(a.text('bkz. ortamlar/nezir-dernegi.md'), 'bkz. ortamlar/firma-b.md');
  assert.equal(a.text('tk-teknoloji'), 'firma-c');
  assert.equal(a.text('Nezir Derneği ve nezir-dernegi'), 'Firma B ve firma-b');

  for (const [shown, real] of [
    ['ortamlar/firma-a.md', 'ortamlar/metropol.md'],
    ['ortamlar/firma-b.md', 'ortamlar/nezir-dernegi.md'],
    ['ortamlar/firma-c.md', 'ortamlar/tk-teknoloji.md'],
  ] as const) {
    assert.equal(a.resolvePath(shown), real);
  }
});

test('time-to-live: no re-scan within one second, new files seen after', (t) => {
  const { root } = fixture(t);
  const c = clock();
  const a = new Anonymizer(root, null, undefined, c.now);

  assert.equal(a.text('Yeni'), 'Yeni');
  addFile(root, 'yeni.md', 'Yeni');
  assert.equal(a.text('Yeni'), 'Yeni');
  c.tick();
  assert.equal(a.text('Yeni'), 'Firma D');
});

test('stems such as constructor and toString do not break lookups', (t) => {
  const { root } = fixture(t);

  addFile(root, 'constructor.md', 'Constructor');
  addFile(root, 'toString.md', 'ToString');

  const a = new Anonymizer(root, null);

  assert.equal(a.text('Metropol constructor toString'), 'Firma B Firma A Firma E');
  assert.equal(a.path('ortamlar/toString.md'), 'ortamlar/firma-e.md');
  assert.equal(a.path('ortamlar/other.md'), 'ortamlar/other.md');
});

test('a BOM or whitespace before the opt-out marker still opts out', (t) => {
  const { root } = fixture(t);

  writeFileSync(join(root, 'ortamlar', 'bom.md'), '\uFEFF  <!-- anonim: hayir -->\n# Bomfirma\n');
  assert.deepEqual(discoverCustomers(root).map((x) => x.key).sort(), ['metropol', 'nezir-dernegi', 'tk-teknoloji']);
});
