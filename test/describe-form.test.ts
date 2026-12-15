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

const LOCALIZED = `<ProcessDefinition Version="3" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <Pools><Pool Id="pl1" Name="Settings" RootElement="Root"><Tasks><Task Id="t1" Name="Settings" Caption="Settings" IsInitiator="True">
    <PostWork><Content><![CDATA[$Database.ImportFromXml({ "Parameters": { "TargetSchema": "HR", "TargetTable": "Companies" }, "XPath": "Companies/Company", "Columns": [ { "Name": "Id" }, { "Name": "Code", "Properties": { "XPath": "Value/Id" } } ], "SubQueries": [ { "XPath": "Types", "Columns": [ { "Name": "Id" }, { "Name": "Name" } ] } ] });]]></Content></PostWork>
  </Task></Tasks><Forms/></Pool></Pools>
  <Localization><Translations><Translation Name="TaskName"/></Translations><Languages><Language><Entries>
    <Entry Translation="TaskName" Key=""><Source><![CDATA[Settings]]></Source><Target><![CDATA[Ayarlar]]></Target></Entry>
  </Entries></Language></Languages></Localization>
  <Schemas><schema xmlns="http://www.w3.org/2001/XMLSchema">
    <element name="Root"><complexType><sequence><element name="Companies"><complexType><sequence><element minOccurs="0" maxOccurs="unbounded" name="Company" type="CompanyType"/></sequence></complexType></element></sequence></complexType></element>
    <complexType name="CompanyType"><sequence><element name="Id" type="xs:string"/><element name="Value"><complexType><sequence><element name="Id" type="xs:string"/></sequence></complexType></element><element name="Types"><complexType><sequence><element minOccurs="0" maxOccurs="unbounded" name="Type" type="TypeT"/></sequence></complexType></element></sequence></complexType>
    <complexType name="TypeT"><sequence><element name="Id" type="xs:string"/><element name="Name" type="xs:string"/><element name="Childs" type="xs:string"/></sequence></complexType>
  </schema></Schemas>
</ProcessDefinition>`;

test('describeForm: a step name as users see it (its translation) finds the pool', () => {
  assert.equal((describeForm(LOCALIZED, 'Ayarlar').digest.pool as { name: string }).name, 'Settings');
  assert.equal((describeForm(LOCALIZED, 'ayarlar').digest.pool as { name: string }).name, 'Settings');
});

test('describeForm: importPlans carry a ready recipe for adding and for deleting a child row', () => {
  const plan = (describeForm(LOCALIZED).digest.importPlans as Array<{ recipe: { path: string; parentTable: string; add: string[]; deleteChild: Array<{ path: string; values: string[] }> } }>)[0];

  assert.equal(plan.recipe.path, 'Companies/Company');
  assert.equal(plan.recipe.parentTable, 'HR.Companies');
  assert.deepEqual(plan.recipe.add, ['Id = <parent Id>', 'Value/Id = <parent Code>', 'Types/Type/Id = <Id>', 'Types/Type/Name = <Name>', 'Types/Type/Childs = ']);
  assert.deepEqual((plan.recipe as unknown as { deleteParent: string[] }).deleteParent, ['Id = <parent Id>', '@State = Deleted', 'Types = ']);
  assert.deepEqual(plan.recipe.deleteChild[0], { path: 'Companies/Company', values: ['Id = <parent Id>', 'Value/Id = <parent Code>', 'Types/Type/Id = <Id of the row to delete>', 'Types/Type/@State = Deleted', 'Types/Type/Childs = '] });
});
