import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loginWithPassword } from '../src/codease/auth.ts';
import { loginChain } from './support.ts';

const BASE = 'https://demo.example/';

const chain = (opts: { fail?: boolean } = {}) => loginChain(BASE, opts);

test('password login chain: cookies are collected, the form is submitted, a token is obtained', async () => {
  const { fetchImpl, calls } = chain();
  const result = await loginWithPassword('user@example.com', 'p@ss wörd&1', { baseUrl: BASE, fetchImpl });

  assert.equal(result.token, 'ABCDEF0123');
  assert.ok(result.jar.has('.CodEase.Auth'));
  // the /app/ page is not downloaded; the chain stops at the redirect
  assert.ok(!calls.some((c) => c.url === `${BASE}app/`));
});

test('old .NET Framework version: the .ASPXAUTH cookie is accepted too', async () => {
  process.env.TEST_AUTH_COOKIE = '.ASPXAUTH';

  try {
    const { fetchImpl } = chain();
    const result = await loginWithPassword('user@example.com', 'p@ss wörd&1', { baseUrl: BASE, fetchImpl });

    assert.equal(result.token, 'ABCDEF0123');
    assert.ok(result.jar.has('.ASPXAUTH'));
  } finally {
    delete process.env.TEST_AUTH_COOKIE;
  }
});

test('wrong password: the error message on the page is returned as 401', async () => {
  const { fetchImpl } = chain({ fail: true });

  await assert.rejects(loginWithPassword('user@example.com', 'p@ss wörd&1', { baseUrl: BASE, fetchImpl }), (e: Error & { status?: number }) => {
    assert.equal(e.status, 401);
    assert.match(e.message, /Invalid user name or password/);
    return true;
  });
});
