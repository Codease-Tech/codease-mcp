import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { AppError } from '../src/errors.ts';
import { knowledgeRoot, listKnowledgeFiles, readKnowledgeFile, snapshotKey } from '../src/knowledge/store.ts';

function fixture(t: TestContext): { base: string; root: string } {
  const base = mkdtempSync(join(tmpdir(), 'kstore-'));
  const root = join(base, 'kb');

  t.after(() => rmSync(base, { recursive: true, force: true }));

  for (const d of ['referans', 'ortamlar', 'ornekler', 'surecler', '.git']) mkdirSync(join(root, d), { recursive: true });

  writeFileSync(join(root, 'SKILL.md'), '# skill');
  writeFileSync(join(root, 'referans', 'r.md'), 'r');
  writeFileSync(join(root, 'referans', 'skip.txt'), 'x');
  writeFileSync(join(root, 'ortamlar', 'x.md'), 'x');
  writeFileSync(join(root, 'ornekler', 'a.md'), 'a');
  writeFileSync(join(root, 'surecler', 'p.xml'), '<a/>');
  writeFileSync(join(root, '.git', 'HEAD.md'), 'g');
  writeFileSync(join(base, 'outside.md'), 'secret');

  return { base, root };
}

test('knowledgeRoot returns the dir for a file path and for a dir path', (t) => {
  const { root } = fixture(t);

  assert.equal(knowledgeRoot(join(root, 'SKILL.md')), root);
  assert.equal(knowledgeRoot(root), root);
});

test('listKnowledgeFiles lists sorted md files and ignores others', (t) => {
  const { root } = fixture(t);

  assert.deepEqual(listKnowledgeFiles(root), ['SKILL.md', 'ornekler/a.md', 'ortamlar/x.md', 'referans/r.md']);
});

test('readKnowledgeFile reads, rejects escapes, handles symlinks and missing', (t) => {
  const { base, root } = fixture(t);

  assert.equal(readKnowledgeFile(root, 'referans/r.md'), 'r');

  for (const bad of ['../outside.md', '/etc/hosts']) {
    assert.throws(() => readKnowledgeFile(root, bad), (e) => e instanceof AppError && e.status === 400);
  }

  symlinkSync(join(base, 'outside.md'), join(root, 'referans', 'out.md'));
  assert.throws(() => readKnowledgeFile(root, 'referans/out.md'), (e) => e instanceof AppError && e.status === 400);

  symlinkSync(join(root, 'SKILL.md'), join(root, 'referans', 'in.md'));
  assert.equal(readKnowledgeFile(root, 'referans/in.md'), '# skill');

  assert.throws(() => readKnowledgeFile(root, 'referans/nope.md'), (e) => e instanceof AppError && e.status === 404);
});

test('snapshotKey changes on touch and on add', (t) => {
  const { root } = fixture(t);
  const k0 = snapshotKey(root);

  utimesSync(join(root, 'SKILL.md'), new Date(), new Date(Date.now() + 5000));
  const k1 = snapshotKey(root);
  assert.notEqual(k1, k0);

  writeFileSync(join(root, 'ornekler', 'b.md'), 'b');
  assert.notEqual(snapshotKey(root), k1);
});

test('readKnowledgeFile refuses files outside the knowledge set and raw fs errors', (t) => {
  const { root } = fixture(t);

  writeFileSync(join(root, 'README.md'), 'readme');
  writeFileSync(join(root, '.git', 'config'), 'cfg');

  for (const rel of ['.git/config', 'surecler/p.xml', 'README.md', 'referans', 'referans/nope.md', '../nope.md']) {
    const want = rel === '../nope.md' ? 400 : 404;

    assert.throws(() => readKnowledgeFile(root, rel), (e) => e instanceof AppError && e.status === want, rel);
  }

  assert.throws(() => readKnowledgeFile(join(root, 'missing-root'), 'SKILL.md'), (e) => e instanceof AppError && e.status === 404);
});

test('dangling symlinks are skipped by list and snapshotKey', (t) => {
  const { root } = fixture(t);

  symlinkSync(join(root, 'gone.md'), join(root, 'referans', 'broken.md'));

  assert.deepEqual(listKnowledgeFiles(root), ['SKILL.md', 'ornekler/a.md', 'ortamlar/x.md', 'referans/r.md']);
  assert.doesNotThrow(() => snapshotKey(root));
});
