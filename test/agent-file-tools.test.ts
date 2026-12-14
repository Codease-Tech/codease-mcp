import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ToolCollector } from '../src/tool-registry.ts';
import { runInContext } from '../src/context.ts';
import { registerFileTools, resolveInside } from '../src/file-tools.ts';

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'agent-files-'));
  const work = join(root, 'work');
  mkdirSync(work, { recursive: true });
  const t = new ToolCollector();
  registerFileTools(t);
  const call = (name: string, input: unknown) => runInContext({ root, environments: [], token: () => null }, () => t.call(name, input));

  return { root, work, call, t };
}

test('four file tools are registered; only read_file and search_file are read-only', () => {
  const { t } = setup();
  const definitions = t.definitions();
  assert.deepEqual(definitions.map((x) => x.name).sort(), ['edit_file', 'read_file', 'search_file', 'write_file']);
  assert.deepEqual(definitions.filter((x) => x.readOnly).map((x) => x.name).sort(), ['read_file', 'search_file']);
});

test('read_file: line-numbered output and range', async () => {
  const { work, call } = setup();
  writeFileSync(join(work, 'a.txt'), 'one\ntwo\nthree\nfour\n');

  const all = await call('read_file', { path: 'a.txt' });
  assert.equal(all.error, false);
  assert.match(all.text, /^\s+1│ one\n\s+2│ two\n\s+3│ three\n\s+4│ four/);

  const range = await call('read_file', { path: 'a.txt', start: 2, end: 3 });
  assert.equal(range.text.split('\n').length, 2);
  assert.match(range.text, /2│ two/);
  assert.ok(!range.text.includes('one') && !range.text.includes('four'));
});

test('read_file: 400-line limit and continuation note', async () => {
  const { work, call } = setup();
  writeFileSync(join(work, 'long.txt'), Array.from({ length: 1000 }, (_, i) => `line${i + 1}`).join('\n'));
  const r = await call('read_file', { path: 'long.txt' });

  assert.match(r.text, /400│ line400/);
  assert.ok(!r.text.includes('line401'));
  assert.match(r.text, /continue with start=401/);
});

test('search_file: plain text (case-sensitive, as is) and regex; reports when nothing matches', async () => {
  const { work, call } = setup();
  writeFileSync(join(work, 'b.txt'), 'apple\npear (kg)\napple.pear\n');

  const plain = await call('search_file', { path: 'b.txt', pattern: '(kg)' });
  assert.equal(plain.text, '2: pear (kg)');

  const rx = await call('search_file', { path: 'b.txt', pattern: '^apple', regex: true });
  assert.equal(rx.text, '1: apple\n3: apple.pear');

  assert.equal((await call('search_file', { path: 'b.txt', pattern: 'missing' })).text, 'No matches.');

  const broken = await call('search_file', { path: 'b.txt', pattern: '(', regex: true });
  assert.equal(broken.error, true);
});

test('search_file: returns at most 100 matches', async () => {
  const { work, call } = setup();
  writeFileSync(join(work, 'c.txt'), Array.from({ length: 250 }, () => 'x').join('\n'));
  const r = await call('search_file', { path: 'c.txt', pattern: 'x' });

  assert.equal(r.text.split('\n').filter((l) => /^\d+: x$/.test(l)).length, 100);
});

test('edit_file: replaces on exactly one match, CRLF is kept', async () => {
  const { work, call } = setup();
  writeFileSync(join(work, 'd.txt'), 'one\r\ntwo\r\nthree\r\n');
  const r = await call('edit_file', { path: 'd.txt', oldText: 'two', newText: 'TWO' });

  assert.equal(r.error, false);
  assert.equal(r.text, 'Replaced (line 2)');
  assert.equal(readFileSync(join(work, 'd.txt'), 'utf8'), 'one\r\nTWO\r\nthree\r\n');
});

test('edit_file: rejects 0 and 2 matches and leaves the file unchanged', async () => {
  const { work, call } = setup();
  const first = 'ab\nab\ncd\n';
  writeFileSync(join(work, 'e.txt'), first);

  const none = await call('edit_file', { path: 'e.txt', oldText: 'zz', newText: 'q' });
  assert.equal(none.error, true);
  assert.match(none.text, /was not found/);

  const max = await call('edit_file', { path: 'e.txt', oldText: 'ab', newText: 'q' });
  assert.equal(max.error, true);
  assert.match(max.text, /occurs 2 times in the file; add more context/);

  const empty = await call('edit_file', { path: 'e.txt', oldText: '', newText: 'q' });
  assert.equal(empty.error, true);

  assert.equal(readFileSync(join(work, 'e.txt'), 'utf8'), first);
});

test('write_file: creates a file in a new subdirectory; overwrites an existing one', async () => {
  const { work, call } = setup();
  assert.equal((await call('write_file', { path: 'sub/dir/f.xml', content: '<a/>' })).error, false);
  assert.equal(readFileSync(join(work, 'sub/dir/f.xml'), 'utf8'), '<a/>');

  await call('write_file', { path: 'sub/dir/f.xml', content: '<b/>' });
  assert.equal(readFileSync(join(work, 'sub/dir/f.xml'), 'utf8'), '<b/>');
});

test('escaping the work folder: ../, absolute paths and symlinks pointing outside are rejected; nothing outside is read/written', async () => {
  const { root, work, call } = setup();
  const outsideFile = join(root, 'secret.txt');
  writeFileSync(outsideFile, 'SECRET');
  const outsideDir = mkdtempSync(join(tmpdir(), 'agent-outside-'));
  symlinkSync(outsideDir, join(work, 'shortcut'));
  symlinkSync(outsideFile, join(work, 'file-shortcut.txt'));

  for (const path of ['../secret.txt', '/etc/passwd', 'shortcut/new.txt', 'file-shortcut.txt', 'a/../../secret.txt']) {
    const read = await call('read_file', { path });
    assert.equal(read.error, true, `read ${path}`);
    assert.ok(!read.text.includes('SECRET') && !read.text.includes('root:'));
    assert.equal((await call('write_file', { path, content: 'BROKEN' })).error, true, `write ${path}`);
    assert.equal((await call('edit_file', { path, oldText: 'SECRET', newText: 'BROKEN' })).error, true, `edit ${path}`);
    assert.equal((await call('search_file', { path, pattern: 'SECRET' })).error, true, `search ${path}`);
  }

  assert.equal(readFileSync(outsideFile, 'utf8'), 'SECRET');
  assert.ok(!existsSync(join(outsideDir, 'new.txt')));
  assert.match((await call('read_file', { path: '../secret.txt' })).text, /outside the work folder/i);
});

test('resolveInside: the work root itself and its contents are accepted, a prefix-like sibling directory is rejected', () => {
  const { root } = setup();
  const work = join(root, 'work');
  mkdirSync(join(root, 'work-other'));

  assert.equal(resolveInside(work, 'x.txt'), join(work, 'x.txt'));
  assert.throws(() => resolveInside(work, '../work-other/x.txt'), /outside the work folder/i);
});

test('writing and editing .provenance.json is rejected (the tools manage provenance)', async () => {
  const { work, call } = setup();
  writeFileSync(join(work, 'x.provenance.json'), '{}');

  assert.equal((await call('write_file', { path: 'x.provenance.json', content: '{"sha256":"forged"}' })).error, true);
  assert.equal((await call('edit_file', { path: 'x.provenance.json', oldText: '{}', newText: '{"a":1}' })).error, true);
  assert.equal(readFileSync(join(work, 'x.provenance.json'), 'utf8'), '{}');
});

test('content over 20 MB is not written; a huge file is not read', async () => {
  const { work, call } = setup();
  const big = 'a'.repeat(20 * 1024 * 1024 + 1);

  assert.equal((await call('write_file', { path: 'b.txt', content: big })).error, true);
  assert.ok(!existsSync(join(work, 'b.txt')));

  writeFileSync(join(work, 'huge.txt'), big);
  const r = await call('read_file', { path: 'huge.txt' });
  assert.equal(r.error, true);
  assert.match(r.text, /20 MB/);
});

test('review: the provenance name cannot be bypassed with case, a trailing dot/space or ":" (ADS)', async () => {
  const { work, call } = setup();
  for (const path of ['v.PROVENANCE.JSON', 'v.Provenance.Json', 'v.provenance.json.', 'v.provenance.json ', 'v.provenance.json::$DATA', 'a/v.provenance.json:x']) {
    assert.equal((await call('write_file', { path, content: '{}' })).error, true, path);
  }
  assert.deepEqual(readdirSync(work), []);
});

test('review: a dangerous regex (nested quantifier) and an overly long pattern are rejected; a normal regex works', async () => {
  const { work, call } = setup();
  writeFileSync(join(work, 'r.txt'), 'a'.repeat(40) + '!\n');

  for (const pattern of ['(a+)+$', '(a*)*b', '(a|aa)+$'.replace('|aa', '+'), 'x'.repeat(300)]) {
    const t0 = Date.now();
    const r = await call('search_file', { path: 'r.txt', pattern, regex: true });
    assert.equal(r.error, true, pattern.slice(0, 20));
    assert.ok(Date.now() - t0 < 500);
  }
  assert.equal((await call('search_file', { path: 'r.txt', pattern: '^a+!$', regex: true })).error, false);
});
