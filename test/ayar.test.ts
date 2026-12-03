import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { kokDizin, ortamBul, ortamlariOku, tokenOku, tokenSil, tokenYaz } from '../src/ayar.ts';
import { ORNEK_ORTAMLAR, geciciKok } from './destek.ts';

test('ortamlar.json yoksa boş liste ve dosyayı söyleyen hata', () => {
  geciciKok();
  assert.deepEqual(ortamlariOku(), []);
  assert.throws(() => ortamBul('x'), /ortamlar\.json/);
});

test('adres sonuna / eklenir', () => {
  geciciKok(ORNEK_ORTAMLAR);
  assert.equal(ortamBul('metropol').adres, 'https://ornek.codease.io/');
  assert.equal(ortamBul('metropol').kullanici, 'ad.soyad');
});

test('http adresi reddedilir, http://localhost kabul edilir', () => {
  geciciKok({ ortamlar: { a: { adres: 'http://ornek.codease.io/' } } });
  assert.throws(() => ortamlariOku(), /https/);
  geciciKok({ ortamlar: { a: { adres: 'http://localhost:8080' } } });
  assert.equal(ortamBul('a').adres, 'http://localhost:8080/');
});

test('adresteki yol, sorgu ve kimlik bilgisi reddedilir', () => {
  geciciKok({ ortamlar: { a: { adres: 'https://u:p@ornek.codease.io/' } } });
  assert.throws(() => ortamlariOku(), /adres/);
  geciciKok({ ortamlar: { a: { adres: 'https://ornek.codease.io/app/' } } });
  assert.throws(() => ortamlariOku(), /kök/);
});

test('bilinmeyen ortam, tanımlı adları sayar', () => {
  geciciKok(ORNEK_ORTAMLAR);
  assert.throws(() => ortamBul('yok'), /metropol/);
});

test('ortam adı büyük/küçük harfe duyarsız bulunur', () => {
  geciciKok(ORNEK_ORTAMLAR);
  assert.equal(ortamBul('Metropol').ad, 'metropol');
});

test('token yazılır, okunur, silinir; dosya izni 0600', () => {
  geciciKok(ORNEK_ORTAMLAR);
  assert.equal(tokenOku('metropol'), null);
  tokenYaz('metropol', 'T');
  tokenYaz('baska', 'B');
  assert.equal(tokenOku('metropol'), 'T');
  assert.equal(tokenOku('Metropol'), 'T');

  if (process.platform !== 'win32') assert.equal(statSync(join(kokDizin(), 'tokenlar.json')).mode & 0o777, 0o600);

  tokenSil('metropol');
  assert.equal(tokenOku('metropol'), null);
  assert.equal(tokenOku('baska'), 'B');
});

test('bozuk ortamlar.json, dosya yolunu söyleyen hata verir', () => {
  const kok = geciciKok('{ bozuk');
  assert.throws(() => ortamlariOku(), (e: Error) => e.message.includes(join(kok, 'ortamlar.json')));
});

// --- Aşama 2 ---

test('yazmaKlasorleri okunur; yoksa boş listedir; dizi değilse hata', () => {
  geciciKok({ ortamlar: { a: { adres: 'https://a.codease.io/', yazmaKlasorleri: ['MCP Deneme', '  ', 'İK / Deneme'] }, b: { adres: 'https://b.codease.io/' } } });
  assert.deepEqual(ortamBul('a').yazmaKlasorleri, ['MCP Deneme', 'İK / Deneme']);
  assert.deepEqual(ortamBul('b').yazmaKlasorleri, []);

  geciciKok({ ortamlar: { a: { adres: 'https://a.codease.io/', yazmaKlasorleri: 'MCP Deneme' } } });
  assert.throws(() => ortamlariOku(), /yazmaKlasorleri/);
});
