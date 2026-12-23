import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { registerBuilderTools } from '../src/builder-tools.ts';
import { runInContext } from '../src/context.ts';
import { languageProblems, looksTurkish } from '../src/localization.ts';
import { preflight } from '../src/preflight.ts';
import { buildProcessXml, type ProcessSpec } from '../src/process-builder.ts';
import { ToolCollector } from '../src/tool-registry.ts';
import { writeProvenance } from '../src/workspace.ts';

const SPEC: ProcessSpec = {
  pools: [{
    name: 'Leave Request', rootElement: 'Leave',
    sections: [{ title: 'Request', fields: [{ name: 'Reason', label: 'Reason', hint: 'Why?' }, { name: 'Kind', label: 'Kind', type: 'select', options: [{ value: 'Paid', text: 'Paid' }] }, { name: 'Days', label: 'Days', type: 'table', columns: [{ name: 'Day', label: 'Day', type: 'date' }] }] }],
    steps: [{ name: 'Leave Request', instructions: 'Fill in {{Reason}}.', actions: [{ name: 'Send', confirm: 'Are you sure?' }] }],
  }],
  reports: [{ name: 'Leave List', source: 'Leave Request', columns: [{ name: 'Reason', label: 'Reason', xpath: 'Reason' }] }],
  translations: { tr: {
    'Leave Request': 'İzin Talebi', Request: 'Talep', Reason: 'Gerekçe', 'Why?': 'Neden?', Kind: 'Tür', Paid: 'Ücretli', Days: 'Günler', Day: 'Gün',
    'Fill in {{Reason}}.': '{{Reason}} alanını doldurun.', Send: 'Gönder', 'Are you sure?': 'Emin misiniz?', 'Leave List': 'İzin Listesi',
  } },
};
const changed = (mutate: (s: ProcessSpec) => void): ProcessSpec => { const s = structuredClone(SPEC); mutate(s); return s; };
const problems = (s: ProcessSpec, language: string | null = 'tr') => languageProblems(buildProcessXml(structuredClone(s), 'x'), s.translations ?? {}, language);

test('localization: English names, every visible text has a Turkish entry of the type the platform looks up', () => {
  const xml = buildProcessXml(structuredClone(SPEC), 'x');

  assert.deepEqual(problems(SPEC), []);
  assert.match(xml, /<Task [^>]*Name="Leave Request" Caption="Leave Request"/);
  assert.match(xml, /<Language Id="[0-9a-f-]{36}" Name="tr">/);
  for (const [type, source, target] of [['TaskName', 'Leave Request', 'İzin Talebi'], ['FormCaption', 'Leave Request', 'İzin Talebi'], ['ActionName', 'Send', 'Gönder'], ['ActionConfirmation', 'Are you sure?', 'Emin misiniz?'], ['Label', 'Reason', 'Gerekçe'], ['FieldHint', 'Why?', 'Neden?'], ['ListItem', 'Paid', 'Ücretli'], ['DropDownItem', 'Paid', 'Ücretli'], ['Instructions', 'Fill in {{Reason}}.', '{{Reason}} alanını doldurun.'], ['DashboardName', 'Leave List', 'İzin Listesi'], ['Literal', '+ Add', '+ Ekle']]) {
    assert.ok(new RegExp(`<Entry Translation="${type}" Key="">\\s*<Source><!\\[CDATA\\[${source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]\\]></Source>\\s*<Target><!\\[CDATA\\[${target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]\\]>`).test(xml), `${type} ${source}`);
  }
  assert.doesNotMatch(xml.split('<Localization>')[0], /[çğıöşüÇĞİÖŞÜ]/, 'the generator itself writes no Turkish outside the translations');
});

test('localization: Turkish names, Turkish labels and missing or broken translations are reported', () => {
  assert.match(problems(changed((s) => (s.pools[0].steps[0].name = 'İzin Talebi'))).join('\n'), /Task name "İzin Talebi" is Turkish/);
  assert.match(problems(changed((s) => (s.pools[0].steps[0].name = 'Izin Talebi'))).join('\n'), /Task name "Izin Talebi" is Turkish/);
  assert.match(problems(changed((s) => (s.pools[0].sections![0].fields[0].label = 'Gerekçe'))).join('\n'), /visible texts are Turkish.*"Gerekçe"/);
  assert.match(problems(changed((s) => delete s.translations!.tr.Send)).join('\n'), /translations\.tr has no entry for 1 visible text.*"Send"/);
  assert.match(problems(changed((s) => delete s.translations)).join('\n'), /translations\.tr has no entry/);
  assert.match(problems(changed((s) => (s.translations!.tr['Fill in {{Reason}}.'] = 'Doldurun.'))).join('\n'), /expressions must be the same/);
  assert.deepEqual(problems(changed((s) => delete s.translations), 'en'), [], 'an English user needs no translations');
});

test('localization: English business words are not mistaken for Turkish', () => {
  for (const s of ['Leave Request', 'Settings', 'Candidate Interview', 'Department Tasks', 'Report List', 'Approval', 'Personnel', 'Date', 'Export', 'Evaluation', 'Exit Reasons', 'Task Listener']) assert.equal(looksTurkish(s), false, s);
  for (const s of ['Ayarlar', 'Talep Girisi', 'Onay', 'Mulakat Degerlendirme', 'Performans Ayarlari']) assert.equal(looksTurkish(s), true, s);
});

test('preflight: a pushed file with a Turkish step name is reported', () => {
  assert.match(preflight(buildProcessXml(changed((s) => (s.pools[0].steps[0].name = 'İzin Girişi')), 'x')).join('\n'), /"İzin Girişi" is Turkish/);
});

test('design_process: for a Turkish user a spec that breaks the rule writes nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'loc-'));
  const file = join(dir, 'p.xml');
  const collector = new ToolCollector();
  const context = { root: dir, environments: [], token: () => null, culture: 'tr-TR' };

  writeFileSync(file, '<ProcessDefinition Version="4" />');
  writeProvenance(file, { environment: '2026-12-23', address: '2026-12-23', processId: '2026-12-23', processName: '2026-12-23', versionId: '2026-12-23', versionNumber: '2026-12-23', state: '2026-12-23', lastModified: '2026-12-23', pulledAt: '2026-12-23', sha256: '2026-12-23' } as never);
  registerBuilderTools(collector, (f) => f);

  const run = (spec: unknown) => runInContext(context, () => collector.call('design_process', { file, spec }));
  const refused = await run(changed((s) => delete s.translations));
  assert.equal(refused.error, true);
  assert.match(refused.text, /no process file was written[\s\S]*translations\.tr/);
  assert.equal(readFileSync(file, 'utf8'), '<ProcessDefinition Version="4" />');

  const written = await run(SPEC);
  assert.equal(written.error, false, written.text);
  assert.match(readFileSync(file, 'utf8'), /İzin Talebi/);
});
