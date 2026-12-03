import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { Ortam } from '../src/ayar.ts';
import { dosyaKaydet, guvenliAd, kunyeOku } from '../src/calisma.ts';
import type { Surec, Surum } from '../src/codease/platform.ts';
import { geciciKok } from './destek.ts';

const ORTAM: Ortam = { ad: 'metropol', adres: 'https://ornek.codease.io/', yazmaKlasorleri: [] };
const SUREC: Surec = { id: 'aaaaaaaa-1111-2222-3333-444444444444', ad: 'Çözüm Merkezi', klasorId: 'k', klasorYolu: 'Müşteri' };
const SURUM: Surum = { id: 'bbbbbbbb-1111-2222-3333-444444444444', surecId: SUREC.id, no: '3.0.0', durum: 'Active', aciklama: '', duzenlenebilir: true, sonDegisiklik: '2026-11-20T10:00:00+03:00', sonDegistiren: 'Ayşe' };
const XML = '<ProcessDefinition Version="4">\n  <Pools/>\n</ProcessDefinition>';
const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

test('güvenli ad Türkçe harfleri sadeleştirir, ayraçları atar', () => {
  assert.equal(guvenliAd('Çözüm Merkezi / Şikâyet: v2'), 'cozum-merkezi-sikayet-v2');
  assert.equal(guvenliAd('../../etc'), 'etc');
  assert.equal(guvenliAd('   '), 'surec');
  assert.equal(guvenliAd('IŞIK İĞNE ığü'), 'isik-igne-igu');
  assert.ok(guvenliAd('a'.repeat(300)).length <= 60);
});

test('dosya ve künye yazılır; künyedeki özet dosyayla uyuşur', () => {
  const kok = geciciKok();
  const s = dosyaKaydet(ORTAM, SUREC, SURUM, XML, new Date('2026-11-28T09:00:00Z'));

  assert.equal(s.dosya, join(kok, 'calisma', 'metropol', 'cozum-merkezi-aaaaaaaa', 'v3.0.0-bbbbbbbb.xml'));
  assert.equal(s.not, null);
  assert.equal(readFileSync(s.dosya, 'utf8'), XML);

  const kunye = kunyeOku(s.dosya);

  assert.deepEqual(kunye, {
    ortam: 'metropol',
    adres: 'https://ornek.codease.io/',
    surecId: SUREC.id,
    surecAdi: 'Çözüm Merkezi',
    surumId: SURUM.id,
    surumNo: '3.0.0',
    durum: 'Active',
    sonDegisiklik: '2026-11-20T10:00:00+03:00',
    cekilmeZamani: '2026-11-28T09:00:00.000Z',
    sha256: sha(XML),
  });
});

test('aynı adlı iki süreç ayrı klasöre düşer', () => {
  geciciKok();
  const a = dosyaKaydet(ORTAM, SUREC, SURUM, XML);
  const b = dosyaKaydet(ORTAM, { ...SUREC, id: 'cccccccc-1111-2222-3333-444444444444' }, SURUM, XML);

  assert.notEqual(dirname(a.dosya), dirname(b.dosya));
});

test('değişmemiş dosyanın üzerine yeniden çekilir', () => {
  geciciKok();
  const ilk = dosyaKaydet(ORTAM, SUREC, SURUM, XML);
  const yeni = XML.replace('Pools', 'Pools2');
  const ikinci = dosyaKaydet(ORTAM, SUREC, SURUM, yeni);

  assert.equal(ikinci.dosya, ilk.dosya);
  assert.equal(ikinci.not, null);
  assert.equal(readFileSync(ilk.dosya, 'utf8'), yeni);
  assert.equal(kunyeOku(ilk.dosya)?.sha256, sha(yeni));
  assert.equal(readdirSync(dirname(ilk.dosya)).filter((f) => f.endsWith('.xml')).length, 1);
});

test('yerelde düzenlenmiş dosyanın üzerine yazılmaz', () => {
  geciciKok();
  const ilk = dosyaKaydet(ORTAM, SUREC, SURUM, XML);

  writeFileSync(ilk.dosya, XML + '<!-- elle -->');

  const ikinci = dosyaKaydet(ORTAM, SUREC, SURUM, XML, new Date(2026, 10, 28, 14, 5, 9));

  assert.equal(readFileSync(ilk.dosya, 'utf8'), XML + '<!-- elle -->');
  assert.notEqual(ikinci.dosya, ilk.dosya);
  assert.match(ikinci.dosya, /v3\.0\.0-bbbbbbbb-20261128-140509\.xml$/);
  assert.equal(readFileSync(ikinci.dosya, 'utf8'), XML);
  assert.equal(kunyeOku(ikinci.dosya)?.sha256, sha(XML));
  assert.match(ikinci.not ?? '', /düzenlenmiş/);
  assert.ok((ikinci.not ?? '').includes(ilk.dosya));
});

test('künyesi silinmiş dosyanın üzerine de yazılmaz', () => {
  geciciKok();
  const ilk = dosyaKaydet(ORTAM, SUREC, SURUM, XML);

  writeFileSync(ilk.kunyeDosyasi, '{ bozuk');

  const ikinci = dosyaKaydet(ORTAM, SUREC, SURUM, XML);

  assert.notEqual(ikinci.dosya, ilk.dosya);
});

test('hedef bir git deposunun içindeyse reddedilir', () => {
  const depo = mkdtempSync(join(tmpdir(), 'codease-mcp-depo-'));

  mkdirSync(join(depo, '.git'));
  process.env.CODEASE_MCP_HOME = join(depo, 'alt', 'ev');

  assert.throws(() => dosyaKaydet(ORTAM, SUREC, SURUM, XML), /git/);
});

test('künyesi olmayan dosya için kunyeOku null döner', () => {
  const kok = geciciKok();
  const dosya = join(kok, 'yabanci.xml');

  writeFileSync(dosya, XML);
  assert.equal(kunyeOku(dosya), null);
  assert.equal(kunyeOku(join(kok, 'hic-yok.xml')), null);
});

test('XML baytları değiştirilmeden yazılır', () => {
  geciciKok();
  const ham = '﻿<ProcessDefinition>\r\n  <A>İş</A>  \r\n</ProcessDefinition>\r\n';
  const s = dosyaKaydet(ORTAM, SUREC, SURUM, ham);

  assert.ok(readFileSync(s.dosya).equals(Buffer.from(ham, 'utf8')));
});

test('sunucudan gelen kimlik ve numara dosya yolunu kıramaz', () => {
  const kok = geciciKok();
  const s = dosyaKaydet(ORTAM, { ...SUREC, id: '../../x' }, { ...SURUM, id: '../../y', no: '../1' }, XML);

  assert.ok(s.dosya.startsWith(join(kok, 'calisma', 'metropol') + '/') || s.dosya.startsWith(join(kok, 'calisma', 'metropol') + '\\'));
  assert.ok(!s.dosya.includes('..'));
});
