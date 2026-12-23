import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { changeSpec } from '../src/builder-tools.ts';
import { parseXml } from '../src/outline.ts';
import { platformProblems } from '../src/platform-check.ts';
import { buildProcessXml, SpecError, type ProcessSpec } from '../src/process-builder.ts';

const spec = (): ProcessSpec => ({
  pools: [
    { name: 'Job', fields: [{ name: 'Title' }], roles: [{ name: 'Boss', script: "'x';" }], steps: [{ name: 'Job Entry', actions: [{ name: 'Send', goto: 'Approval' }] }, { name: 'Approval', role: 'Boss', actions: [{ name: 'Approve' }] }] },
    { name: 'Job Settings', settings: true, administrative: true, fields: [{ name: 'Limit', type: 'number' }] } as never,
  ],
});

test('platform check: what the builder writes is clean; all mistakes of a file are reported at once', () => {
  const xml = buildProcessXml(spec(), 's');

  assert.deepEqual(platformProblems(parseXml(xml)), []);

  const bad = xml
    .replace(/<Task Id="[^"]+"/, '<Task Id="step-1"')
    .replace(/<Role Id="([^"]+)" Name="Boss"/, '<Role Id="$1"')
    .replace(/<TextBox /, '<TextField ')
    .replace('IsAdministrative="True"', 'IsAdministrative="yes"')
    .replace('</Pool>', '<Notes /></Pool>');
  const all = platformProblems(parseXml(bad.replace('</TextBox>', '</TextField>'))).join('\n');

  assert.match(all, /attribute Id is not a valid Id .*"step-1"/);
  assert.match(all, /Role: attribute Name is required/);
  assert.match(all, /<TextField> is unknown here/);
  assert.match(all, /IsAdministrative must be true or false/);
});

test('platform check: real exports of working processes are clean (skipped without the platform repository)', { skip: !existsSync(new URL('../../codease-platform/surecler/', import.meta.url)) }, () => {
  const dir = new URL('../../codease-platform/surecler/', import.meta.url);

  for (const f of readdirSync(dir).filter((x) => x.endsWith('.xml'))) assert.equal(platformProblems(parseXml(readFileSync(new URL(f, dir), 'utf8'))).length, 0, 'a working export is blamed');
});

test('spec: independent mistakes come back together, and a settings pool without steps gets one', () => {
  const s = spec();

  s.pools[0].steps[1].role = 'Ghost';
  s.pools[0].steps[0].actions[0].goto = 'Nowhere';
  s.pools[0].fields!.push({ name: 'Kind', type: 'select' });
  s.reports = [{ name: 'List', source: 'Nope', columns: [{ name: 'T', label: 'T', xpath: 'Title' }] } as never];

  assert.throws(() => buildProcessXml(s, 's'), (e) => e instanceof SpecError && ['Ghost', 'Nowhere', 'needs `options`', 'source "Nope"'].every((x) => e.message.includes(x)));
});

test('spec: a key nobody reads and a report column without data are reported, not ignored', () => {
  const s = spec();

  (s.pools[0].fields![0] as unknown as Record<string, unknown>).readOnly = true;
  s.reports = [{ name: 'List', source: 'Job', columns: [{ name: 'Who', label: 'Who', xpath: 'Initiator/Name' }, { name: 'T', label: 'T', xpath: 'Title' }] }];

  assert.throws(() => buildProcessXml(s, 's'), (e) => e instanceof SpecError && e.problems.length === 2 && /`readOnly`.*its own section/.test(e.problems[0]) && /"Initiator\/Name" is not data/.test(e.problems[1]));
});

test('spec changes: list members by name, translations by text, removal, append', () => {
  const s = changeSpec(spec() as never, [
    { at: ['pools', 'Job', 'steps', 'Approval', 'role'], set: 'Initiator' },
    { at: ['translations', 'tr', 'Send'], set: 'Gönder' },
    { at: ['pools', 'Job', 'roles', 'Boss'], remove: true },
    { at: ['pools', 'Job', 'fields', 'Note'], set: { name: 'Note' } },
  ]) as unknown as ProcessSpec;

  assert.equal(s.pools[0].steps[1].role, 'Initiator');
  assert.deepEqual(s.translations, { tr: { Send: 'Gönder' } });
  assert.deepEqual(s.pools[0].roles, []);
  assert.deepEqual(s.pools[0].fields?.map((f) => f.name), ['Title', 'Note']);
  assert.throws(() => changeSpec(spec() as never, [{ at: ['pools', 'X', 'name'], set: 'a' }]), /"X" is not in the list \(Job, Job Settings\)/);
});

test('a file written by design_process is not edited by hand', async () => {
  const { mkdirSync, mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { runInContext } = await import('../src/context.ts');
  const { registerFileTools } = await import('../src/file-tools.ts');
  const root = mkdtempSync(join(tmpdir(), 'spec-'));
  const tools = new Map<string, (input: unknown) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>>();

  mkdirSync(join(root, 'work'));
  for (const f of ['made.xml', 'made.xml.spec.json', 'pulled.xml']) writeFileSync(join(root, 'work', f), 'abc');
  registerFileTools({ registerTool: (name: string, _: unknown, run: never) => void tools.set(name, run) } as never);

  const edit = (path: string) => runInContext({ root } as never, () => tools.get('edit_file')!({ path, oldText: 'b', newText: 'x' }));

  assert.match((await edit('made.xml')).content[0].text, /design_process with `changes`/);
  assert.match((await edit('pulled.xml')).content[0].text, /Replaced/);
});

test('custom parts: own controls, form script, library, screen and patch end up in a file the platform accepts', async () => {
  const { preflight } = await import('../src/preflight.ts');
  const s = spec();

  s.pools[0].fields!.push({ name: 'Total', type: 'custom', label: 'Total', xml: '<Expression XPath="Total"><Hints /></Expression>', schema: '<xs:element name="Total" type="xs:decimal" />' });
  s.pools[0].formScript = 'var a = 1;';
  s.libraries = [{ contract: 'Job', name: 'Sum', params: ['a', 'b'], code: '$a + $b;' }];
  s.screens = [{ name: 'Board', xml: '<Screen Id="{{id:board}}" Name="Board" Caption="Board" RootElement="Board" IsDashboard="True"><Contents /></Screen>', schema: '<xs:element name="Board" />' }];
  s.patches = [{ name: 'script', find: 'var a = 1;', replace: 'var a = 2;' }];

  const xml = buildProcessXml(s, 's');

  assert.deepEqual(preflight(xml), []);
  for (const x of ['<Expression XPath="Total">', 'name="Total" type="xs:decimal"', 'var a = 2;', '<Part Name="b"', 'Name="Board"']) assert.ok(xml.includes(x), x);
  assert.doesNotMatch(xml, /\{\{id:/);

  s.patches = [{ name: 'lost', find: 'nowhere', replace: '' }];
  assert.throws(() => buildProcessXml(s, 's'), /patch "lost": `find` occurs 0 times/);
});

test('tool schemas: no list of types and no union, which Gemini refuses', async () => {
  const { chatToolCollector } = await import('../src/agent/http.ts');

  for (const t of chatToolCollector().definitions()) assert.doesNotMatch(JSON.stringify(t.schema), /"type":\[|"anyOf"|"oneOf"/, t.name);
});
