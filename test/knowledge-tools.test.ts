import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { runInContext } from '../src/context.ts';
import { buildServer } from '../src/tools.ts';
import { ToolCollector } from '../src/tool-registry.ts';

function fixture(t: TestContext): { call: (name: string, input: unknown) => Promise<{ text: string; error: boolean }>; collector: ToolCollector; root: string } {
  const base = mkdtempSync(join(tmpdir(), 'ktools-'));
  const root = join(base, 'kb');
  const persistent = join(base, 'state');

  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(join(root, 'ornekler'), { recursive: true });
  mkdirSync(join(root, 'ortamlar'));
  mkdirSync(persistent);
  writeFileSync(join(root, 'SKILL.md'), '# CodEase\nintro\n## Scripts\nPostWork runs after.\n');
  writeFileSync(join(root, 'ornekler', 'fatura.md'), '# Örnek kodlar: Fatura\n\n## Pool:Fatura › Task:Kayıt — PreWork\n\n```js\nconst kdv = 1; // Metropol faturası\n```\n');
  writeFileSync(join(root, 'ortamlar', 'metropol.md'), '# Metropol\n\n## Süreçler\n\nMetropol fatura akışı.\n');
  writeFileSync(join(root, 'ortamlar', 'README.md'), '# Ortamlar\n');
  writeFileSync(join(root, 'ornekler', 'straddle.md'), `# Straddle\n\n## Pool:Kuyruk › Task:Metin — PreWork\n\n${'a'.repeat(395 - '## Pool:Kuyruk › Task:Metin — PreWork\n\n'.length)}Metropol kuyruk sonu ve devami\n`);
  writeFileSync(join(root, 'ornekler', 'crlf.md'), `# Crlf\r\n\r\n## Pool:Satir › Task:Metin — PreWork\r\n\r\n${'a'.repeat(395 - '## Pool:Satir › Task:Metin — PreWork\n\n'.length)}Metropol satir sonu ve devami\r\n`);
  writeFileSync(join(root, 'ornekler', 'x.md'), '# X\n\n## Scr\n\nexact heading in an example\n');
  writeFileSync(join(root, 'ornekler', 'bigsec.md'), `# Bigsec\n\n## Buyuk bolum\n\n${'y'.repeat(30_000)}\n`);
  writeFileSync(join(root, 'ornekler', 'big.md'), `# Big\n\n${'x'.repeat(30_000)}\n`);

  const collector = buildServer({}, new ToolCollector());
  const call = (name: string, input: unknown) => runInContext({ root: base, environments: [], token: () => null, knowledgePath: root, persistent }, () => collector.call(name, input));

  return { call, collector, root };
}

test('platform_knowledge lists SKILL.md headings unprefixed and other files prefixed with alias paths', async (t) => {
  const { call } = fixture(t);
  const r = await call('platform_knowledge', {});

  assert.equal(r.error, false);
  assert.match(r.text, /^CodEase\n {2}Scripts\n/);
  assert.match(r.text, /^ornekler\/fatura\.md › Örnek kodlar: Fatura$/m);
  assert.match(r.text, /^ortamlar\/firma-a\.md › Süreçler$/m);
  assert.doesNotMatch(r.text, /metropol/i);
});

test('platform_knowledge section: SKILL.md first, case-insensitive; then other files; file restricts', async (t) => {
  const { call } = fixture(t);

  assert.equal((await call('platform_knowledge', { section: 'SCRIPTS' })).text, '## Scripts\nPostWork runs after.');
  assert.match((await call('platform_knowledge', { section: 'süreçler' })).text, /^## Süreçler\n\nfirma A fatura akışı\./i);
  assert.doesNotMatch((await call('platform_knowledge', { section: 'süreçler' })).text, /metropol/i);

  const whole = await call('platform_knowledge', { file: 'ortamlar/firma-a.md' });

  assert.equal(whole.error, false);
  assert.match(whole.text, /Süreçler/);
  assert.doesNotMatch(whole.text, /metropol/i);
  assert.equal((await call('platform_knowledge', { file: 'ortamlar/firma-a.md', section: 'scripts' })).error, true);
  assert.equal((await call('platform_knowledge', { file: 'ornekler/yok.md' })).error, true);
  assert.match((await call('platform_knowledge', { section: 'nothing' })).text, /No section matches "nothing"\. Sections:/);
});

test('find_examples returns hits with alias paths and never the real customer name', async (t) => {
  const { call } = fixture(t);
  const r = await call('find_examples', { query: 'fatura' });

  assert.equal(r.error, false);
  assert.match(r.text, /ornekler\/fatura\.md › /);
  assert.doesNotMatch(r.text, /metropol/i);
  assert.equal((await call('find_examples', { query: 'zzzqqq' })).text, 'No examples found.');
  assert.equal((await call('find_examples', { query: 'fatura', limit: 0 })).error, true);
  assert.equal((await call('find_examples', { query: '!!!' })).error, true);
});

test('read_knowledge_file resolves aliases, rejects escapes and truncates long files', async (t) => {
  const { call } = fixture(t);
  const env = await call('read_knowledge_file', { file: 'ortamlar/firma-a.md' });

  assert.equal(env.error, false);
  assert.doesNotMatch(env.text, /metropol/i);
  assert.match(env.text, /Süreçler/);

  const escape = await call('read_knowledge_file', { file: '../x' });

  assert.equal(escape.error, true);
  assert.match(escape.text, /outside the knowledge folder/);

  const big = await call('read_knowledge_file', { file: 'ornekler/big.md' });

  assert.equal(big.error, false);
  assert.ok(big.text.length < 20_200);
  assert.match(big.text, /\(truncated; ask for a narrower subsection\)$/);
  assert.equal((await call('read_knowledge_file', { file: 'ortamlar/metropol.md' })).error, false);
});

test('the three knowledge tools are read-only', (t) => {
  const { collector } = fixture(t);

  for (const name of ['platform_knowledge', 'find_examples', 'read_knowledge_file']) {
    assert.equal(collector.definitions().find((d) => d.name === name)?.readOnly, true, name);
  }
});

test('real customer names are absent from outputs and error messages', async (t) => {
  const { call } = fixture(t);
  const outputs = [
    await call('read_knowledge_file', { file: 'ortamlar/metropol.md' }),
    await call('read_knowledge_file', { file: 'ortamlar/metropol-missing.md' }),
    await call('platform_knowledge', { file: 'ortamlar/metropol-missing.md' }),
    await call('platform_knowledge', { section: 'Metropol bilinmeyen' }),
    await call('platform_knowledge', { file: 'ortamlar/metropol.md', section: 'Metropol bilinmeyen' }),
  ];

  for (const r of outputs) assert.doesNotMatch(r.text, /metropol/i, r.text);
  assert.equal(outputs[0].error, false);
  assert.equal(outputs[1].error, true);
  assert.equal(outputs[2].error, true);
  assert.match(outputs[3].text, /No section matches .*Sections:/);
});

test('platform_knowledge truncates long sections with a note; find_examples stays within 20k', async (t) => {
  const { call } = fixture(t);
  const sec = await call('platform_knowledge', { section: 'Buyuk bolum' });

  assert.ok(sec.text.length < 20_200);
  assert.match(sec.text, /\(truncated; ask for a narrower subsection\)$/);

  const hits = await call('find_examples', { query: 'kuyruk', limit: 10 });

  assert.ok(hits.text.length <= 20_000);
});

test('find_examples: a customer name straddling the snippet cut leaves no prefix', async (t) => {
  const { call } = fixture(t);
  const r = await call('find_examples', { query: 'kuyruk' });
  const block = r.text.split(/\n\n(?=ornekler\/)/).find((b) => b.startsWith('ornekler/straddle.md'))!;

  assert.ok(block, r.text);
  assert.doesNotMatch(block, /metro/i);
  assert.ok(block.length > 100);
});

test('platform_knowledge section: a substring match in SKILL.md beats an exact heading in another file', async (t) => {
  const { call } = fixture(t);
  const r = await call('platform_knowledge', { section: 'Scr' });

  assert.match(r.text, /^## Scripts/);
});

test('find_examples: CRLF file with a name straddling the snippet cut leaves no prefix', async (t) => {
  const { call } = fixture(t);
  const r = await call('find_examples', { query: 'satir' });
  const block = r.text.split(/\n\n(?=ornekler\/)/).find((b) => b.startsWith('ornekler/crlf.md'))!;

  assert.ok(block, r.text);
  assert.doesNotMatch(block, /metr/i);
  assert.ok(block.length > 100);
});
