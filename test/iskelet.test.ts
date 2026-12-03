import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { iskeletCikar, iskeletMetni, type Iskelet } from '../src/iskelet.ts';

const ornek = readFileSync(fileURLToPath(new URL('./ornek/kucuk-surec.xml', import.meta.url)), 'utf8');
// İsteğe bağlı: gerçek süreç XML'lerinin klasörü (CODEASE_SURECLER). Verilmezse bu test atlanır.
const SURECLER = process.env.CODEASE_SURECLER ?? '';
const satirlari = (desen: RegExp): number[] => ornek.split('\n').flatMap((s, i) => (desen.test(s) ? [i + 1] : []));

test('havuz, rol, adım, aksiyon, form sayıları', () => {
  const i = iskeletCikar(ornek);

  assert.equal(i.surumNiteligi, '4');
  assert.equal(i.satirSayisi, ornek.split('\n').length);
  assert.equal(i.havuzlar.length, 1);
  assert.equal(i.havuzlar[0].ad, 'Masraf');
  assert.equal(i.havuzlar[0].kokEleman, 'Masraf');
  assert.equal(i.havuzlar[0].roller.length, 2);
  assert.equal(i.havuzlar[0].adimlar.length, 3);
  assert.equal(i.havuzlar[0].adimlar.flatMap((a) => a.aksiyonlar).length, 4);
  assert.equal(i.havuzlar[0].formlar.length, 1);
  assert.equal(i.semalar[0].tabloSayisi, 2);
  assert.deepEqual(i.ekranlar.map((e) => e.ad), ['Rapor']);
  assert.deepEqual(i.kutuphaneler.map((k) => [k.ad, k.satirSayisi]), [['HR.FindManager', 2]]);
});

test('rota hedefi Guid değil adım adı olarak verilir', () => {
  const [giris, onay] = iskeletCikar(ornek).havuzlar[0].adimlar;

  assert.deepEqual(giris.aksiyonlar.map((a) => [a.baslik, a.sira, a.hedefler]), [
    ['Taslak Kaydet', 0, ['Giris']],
    ['Onaya Gönder', 1, ['Onay']],
  ]);
  assert.deepEqual(onay.aksiyonlar.map((a) => a.hedefler), [['Odeme'], ['Giris']]);
});

test('hedefi bulunamayan rota uyarılara düşer', () => {
  const i = iskeletCikar(ornek.replace('Target="30000000-0000-0000-0000-000000000003"', 'Target="99999999-0000-0000-0000-000000000000"'));

  assert.ok(i.uyarilar.some((u) => /Onayla/.test(u) && /99999999/.test(u)));
});

test('adımın rolü rol adıyla verilir; başlatıcı işaretlenir', () => {
  const adimlar = iskeletCikar(ornek).havuzlar[0].adimlar;

  assert.deepEqual(adimlar.map((a) => [a.ad, a.baslik, a.rol, a.baslatici, a.tip]), [
    ['Giris', 'Masraf Girişi', null, true, 'Normal'],
    ['Onay', 'Yönetici Onayı', 'Yonetici', false, 'Normal'],
    ['Odeme', 'Muhasebe İşlemleri', 'Muhasebe', false, 'Normal'],
  ]);
});

test('satır numaraları dosyadaki gerçek satırı gösterir', () => {
  const h = iskeletCikar(ornek).havuzlar[0];

  assert.deepEqual(h.adimlar.map((a) => a.satir), satirlari(/^\s*<Task /));
  assert.deepEqual(h.adimlar.flatMap((a) => a.aksiyonlar.map((x) => x.satir)), satirlari(/^\s*<Action /));
  assert.deepEqual(h.roller.map((r) => r.satir), satirlari(/^\s*<Role /));
  assert.deepEqual(h.formlar.map((f) => f.satir), satirlari(/^\s*<Form /));
  assert.equal(h.satir, satirlari(/^\s*<Pool /)[0]);
});

test('yalnızca dolu betikler, yeri ve satır sayısıyla listelenir', () => {
  const h = iskeletCikar(ornek).havuzlar[0];
  const [giris, onay, odeme] = h.adimlar;

  assert.deepEqual(giris.betikler, []);
  assert.deepEqual(odeme.betikler, []);
  assert.deepEqual(onay.betikler.map((b) => [b.tur, b.satirSayisi]), [
    ['PreWork', 4],
    ['PostWork', 1],
    ['Aksiyon "Onayla" / AutoSelectRuleScript', 1],
    ['Aksiyon "Onayla" / Rota → Odeme / ValidationScript', 1],
  ]);
  assert.equal(onay.betikler[0].satir, satirlari(/var toplam/)[0]);
  assert.deepEqual(h.betikler.map((b) => [b.tur, b.satirSayisi]), [['ExecutionWork', 2], ['Rol "Yonetici" / Identity', 1], ['Form "AnaForm" / Script', 1]]);
});

test('metin çıktısı betik gövdesi içermez, yerleri içerir', () => {
  const metin = iskeletMetni(iskeletCikar(ornek));

  assert.ok(!metin.includes('$Xml'));
  assert.ok(!metin.includes('$Database'));
  assert.match(metin, /Masraf Girişi/);
  assert.match(metin, /PreWork/);
  assert.match(metin, /→ Odeme/);
  assert.match(metin, /HR\.FindManager/);
});

test('zamanlanmış görev ya da olay dinleyicisi varsa uyarılara yazılır', () => {
  const zamanli = iskeletCikar(ornek.replace('<Evaluation Enabled2="False"', '<Evaluation Enabled2="True"').replace('<Schedule Name="" />', '<Schedule Name="Gece İşi" />'));

  assert.ok(zamanli.uyarilar.some((u) => /zamanlanmış/i.test(u) && /Gece İşi/.test(u) && /Giris/.test(u)));

  const olayli = iskeletCikar(ornek.replace('<EventName />', '<EventName>MailGeldi</EventName>'));

  assert.ok(olayli.uyarilar.some((u) => /olay/i.test(u) && /MailGeldi/.test(u)));
  assert.equal(iskeletCikar(ornek).uyarilar.length, 0);
});

test('bozuk XML satır numaralı hata verir', () => {
  assert.throws(() => iskeletCikar('<ProcessDefinition>\n<a>\n<b></a>\n</ProcessDefinition>'), /satır \d+/);
  assert.throws(() => iskeletCikar(''), /XML/);
  assert.throws(() => iskeletCikar('bu xml değil'), /XML/);
});

test('kök ProcessDefinition değilse hata verir', () => {
  assert.throws(() => iskeletCikar('<x/>'), /ProcessDefinition/);
});

function buyukIskelet(): Iskelet {
  const tek = iskeletCikar(ornek).havuzlar[0];
  const adimlar = Array.from({ length: 30 }, (_, n) => ({ ...tek.adimlar[1], ad: `Adim${n}` }));

  return {
    ...iskeletCikar(ornek),
    havuzlar: Array.from({ length: 40 }, (_, n) => ({ ...tek, ad: `Havuz ${n}`, adimlar })),
  };
}

test('metin çıktısı 20 000 karakteri geçmez; geçerse havuz seçilmesini söyler', () => {
  const metin = iskeletMetni(buyukIskelet());

  assert.ok(metin.length <= 20_000);
  assert.match(metin, /havuz/i);
  assert.match(metin, /Havuz 39/);
  assert.ok(!metin.includes('Adim29'));
});

test('havuz seçeneği yalnız o havuzu yazar', () => {
  const metin = iskeletMetni(buyukIskelet(), { havuz: 'havuz 7' });

  assert.match(metin, /Havuz 7/);
  assert.match(metin, /Adim29/);
  assert.ok(!metin.includes('Havuz 8"'));
  assert.ok(metin.length <= 20_000);
  assert.match(iskeletMetni(buyukIskelet(), { havuz: 'yok' }), /bulunamadı/);
});

test('gerçek süreç dosyalarının hepsi hatasız işlenir', { skip: !SURECLER || !existsSync(SURECLER) }, () => {
  const dosyalar = readdirSync(SURECLER).filter((f) => f.endsWith('.xml'));

  assert.ok(dosyalar.length > 0);

  for (const dosya of dosyalar) {
    const xml = readFileSync(join(SURECLER, dosya), 'utf8');
    const i = iskeletCikar(xml);
    const metin = iskeletMetni(i);

    assert.ok(i.havuzlar.length + i.ekranlar.length + i.kutuphaneler.length > 0, dosya);
    assert.ok(metin.length <= 20_000, dosya);
    assert.equal(i.havuzlar.flatMap((h) => h.adimlar).length, (xml.match(/<Task /g) ?? []).length, dosya);
    assert.equal(i.havuzlar.flatMap((h) => h.adimlar.flatMap((a) => a.aksiyonlar)).length, (xml.match(/<Action /g) ?? []).length, dosya);
  }
});

test('başında BOM olan dosya işlenir', () => {
  assert.equal(iskeletCikar('﻿' + ornek).havuzlar.length, 1);
});

// --- Aşama 2 ---

test('zamanlanmış görev ve olay dinleyicisi yapısal olarak da verilir', async () => {
  const { betikMetinleri } = await import('../src/iskelet.ts');
  const temiz = iskeletCikar(ornek);

  assert.deepEqual([temiz.zamanlanmis, temiz.olaylar], [[], []]);

  const zamanli = iskeletCikar(ornek.replace('<Evaluation Enabled2="False"', '<Evaluation Enabled2="True"'));

  assert.equal(zamanli.zamanlanmis.length, 1);
  assert.match(zamanli.zamanlanmis[0], /Giris/);
  assert.equal(iskeletCikar(ornek.replace('<EventName />', '<EventName>MailGeldi</EventName>')).olaylar.length, 1);

  const metinler = betikMetinleri(ornek);

  assert.equal(metinler.length, 8);
  assert.ok(metinler.includes("$Xml.Bind('Toplam', function () { });"));
  assert.deepEqual(betikMetinleri(ornek.replace(/\n/g, '\r\n')), metinler);
});

test('zamanlanmış görev: sunucunun etkin saydığı bütün biçimler yakalanır', () => {
  const ev = (yeni: string): string[] => iskeletCikar(ornek.replace(/<Evaluation Enabled2="False" RunImmediately="False">([\s\S]*?)<\/Evaluation>/, yeni)).zamanlanmis;
  const betikli = '<Schedule Name="" /><Operation><Content><![CDATA[calis();]]></Content></Operation>';
  const bos = '<Schedule Name="" /><Operation><Content /></Operation>';

  assert.equal(ev(`<Evaluation Enabled2=" True ">${bos}</Evaluation>`).length, 1);
  assert.equal(ev(`<Evaluation>${betikli}</Evaluation>`).length, 1);
  assert.equal(ev(`<Evaluation Enabled="True">${betikli}</Evaluation>`).length, 1);
  assert.equal(ev(`<Evaluation Enabled="False">${betikli}</Evaluation>`).length, 0);
  assert.equal(ev(`<Evaluation>${bos}</Evaluation>`).length, 0);
  assert.equal(ev(`<Evaluation Enabled2="false">${betikli}</Evaluation>`).length, 0);
  assert.equal(ev(`<Evaluation Enabled2="belirsiz">${bos}</Evaluation>`).length, 1);
  assert.equal(iskeletCikar(ornek.replace('<User Role="" Form="40000000-0000-0000-0000-000000000001" />', `<User Role="" Form="40000000-0000-0000-0000-000000000001"><Evaluation>${betikli}</Evaluation></User>`)).zamanlanmis.length, 1);
});
