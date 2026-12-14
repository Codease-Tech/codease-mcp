import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { rootDir, findEnvironment, readEnvironments, readToken, deleteToken, writeToken } from '../src/config.ts';
import { EXAMPLE_ENVIRONMENTS, tempRoot } from './support.ts';

test('without environments.json: empty list and an error naming the file', () => {
  tempRoot();
  assert.deepEqual(readEnvironments(), []);
  assert.throws(() => findEnvironment('x'), /environments\.json/);
});

test('a trailing / is added to the address', () => {
  tempRoot(EXAMPLE_ENVIRONMENTS);
  assert.equal(findEnvironment('metropol').address, 'https://ornek.codease.io/');
  assert.equal(findEnvironment('metropol').user, 'ad.soyad');
});

test('an http address is rejected, http://localhost is accepted', () => {
  tempRoot({ environments: { a: { address: 'http://ornek.codease.io/' } } });
  assert.throws(() => readEnvironments(), /https/);
  tempRoot({ environments: { a: { address: 'http://localhost:8080' } } });
  assert.equal(findEnvironment('a').address, 'http://localhost:8080/');
});

test('a path, query or credentials in the address are rejected', () => {
  tempRoot({ environments: { a: { address: 'https://u:p@ornek.codease.io/' } } });
  assert.throws(() => readEnvironments(), /plain site address/);
  tempRoot({ environments: { a: { address: 'https://ornek.codease.io/app/' } } });
  assert.throws(() => readEnvironments(), /site root/);
});

test('an unknown environment lists the defined names', () => {
  tempRoot(EXAMPLE_ENVIRONMENTS);
  assert.throws(() => findEnvironment('missing'), /metropol/);
});

test('environment names are matched case-insensitively', () => {
  tempRoot(EXAMPLE_ENVIRONMENTS);
  assert.equal(findEnvironment('Metropol').name, 'metropol');
});

test('a token is written, read and deleted; file mode 0600', () => {
  tempRoot(EXAMPLE_ENVIRONMENTS);
  assert.equal(readToken('metropol'), null);
  writeToken('metropol', 'T');
  writeToken('other', 'B');
  assert.equal(readToken('metropol'), 'T');
  assert.equal(readToken('Metropol'), 'T');

  if (process.platform !== 'win32') assert.equal(statSync(join(rootDir(), 'tokens.json')).mode & 0o777, 0o600);

  deleteToken('metropol');
  assert.equal(readToken('metropol'), null);
  assert.equal(readToken('other'), 'B');
});

test('a corrupt environments.json gives an error naming the file path', () => {
  const root = tempRoot('{ corrupt');
  assert.throws(() => readEnvironments(), (e: Error) => e.message.includes(join(root, 'environments.json')));
});

// --- Phase 2 ---

test('writeFolders is read; empty list when absent; error when not an array', () => {
  tempRoot({ environments: { a: { address: 'https://a.codease.io/', writeFolders: ['MCP Test', '  ', 'HR / Test'] }, b: { address: 'https://b.codease.io/' } } });
  assert.deepEqual(findEnvironment('a').writeFolders, ['MCP Test', 'HR / Test']);
  assert.deepEqual(findEnvironment('b').writeFolders, []);

  tempRoot({ environments: { a: { address: 'https://a.codease.io/', writeFolders: 'MCP Test' } } });
  assert.throws(() => readEnvironments(), /writeFolders/);
});
