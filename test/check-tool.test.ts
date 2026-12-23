import assert from 'node:assert/strict';
import test from 'node:test';
import { completeLocalization, fillIds, translationsOf } from '../src/check-tool.ts';
import { languageProblems } from '../src/localization.ts';
import { parseXml } from '../src/outline.ts';
import { preflight } from '../src/preflight.ts';

const xml = `<ProcessDefinition Version="4"><Pools><Pool Id="{{id:pool}}" Name="Job" RootElement="Job"><Tasks>
<Task Id="{{id:a}}" Name="Entry" IsInitiator="True"><Actions><Action Id="{{id:send}}" Name="Send" Caption="Send"><Routes><Route Id="{{id:r}}" Target="{{id:b}}" /></Routes></Action></Actions></Task>
<Task Id="{{id:b}}" Name="Approval"><Actions><Action Id="{{id:ok}}" Name="Approve" Caption="Approve" /></Actions></Task></Tasks></Pool></Pools>
<XmlSchemas><xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:element name="Job" /></xs:schema></XmlSchemas>
<Localization><Languages><Language Id="{{id:tr}}" Name="tr"><Entries><Entry><Source>Send</Source><Target>Gönder</Target></Entry></Entries></Language></Languages></Localization></ProcessDefinition>`;

test('check_process: names become valid Ids that still match, short translations become a complete Localization', () => {
  const done = completeLocalization(fillIds(xml, 'v'), 'v');

  assert.deepEqual(preflight(done), []);
  assert.deepEqual(translationsOf(done).tr.Send, 'Gönder');
  assert.match(done, /<Translations>[\s\S]*<Entry Translation="\w+" Key="">/);
  assert.equal(completeLocalization(done, 'v'), done, 'a complete one is left alone');
  assert.match(languageProblems(done, translationsOf(done), 'tr').join(), /"Approve"/);
  assert.ok(parseXml(done));
});

test('the example process in the prompt passes the checks', async () => {
  const { readFileSync } = await import('node:fs');
  const { PROMPT_PATH } = await import('../src/agent/system-prompt.ts');
  const example = /```xml\n([\s\S]*?)```/.exec(readFileSync(PROMPT_PATH, 'utf8'))?.[1] ?? '';
  const done = completeLocalization(fillIds(example, 'v'), 'v');

  assert.deepEqual(preflight(done), []);
  for (const x of ['<TextBox ', '<IdentityPicker ', '<TableContent ', 'Name="Send"', '<Route ']) assert.ok(done.includes(x), x);
});
