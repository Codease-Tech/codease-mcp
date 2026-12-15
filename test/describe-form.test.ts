import assert from 'node:assert/strict';
import { test } from 'node:test';
import { databaseCalls, describeForm, toJson } from '../src/describe-form.ts';
import { DOMParser } from '@xmldom/xmldom';

const XML = `<ProcessDefinition Version="3">
  <Pools>
    <Pool Id="p1" Name="Main" RootElement="Main"><Tasks><Task Id="t" Name="Start" IsInitiator="True"><Actions/></Task></Tasks><Forms/></Pool>
    <Pool Id="p2" Name="Ayarlar" RootElement="Cfg"><Tasks/><Forms/></Pool>
  </Pools>
</ProcessDefinition>`;

test('toJson keeps tag order, attributes and verbatim text (CDATA included)', () => {
  const el = new DOMParser().parseFromString('<a x="1"><b>t&amp;<![CDATA[<raw>]]></b><c/><b>2</b></a>', 'text/xml').documentElement!;

  assert.deepEqual(toJson(el), { t: 'a', a: { x: '1' }, c: [{ t: 'b', x: 't&<raw>' }, { t: 'c' }, { t: 'b', x: '2' }] });
});

test('databaseCalls: object and positional forms; ImportFromXml argument is kept whole; broken JSON stays as raw text', () => {
  const calls = databaseCalls(`$Database.GetData('HR', 'Settings', 'Id', 1); $Database.ImportFromXml({ "Parameters": { "TargetSchema": "HR", "TargetTable": "T" }, "XPath": "A/B" }); $Database.ImportFromXml({ "Parameters": { "TargetTable": "U" }, "Value": x.y });`, 'w');

  assert.deepEqual(calls.map((c) => [c.method, c.schema, c.table]), [['GetData', 'HR', 'Settings'], ['ImportFromXml', 'HR', 'T'], ['ImportFromXml', undefined, 'U']]);
  assert.deepEqual((calls[1].import as { XPath: string }).XPath, 'A/B');
  assert.equal(typeof calls[2].import, 'string');
});

test('describeForm: pool selection (name, root element, accents), clear errors, and deterministic output', () => {
  assert.equal((describeForm(XML, 'ayarlar').digest.pool as { name: string }).name, 'Ayarlar');
  assert.equal((describeForm(XML, 'Cfg').digest.pool as { name: string }).name, 'Ayarlar');
  assert.throws(() => describeForm(XML), /several pools; give pool\. Pools: Main \(Main\), Ayarlar \(Cfg\)/);
  assert.throws(() => describeForm(XML, 'zzz'), /No pool matches "zzz"/);
  assert.throws(() => describeForm('<x/>'), /not a process definition/);
  assert.equal(JSON.stringify(describeForm(XML, 'Main')), JSON.stringify(describeForm(XML, 'Main')));
});
