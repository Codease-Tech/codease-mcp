import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { AppError } from '../src/errors.ts';
import { searchExamples } from '../src/knowledge/search.ts';

function fixture(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), 'kn-search-'));

  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'ornekler'));
  writeFileSync(
    join(root, 'ornekler', 'fatura-yonetimi.md'),
    '# Örnek kodlar: Fatura yönetimi\n\n**Havuzlar:** Fatura\n\n## Pool:Fatura › Task:Kayıt — PreWork\n\n```js\nconst kdv = amount * 0.2;\n```\n',
  );
  writeFileSync(join(root, 'ornekler', 'seyahat.md'), '# Örnek kodlar: Seyahat\n\n## Pool:Gezi › Task:Plan — PreWork\n\n```js\n// kdv hesabı\n```\n');
  writeFileSync(join(root, 'ornekler', 'ariza.md'), '# Örnek kodlar: Arıza\n\n## Pool:Servis › Task:Aç — PreWork\n\n```js\nopen();\n```\n');
  writeFileSync(join(root, 'ornekler', 'README.md'), '# Readme\n\n## Fatura kdv\n\nfatura kdv\n');

  return root;
}

test('ranks by matching terms and skips unrelated and README files', (t) => {
  const hits = searchExamples(fixture(t), 'fatura kdv');

  assert.equal(hits[0].file, 'ornekler/fatura-yonetimi.md');
  assert.equal(hits[1].file, 'ornekler/seyahat.md');
  assert.ok(!hits.some((h) => h.file.endsWith('ariza.md') || h.file.endsWith('README.md')));
});

test('heading and file name outrank a body-only match', (t) => {
  const root = fixture(t);

  writeFileSync(join(root, 'ornekler', 'govde.md'), '# Başka\n\n## Pool:X\n\nfatura fatura\n');

  const hits = searchExamples(root, 'fatura');

  assert.equal(hits[0].file, 'ornekler/fatura-yonetimi.md');
  assert.equal(hits[0].heading, 'Pool:Fatura › Task:Kayıt — PreWork');
  assert.equal(hits[0].score, 5);
  assert.equal(hits.find((h) => h.file === 'ornekler/govde.md')?.score, 1);
});

test('folds Turkish letters and case', (t) => {
  const root = fixture(t);

  assert.deepEqual(searchExamples(root, 'FATURA')[0].file, 'ornekler/fatura-yonetimi.md');

  const a = searchExamples(root, 'Kayıt').find((h) => h.heading.includes('Kayıt'));
  const b = searchExamples(root, 'kayit').find((h) => h.heading.includes('Kayıt'));

  assert.ok(a && b);
  assert.deepEqual(a, b);
});

test('limit is honoured and clamped; snippet is at most 400 characters', (t) => {
  const root = fixture(t);

  writeFileSync(join(root, 'ornekler', 'uzun.md'), `# Uzun\n\n## Pool:Fatura\n\n${'x'.repeat(1000)}\n`);
  assert.equal(searchExamples(root, 'fatura kdv', 1).length, 1);
  for (let i = 0; i < 15; i++) writeFileSync(join(root, 'ornekler', `f${i}.md`), `# F\n\n## fatura ${i}\n`);
  assert.ok(searchExamples(root, 'fatura', 99).length <= 10);
  assert.equal(searchExamples(root, 'fatura', 99).length, 10);
  assert.ok(searchExamples(root, 'fatura', 99).every((h) => h.snippet.length <= 400));
});

test('empty and symbol-only queries are rejected with 400', (t) => {
  const root = fixture(t);

  for (const q of ['', '***']) {
    assert.throws(
      () => searchExamples(root, q),
      (e) => e instanceof AppError && e.status === 400 && e.message === 'Give a search query with at least one letter or digit.',
    );
  }
});

test('sees changes written to disk after the first call', (t) => {
  const root = fixture(t);

  assert.equal(searchExamples(root, 'zebra').length, 0);

  const file = join(root, 'ornekler', 'ariza.md');

  writeFileSync(file, '# Arıza\n\n## Pool:Zebra\n');
  utimesSync(file, new Date(), new Date(Date.now() + 5000));
  assert.equal(searchExamples(root, 'zebra')[0].file, 'ornekler/ariza.md');
});

test('hit.text holds the full chunk and starts with the snippet', (t) => {
  const root = fixture(t);

  writeFileSync(join(root, 'ornekler', 'uzun.md'), `# Uzun\n\n## Pool:Uzun › Task:A — PreWork\n\nuzunkelime ${'z'.repeat(900)}\n`);

  const hit = searchExamples(root, 'uzunkelime')[0];

  assert.ok(hit.text.length > 400);
  assert.equal(hit.snippet.length, 400);
  assert.ok(hit.text.startsWith(hit.snippet));
});
