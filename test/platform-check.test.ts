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

test('tool schemas: no list of types and no union, which Gemini refuses', async () => {
  const { chatToolCollector } = await import('../src/agent/http.ts');

  for (const t of chatToolCollector().definitions()) assert.doesNotMatch(JSON.stringify(t.schema), /"type":\[|"anyOf"|"oneOf"/, t.name);
});
