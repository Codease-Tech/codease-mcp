import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { Environment } from '../src/config.ts';
import { savePulledFile, safeName, readProvenance } from '../src/workspace.ts';
import type { Process, Version } from '../src/codease/platform.ts';
import { tempRoot } from './support.ts';

const ENVIRONMENT: Environment = { name: 'metropol', address: 'https://ornek.codease.io/', writeFolders: [] };
const PROCESS: Process = { id: 'aaaaaaaa-1111-2222-3333-444444444444', name: 'Çözüm Merkezi', folderId: 'k', folderPath: 'Müşteri' };
const VERSION: Version = { id: 'bbbbbbbb-1111-2222-3333-444444444444', processId: PROCESS.id, number: '3.0.0', state: 'Active', description: '', editable: true, lastModified: '2026-11-20T10:00:00+03:00', lastModifiedBy: 'Ayşe' };
const XML = '<ProcessDefinition Version="4">\n  <Pools/>\n</ProcessDefinition>';
const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

test('safeName folds Turkish letters and drops separators', () => {
  assert.equal(safeName('Çözüm Merkezi / Şikâyet: v2'), 'cozum-merkezi-sikayet-v2');
  assert.equal(safeName('../../etc'), 'etc');
  assert.equal(safeName('   '), 'process');
  assert.equal(safeName('IŞIK İĞNE ığü'), 'isik-igne-igu');
  assert.ok(safeName('a'.repeat(300)).length <= 60);
});

test('the file and its provenance are written; the provenance hash matches the file', () => {
  const root = tempRoot();
  const s = savePulledFile(ENVIRONMENT, PROCESS, VERSION, XML, new Date('2026-11-28T09:00:00Z'));

  assert.equal(s.file, join(root, 'work', 'metropol', 'cozum-merkezi-aaaaaaaa', 'v3.0.0-bbbbbbbb.xml'));
  assert.equal(s.note, null);
  assert.equal(readFileSync(s.file, 'utf8'), XML);

  const provenance = readProvenance(s.file);

  assert.deepEqual(provenance, {
    environment: 'metropol',
    address: 'https://ornek.codease.io/',
    processId: PROCESS.id,
    processName: 'Çözüm Merkezi',
    versionId: VERSION.id,
    versionNumber: '3.0.0',
    state: 'Active',
    lastModified: '2026-11-20T10:00:00+03:00',
    pulledAt: '2026-11-28T09:00:00.000Z',
    sha256: sha(XML),
  });
});

test('two processes with the same name go to separate folders', () => {
  tempRoot();
  const a = savePulledFile(ENVIRONMENT, PROCESS, VERSION, XML);
  const b = savePulledFile(ENVIRONMENT, { ...PROCESS, id: 'cccccccc-1111-2222-3333-444444444444' }, VERSION, XML);

  assert.notEqual(dirname(a.file), dirname(b.file));
});

test('an unchanged file is overwritten by a new pull', () => {
  tempRoot();
  const first = savePulledFile(ENVIRONMENT, PROCESS, VERSION, XML);
  const newText = XML.replace('Pools', 'Pools2');
  const second = savePulledFile(ENVIRONMENT, PROCESS, VERSION, newText);

  assert.equal(second.file, first.file);
  assert.equal(second.note, null);
  assert.equal(readFileSync(first.file, 'utf8'), newText);
  assert.equal(readProvenance(first.file)?.sha256, sha(newText));
  assert.equal(readdirSync(dirname(first.file)).filter((f) => f.endsWith('.xml')).length, 1);
});

test('a locally edited file is not overwritten', () => {
  tempRoot();
  const first = savePulledFile(ENVIRONMENT, PROCESS, VERSION, XML);

  writeFileSync(first.file, XML + '<!-- by hand -->');

  const second = savePulledFile(ENVIRONMENT, PROCESS, VERSION, XML, new Date(2026, 10, 28, 14, 5, 9));

  assert.equal(readFileSync(first.file, 'utf8'), XML + '<!-- by hand -->');
  assert.notEqual(second.file, first.file);
  assert.match(second.file, /v3\.0\.0-bbbbbbbb-20261128-140509\.xml$/);
  assert.equal(readFileSync(second.file, 'utf8'), XML);
  assert.equal(readProvenance(second.file)?.sha256, sha(XML));
  assert.match(second.note ?? '', /locally edited/);
  assert.ok((second.note ?? '').includes(first.file));
});

test('a file whose provenance is broken is not overwritten either', () => {
  tempRoot();
  const first = savePulledFile(ENVIRONMENT, PROCESS, VERSION, XML);

  writeFileSync(first.provenanceFile, '{ corrupt');

  const second = savePulledFile(ENVIRONMENT, PROCESS, VERSION, XML);

  assert.notEqual(second.file, first.file);
});

test('a target inside a git repository is rejected', () => {
  const store = mkdtempSync(join(tmpdir(), 'codease-mcp-repo-'));

  mkdirSync(join(store, '.git'));
  process.env.CODEASE_MCP_HOME = join(store, 'sub', 'home');

  assert.throws(() => savePulledFile(ENVIRONMENT, PROCESS, VERSION, XML), /git/);
});

test('readProvenance returns null for a file without provenance', () => {
  const root = tempRoot();
  const file = join(root, 'foreign.xml');

  writeFileSync(file, XML);
  assert.equal(readProvenance(file), null);
  assert.equal(readProvenance(join(root, 'does-not-exist.xml')), null);
});

test('the XML bytes are written unchanged', () => {
  tempRoot();
  const raw = '﻿<ProcessDefinition>\r\n  <A>İş</A>  \r\n</ProcessDefinition>\r\n';
  const s = savePulledFile(ENVIRONMENT, PROCESS, VERSION, raw);

  assert.ok(readFileSync(s.file).equals(Buffer.from(raw, 'utf8')));
});

test('ids and numbers from the server cannot break out of the file path', () => {
  const root = tempRoot();
  const s = savePulledFile(ENVIRONMENT, { ...PROCESS, id: '../../x' }, { ...VERSION, id: '../../y', number: '../1' }, XML);

  assert.ok(s.file.startsWith(join(root, 'work', 'metropol') + '/') || s.file.startsWith(join(root, 'work', 'metropol') + '\\'));
  assert.ok(!s.file.includes('..'));
});
