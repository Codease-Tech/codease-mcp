import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loginWithPassword } from '../src/codease/auth.ts';
import { girisZinciri } from './destek.ts';

const BASE = 'https://demo.example/';

const chain = (opts: { fail?: boolean } = {}) => girisZinciri(BASE, opts);

test('şifre ile giriş zinciri: çerezler toplanır, form gönderilir, token alınır', async () => {
  const { fetchImpl, calls } = chain();
  const result = await loginWithPassword('user@example.com', 'p@ss wörd&1', { baseUrl: BASE, fetchImpl });

  assert.equal(result.token, 'ABCDEF0123');
  assert.ok(result.jar.has('.CodEase.Auth'));
  // /app/ sayfası indirilmez; zincir yönlendirmede durur
  assert.ok(!calls.some((c) => c.url === `${BASE}app/`));
});

test('eski .NET Framework sürümü: .ASPXAUTH çerezi de kabul edilir', async () => {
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

test('yanlış şifre: sayfadaki hata mesajı 401 olarak döner', async () => {
  const { fetchImpl } = chain({ fail: true });

  await assert.rejects(loginWithPassword('user@example.com', 'p@ss wörd&1', { baseUrl: BASE, fetchImpl }), (e: Error & { status?: number }) => {
    assert.equal(e.status, 401);
    assert.match(e.message, /Invalid user name or password/);
    return true;
  });
});
