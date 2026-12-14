import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { extractOutline, outlineText, type Outline } from '../src/outline.ts';

const example = readFileSync(fileURLToPath(new URL('./fixtures/small-process.xml', import.meta.url)), 'utf8');
// Optional: a folder of real process XMLs (CODEASE_PROCESSES). Without it this test is skipped.
const PROCESSES = process.env.CODEASE_PROCESSES ?? '';
const linesOf = (pattern: RegExp): number[] => example.split('\n').flatMap((s, i) => (pattern.test(s) ? [i + 1] : []));

test('pool, role, step, action and form counts', () => {
  const i = extractOutline(example);

  assert.equal(i.versionAttribute, '4');
  assert.equal(i.lineCount, example.split('\n').length);
  assert.equal(i.pools.length, 1);
  assert.equal(i.pools[0].name, 'Masraf');
  assert.equal(i.pools[0].rootElement, 'Masraf');
  assert.equal(i.pools[0].roles.length, 2);
  assert.equal(i.pools[0].steps.length, 3);
  assert.equal(i.pools[0].steps.flatMap((a) => a.actions).length, 4);
  assert.equal(i.pools[0].forms.length, 1);
  assert.equal(i.schemas[0].tableCount, 2);
  assert.deepEqual(i.screens.map((e) => e.name), ['Rapor']);
  assert.deepEqual(i.libraries.map((k) => [k.name, k.lineCount]), [['HR.FindManager', 2]]);
});

test('a route target is given as a step name, not a Guid', () => {
  const [input, confirmed] = extractOutline(example).pools[0].steps;

  assert.deepEqual(input.actions.map((a) => [a.caption, a.order, a.targets]), [
    ['Taslak Kaydet', 0, ['Giris']],
    ['Onaya Gönder', 1, ['Onay']],
  ]);
  assert.deepEqual(confirmed.actions.map((a) => a.targets), [['Odeme'], ['Giris']]);
});

test('a route whose target is missing becomes a warning', () => {
  const i = extractOutline(example.replace('Target="30000000-0000-0000-0000-000000000003"', 'Target="99999999-0000-0000-0000-000000000000"'));

  assert.ok(i.warnings.some((u) => /Onayla/.test(u) && /99999999/.test(u)));
});

test('a step role is given by role name; the initiator is marked', () => {
  const steps = extractOutline(example).pools[0].steps;

  assert.deepEqual(steps.map((a) => [a.name, a.caption, a.role, a.initiator, a.kind]), [
    ['Giris', 'Masraf Girişi', null, true, 'Normal'],
    ['Onay', 'Yönetici Onayı', 'Yonetici', false, 'Normal'],
    ['Odeme', 'Muhasebe İşlemleri', 'Muhasebe', false, 'Normal'],
  ]);
});

test('line numbers point to the real line in the file', () => {
  const h = extractOutline(example).pools[0];

  assert.deepEqual(h.steps.map((a) => a.line), linesOf(/^\s*<Task /));
  assert.deepEqual(h.steps.flatMap((a) => a.actions.map((x) => x.line)), linesOf(/^\s*<Action /));
  assert.deepEqual(h.roles.map((r) => r.line), linesOf(/^\s*<Role /));
  assert.deepEqual(h.forms.map((f) => f.line), linesOf(/^\s*<Form /));
  assert.equal(h.line, linesOf(/^\s*<Pool /)[0]);
});

test('only non-empty scripts are listed, with location and line count', () => {
  const h = extractOutline(example).pools[0];
  const [input, confirmed, payment] = h.steps;

  assert.deepEqual(input.scripts, []);
  assert.deepEqual(payment.scripts, []);
  assert.deepEqual(confirmed.scripts.map((b) => [b.type, b.lineCount]), [
    ['PreWork', 4],
    ['PostWork', 1],
    ['Action "Onayla" / AutoSelectRuleScript', 1],
    ['Action "Onayla" / Route → Odeme / ValidationScript', 1],
  ]);
  assert.equal(confirmed.scripts[0].line, linesOf(/var toplam/)[0]);
  assert.deepEqual(h.scripts.map((b) => [b.type, b.lineCount]), [['ExecutionWork', 2], ['Role "Yonetici" / Identity', 1], ['Form "AnaForm" / Script', 1]]);
});

test('the text output has script locations but no script bodies', () => {
  const text = outlineText(extractOutline(example));

  assert.ok(!text.includes('$Xml'));
  assert.ok(!text.includes('$Database'));
  assert.match(text, /Masraf Girişi/);
  assert.match(text, /PreWork/);
  assert.match(text, /→ Odeme/);
  assert.match(text, /HR\.FindManager/);
});

test('a scheduled task or event listener is written to the warnings', () => {
  const timed = extractOutline(example.replace('<Evaluation Enabled2="False"', '<Evaluation Enabled2="True"').replace('<Schedule Name="" />', '<Schedule Name="Night Job" />'));

  assert.ok(timed.warnings.some((u) => /scheduled/i.test(u) && /Night Job/.test(u) && /Giris/.test(u)));

  const withEvent = extractOutline(example.replace('<EventName />', '<EventName>MailGeldi</EventName>'));

  assert.ok(withEvent.warnings.some((u) => /event/i.test(u) && /MailGeldi/.test(u)));
  assert.equal(extractOutline(example).warnings.length, 0);
});

test('broken XML gives an error with a line number', () => {
  assert.throws(() => extractOutline('<ProcessDefinition>\n<a>\n<b></a>\n</ProcessDefinition>'), /line \d+/);
  assert.throws(() => extractOutline(''), /XML/);
  assert.throws(() => extractOutline('this is not xml'), /XML/);
});

test('a root other than ProcessDefinition is an error', () => {
  assert.throws(() => extractOutline('<x/>'), /ProcessDefinition/);
});

function bigOutline(): Outline {
  const single = extractOutline(example).pools[0];
  const steps = Array.from({ length: 30 }, (_, n) => ({ ...single.steps[1], name: `Step${n}` }));

  return {
    ...extractOutline(example),
    pools: Array.from({ length: 40 }, (_, n) => ({ ...single, name: `Pool ${n}`, steps })),
  };
}

test('the text output stays within 20,000 characters; beyond that it asks for a pool', () => {
  const text = outlineText(bigOutline());

  assert.ok(text.length <= 20_000);
  assert.match(text, /pool name/i);
  assert.match(text, /Pool 39/);
  assert.ok(!text.includes('Step29'));
});

test('the pool option writes only that pool', () => {
  const text = outlineText(bigOutline(), { pool: 'pool 7' });

  assert.match(text, /Pool 7/);
  assert.match(text, /Step29/);
  assert.ok(!text.includes('Pool 8"'));
  assert.ok(text.length <= 20_000);
  assert.match(outlineText(bigOutline(), { pool: 'missing' }), /no pool named/i);
});

test('all real process files are processed without errors', { skip: !PROCESSES || !existsSync(PROCESSES) }, () => {
  const files = readdirSync(PROCESSES).filter((f) => f.endsWith('.xml'));

  assert.ok(files.length > 0);

  for (const file of files) {
    const xml = readFileSync(join(PROCESSES, file), 'utf8');
    const i = extractOutline(xml);
    const text = outlineText(i);

    assert.ok(i.pools.length + i.screens.length + i.libraries.length > 0, file);
    assert.ok(text.length <= 20_000, file);
    assert.equal(i.pools.flatMap((h) => h.steps).length, (xml.match(/<Task /g) ?? []).length, file);
    assert.equal(i.pools.flatMap((h) => h.steps.flatMap((a) => a.actions)).length, (xml.match(/<Action /g) ?? []).length, file);
  }
});

test('a file starting with a BOM is processed', () => {
  assert.equal(extractOutline('﻿' + example).pools.length, 1);
});

// --- Phase 2 ---

test('scheduled tasks and event listeners are also returned structurally', async () => {
  const { scriptTexts } = await import('../src/outline.ts');
  const clean = extractOutline(example);

  assert.deepEqual([clean.scheduled, clean.events], [[], []]);

  const timed = extractOutline(example.replace('<Evaluation Enabled2="False"', '<Evaluation Enabled2="True"'));

  assert.equal(timed.scheduled.length, 1);
  assert.match(timed.scheduled[0], /Giris/);
  assert.equal(extractOutline(example.replace('<EventName />', '<EventName>MailGeldi</EventName>')).events.length, 1);

  const texts = scriptTexts(example);

  assert.equal(texts.length, 8);
  assert.ok(texts.includes("$Xml.Bind('Toplam', function () { });"));
  assert.deepEqual(scriptTexts(example.replace(/\n/g, '\r\n')), texts);
});

test('scheduled task: every form the server treats as enabled is caught', () => {
  const ev = (newText: string): string[] => extractOutline(example.replace(/<Evaluation Enabled2="False" RunImmediately="False">([\s\S]*?)<\/Evaluation>/, newText)).scheduled;
  const scripted = '<Schedule Name="" /><Operation><Content><![CDATA[run();]]></Content></Operation>';
  const empty = '<Schedule Name="" /><Operation><Content /></Operation>';

  assert.equal(ev(`<Evaluation Enabled2=" True ">${empty}</Evaluation>`).length, 1);
  assert.equal(ev(`<Evaluation>${scripted}</Evaluation>`).length, 1);
  assert.equal(ev(`<Evaluation Enabled="True">${scripted}</Evaluation>`).length, 1);
  assert.equal(ev(`<Evaluation Enabled="False">${scripted}</Evaluation>`).length, 0);
  assert.equal(ev(`<Evaluation>${empty}</Evaluation>`).length, 0);
  assert.equal(ev(`<Evaluation Enabled2="false">${scripted}</Evaluation>`).length, 0);
  assert.equal(ev(`<Evaluation Enabled2="unclear">${empty}</Evaluation>`).length, 1);
  assert.equal(extractOutline(example.replace('<User Role="" Form="40000000-0000-0000-0000-000000000001" />', `<User Role="" Form="40000000-0000-0000-0000-000000000001"><Evaluation>${scripted}</Evaluation></User>`)).scheduled.length, 1);
});
