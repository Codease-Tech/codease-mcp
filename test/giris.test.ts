import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tokenOku } from '../src/ayar.ts';
import { girisYap } from '../src/giris.ts';
import { ORNEK_ORTAMLAR, geciciKok, girisZinciri } from './destek.ts';

const BASE = 'https://ornek.codease.io/';
const KULLANICI = 'user@example.com';
const PAROLA = 'p@ss wörd&1';

test("başarılı giriş token'ı kaydeder", async () => {
  geciciKok(ORNEK_ORTAMLAR);
  const { fetchImpl } = girisZinciri(BASE);

  await girisYap('metropol', KULLANICI, PAROLA, fetchImpl);

  assert.equal(tokenOku('metropol'), 'ABCDEF0123');
});

test('başarısız giriş token yazmaz ve yeniden denemez', async () => {
  geciciKok(ORNEK_ORTAMLAR);
  const { fetchImpl, calls } = girisZinciri(BASE, { fail: true });

  await assert.rejects(girisYap('metropol', KULLANICI, PAROLA, fetchImpl));

  assert.equal(tokenOku('metropol'), null);
  assert.equal(calls.filter((c) => c.method === 'POST' && /oauth\/login$/.test(c.url)).length, 1);
});

test('hata metninde parola geçmez', async () => {
  geciciKok(ORNEK_ORTAMLAR);
  const { fetchImpl } = girisZinciri(BASE, { fail: true });

  await assert.rejects(girisYap('metropol', KULLANICI, PAROLA, fetchImpl), (e: Error) => {
    assert.ok(!e.message.includes(PAROLA));
    assert.ok(!(e.stack ?? '').includes(PAROLA));
    assert.ok(!e.message.includes(encodeURIComponent(PAROLA)));
    return true;
  });
});

test('bilinmeyen ortamda sunucuya hiç gidilmez', async () => {
  geciciKok(ORNEK_ORTAMLAR);
  const { fetchImpl, calls } = girisZinciri(BASE);

  await assert.rejects(girisYap('yok', KULLANICI, PAROLA, fetchImpl), /metropol/);
  assert.equal(calls.length, 0);
});

test('boş kullanıcı adı ya da parola sunucuya gitmeden reddedilir', async () => {
  geciciKok(ORNEK_ORTAMLAR);
  const { fetchImpl, calls } = girisZinciri(BASE);

  await assert.rejects(girisYap('metropol', '', PAROLA, fetchImpl), /boş/);
  await assert.rejects(girisYap('metropol', KULLANICI, '', fetchImpl), /boş/);
  assert.equal(calls.length, 0);
});
