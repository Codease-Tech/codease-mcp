import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readToken } from '../src/config.ts';
import { loginAndStore } from '../src/login.ts';
import { EXAMPLE_ENVIRONMENTS, tempRoot, loginChain } from './support.ts';

const BASE = 'https://ornek.codease.io/';
const USER = 'user@example.com';
const PASSWORD = 'p@ss wörd&1';

test('a successful login stores the token', async () => {
  tempRoot(EXAMPLE_ENVIRONMENTS);
  const { fetchImpl } = loginChain(BASE);

  await loginAndStore('metropol', USER, PASSWORD, fetchImpl);

  assert.equal(readToken('metropol'), 'ABCDEF0123');
});

test('a failed login writes no token and does not retry', async () => {
  tempRoot(EXAMPLE_ENVIRONMENTS);
  const { fetchImpl, calls } = loginChain(BASE, { fail: true });

  await assert.rejects(loginAndStore('metropol', USER, PASSWORD, fetchImpl));

  assert.equal(readToken('metropol'), null);
  assert.equal(calls.filter((c) => c.method === 'POST' && /oauth\/login$/.test(c.url)).length, 1);
});

test('the error text does not contain the password', async () => {
  tempRoot(EXAMPLE_ENVIRONMENTS);
  const { fetchImpl } = loginChain(BASE, { fail: true });

  await assert.rejects(loginAndStore('metropol', USER, PASSWORD, fetchImpl), (e: Error) => {
    assert.ok(!e.message.includes(PASSWORD));
    assert.ok(!(e.stack ?? '').includes(PASSWORD));
    assert.ok(!e.message.includes(encodeURIComponent(PASSWORD)));
    return true;
  });
});

test('for an unknown environment the server is never contacted', async () => {
  tempRoot(EXAMPLE_ENVIRONMENTS);
  const { fetchImpl, calls } = loginChain(BASE);

  await assert.rejects(loginAndStore('missing', USER, PASSWORD, fetchImpl), /metropol/);
  assert.equal(calls.length, 0);
});

test('an empty user name or password is rejected without contacting the server', async () => {
  tempRoot(EXAMPLE_ENVIRONMENTS);
  const { fetchImpl, calls } = loginChain(BASE);

  await assert.rejects(loginAndStore('metropol', '', PASSWORD, fetchImpl), /empty/);
  await assert.rejects(loginAndStore('metropol', USER, '', fetchImpl), /empty/);
  assert.equal(calls.length, 0);
});
