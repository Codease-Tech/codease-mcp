import assert from 'node:assert/strict';
import test from 'node:test';
import { buildProcessXml, type ProcessSpec } from '../src/process-builder.ts';
import { extractOutline } from '../src/outline.ts';
import { preflight } from '../src/preflight.ts';

const SPEC: ProcessSpec = {
  pools: [
    {
      name: 'Ayarlar', rootElement: 'Settings', administrative: true, settings: true,
      sections: [{ title: 'Pozisyonlar', fields: [{ name: 'HrManager', label: 'IK Yoneticisi', type: 'person' }, { name: 'Positions', label: 'Pozisyonlar', type: 'table', row: 'Position', columns: [{ name: 'Name', label: 'Ad', required: true }, { name: 'Level', type: 'select', options: ['Junior', 'Senior'] }] }] }],
      steps: [{ name: 'Ayarlari Ac', actions: [{ name: 'Save', caption: 'Kaydet', validate: true }] }],
    },
    {
      name: 'Talep', rootElement: 'Request', roles: [{ name: 'Hr', fromSetting: { pool: 'Ayarlar', field: 'HrManager' } }],
      sections: [{ title: 'Talep', fields: [{ name: 'Title', label: 'Baslik', required: true }, { name: 'Position', type: 'select', optionsFrom: { pool: 'Ayarlar', path: 'Positions/Position', text: 'Name' } }] }],
      steps: [
        { name: 'Talep Girisi', initiator: true, actions: [{ name: 'Send', goto: 'Inceleme', validate: true }] },
        { name: 'Inceleme', role: 'Hr', readOnly: ['Talep'], actions: [{ name: 'Approve', style: 'approve' }, { name: 'Back', goto: 'Talep Girisi' }] },
      ],
    },
  ],
  reports: [{ name: 'Talep Listesi', rootElement: 'RequestReport', source: 'Talep', columns: [{ name: 'Title', label: 'Baslik', xpath: 'Title' }] }],
};

test('builder: complete, well-formed definition that the outline reader understands; Ids are valid and stable', () => {
  const xml = buildProcessXml(SPEC, 'seed');
  const outline = extractOutline(xml);

  assert.equal(buildProcessXml(SPEC, 'seed'), xml);
  assert.notEqual(buildProcessXml(SPEC, 'other'), xml);
  assert.deepEqual(outline.pools.map((p) => p.name), ['Ayarlar', 'Talep']);
  assert.deepEqual(outline.pools[1].steps.map((s) => s.name), ['Talep Girisi', 'Inceleme']);
  assert.equal(outline.screens.length, 1);
  for (const id of xml.match(/ Id="[^"]*"/g) ?? []) assert.match(id, /^ Id="[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"$/);
  assert.match(xml, /<Namespace Prefix="forms"/);
  assert.match(xml, /\$Xml\.Load\('Settings\/\*'\)/);
  assert.match(xml, /\$Xml\.Save\('<Settings>\{\*\}<\/Settings>'/);
  assert.match(xml, /RequiredForGroup="submit" XPath="Title"/);
  assert.match(xml, /XmlDataSource/);
  assert.match(xml, /Collection="\$Process"/);
});

const fails = (mutate: (s: ProcessSpec) => void, pattern: RegExp): void => {
  const copy = structuredClone(SPEC);

  mutate(copy);
  assert.throws(() => buildProcessXml(copy, 'seed'), pattern);
};

test('builder: every spec mistake gets a precise message', () => {
  fails((s) => (s.pools[1].steps = []), /has no steps/);
  fails((s) => (s.pools[1].rootElement = 'Bad Name'), /not a valid XML name/);
  fails((s) => (s.pools[1].steps[0].actions[0].goto = 'Nowhere'), /goto "Nowhere"/);
  fails((s) => (s.pools[1].steps[1].role = 'Ghost'), /role "Ghost"/);
  fails((s) => (s.pools[1].sections![0].fields[0].type = 'dropdown' as never), /unknown type "dropdown"/);
  fails((s) => (s.pools[1].steps[1].readOnly = ['Missing']), /section "Missing" does not exist/);
  fails((s) => (s.pools[1].steps = [{ name: 'Ayarlari Ac', actions: [{ name: 'Send' }] }]), /both start with a step named/);
  fails((s) => (s.reports![0].source = 'Nope'), /source "Nope"/);
  fails((s) => (s.pools[0].settings = false), /optionsFrom\.pool "Ayarlar" must be a settings pool/);
});

test('builder: select lists from settings get a unique name under Lookups even when two tables use the same column name', () => {
  const spec: ProcessSpec = {
    pools: [
      { name: 'Ayarlar', rootElement: 'Settings', administrative: true, settings: true, sections: [{ title: 'S', fields: [{ name: 'Kinds', type: 'table', row: 'Kind', columns: [{ name: 'Name' }] }, { name: 'Reasons', type: 'table', row: 'Reason', columns: [{ name: 'Name' }] }] }], steps: [{ name: 'Ayarlar', actions: [{ name: 'Save' }] }] },
      {
        name: 'Is', rootElement: 'Job',
        sections: [{ title: 'S', fields: [
          { name: 'Debits', type: 'table', row: 'Debit', columns: [{ name: 'Type', type: 'select', optionsFrom: { pool: 'Ayarlar', path: 'Kinds/Kind', text: 'Name' } }] },
          { name: 'Credits', type: 'table', row: 'Credit', columns: [{ name: 'Type', type: 'select', optionsFrom: { pool: 'Ayarlar', path: 'Reasons/Reason', text: 'Name' } }] },
        ] }],
        steps: [{ name: 'Is Girisi', actions: [{ name: 'Send' }] }],
      },
    ],
  };
  const xml = buildProcessXml(spec, 's');

  assert.match(xml, /<xs:element name="DebitsType">/);
  assert.match(xml, /<xs:element name="CreditsType">/);
  assert.match(xml, /Lookups\/DebitsType/);
  assert.match(xml, /Lookups\/CreditsType\/Item/);
  assert.doesNotMatch(xml, /<xs:element name="Type">/);
});

test('builder: showIf, invalidIf, confirm, people roles and table row Ids', () => {
  const spec: ProcessSpec = {
    pools: [
      { name: 'Ayarlar', rootElement: 'Settings', administrative: true, settings: true, sections: [{ title: 'S', fields: [{ name: 'Hr', type: 'table', row: 'U', columns: [{ name: 'Owner', type: 'person' }] }] }], steps: [{ name: 'Ayarlar', actions: [{ name: 'Save' }] }] },
      {
        name: 'Is', rootElement: 'Job',
        roles: [{ name: 'Team', peopleField: 'Tasks/Task/Owner', fallbackFromSetting: { pool: 'Ayarlar', path: 'Hr/U/Owner' } }],
        sections: [{ title: 'S', fields: [
          { name: 'Ok', type: 'checkbox' },
          { name: 'Date', type: 'date', showIf: "Ok = 'true'" },
          { name: 'Score', type: 'number', invalidIf: { condition: "$Xml.EvaluateNumber('.') > 100;", message: 'Max 100' } },
          { name: 'Mail', inputType: 'email' },
          { name: 'Tasks', type: 'table', row: 'Task', addLabel: 'Gorev Ata', columns: [{ name: 'Owner', type: 'person' }] },
        ] }],
        steps: [{ name: 'Is Girisi', actions: [{ name: 'Send', goto: 'Takim' }] }, { name: 'Takim', role: 'Team', actions: [{ name: 'Cancel', confirm: 'Emin misiniz?' }] }],
      },
    ],
  };
  const xml = buildProcessXml(spec, 's');

  assert.match(xml, /<ConditionalContent[^>]*>\s*<Condition><!\[CDATA\[Ok = 'true'\]\]>/);
  assert.match(xml, /<ValidationRule Group="submit">[\s\S]*Max 100/);
  assert.match(xml, /Type="EMail"/);
  assert.match(xml, /Gorev Ata/);
  assert.match(xml, /\$NewChild\.SetValue\('Id', Script\.NewId\(\)\)/);
  assert.match(xml, /<ConfirmationMessage><!\[CDATA\[Emin misiniz\?\]\]>/);
  assert.match(xml, /\$Membership\.Join\(ids\) : \$Membership\.Administrator/);
  assert.match(xml, /\/Settings\/Hr\/U\/Owner/);
});

const INTERVIEW: ProcessSpec = {
  pools: [
    {
      name: 'Ise Alim', rootElement: 'Recruitment',
      sections: [{ title: 'Aday', fields: [
        { name: 'Position', required: true },
        { name: 'Interviewers', type: 'table', row: 'InterviewerRow', columns: [{ name: 'Interviewer', type: 'person', required: true }] },
      ] }],
      steps: [
        { name: 'Aday Girisi', actions: [{ name: 'Send', goto: 'Mulakatlar', validate: true }] },
        {
          name: 'Mulakatlar', forEach: { table: 'Interviewers', pool: 'Mulakat Degerlendirme', copy: { Position: 'Position' } },
          actions: [{ name: 'Completed', routes: [
            { goto: 'Teklif', condition: "$Xml.Count(\"Interviewers/InterviewerRow[Decision = 'Olumsuz']\") == 0;" },
            { goto: 'Aday Girisi', condition: "$Xml.Count(\"Interviewers/InterviewerRow[Decision = 'Olumsuz']\") > 0;" },
          ] }],
        },
        { name: 'Teklif', actions: [{ name: 'Finish' }] },
      ],
    },
    {
      name: 'Mulakat Degerlendirme', roles: [{ name: 'Interviewer', personField: 'Interviewer' }],
      sections: [{ title: 'Degerlendirme', fields: [{ name: 'Position' }, { name: 'Notes', type: 'longtext' }, { name: 'Decision', type: 'select', options: ['Olumlu', 'Olumsuz'], required: true }] }],
      steps: [{ name: 'Degerlendirme', role: 'Interviewer', actions: [{ name: 'Complete', validate: true }] }],
    },
  ],
};

test('builder: forEach opens one child flow per row on the row itself and waits for all of them', () => {
  const xml = buildProcessXml(INTERVIEW, 'seed');
  const poolId = /<Pool Id="([^"]+)" Name="Mulakat Degerlendirme" RootElement="InterviewerRow"/.exec(xml)?.[1];
  const taskId = /<Task Id="([^"]+)" Name="Degerlendirme"/.exec(xml)?.[1];

  assert.ok(poolId && taskId);
  assert.match(xml, /Name="Mulakatlar"[^>]*Type="Module" Module="SubWorkflow"/);
  assert.ok(xml.includes(`<SubWorkflow Pool="${poolId}" Task="${taskId}" Mode="WaitForAllChildsToComplete">`));
  assert.match(xml, /<XPath><!\[CDATA\[Interviewers\/InterviewerRow\]\]><\/XPath>\s*<ConditionXPath><!\[CDATA\[Interviewer != ''\]\]>/);
  // The row in the parent and the child's root have the same fields: both are the same data.
  assert.equal(xml.match(/<xs:element name="Decision" type="xs:string" \/>/g)?.length, 2);
  assert.equal(xml.match(/<xs:element name="Interviewer" type="forms:Identity" \/>/g)?.length, 2);
  assert.match(xml, /this\.SetValue\('Position', value0\);/);
  assert.match(xml, /IsHidden="True"/);
  assert.deepEqual(preflight(xml), []);
  assert.equal(buildProcessXml(INTERVIEW, 'seed'), xml);
});

test('builder: forEach mistakes get a precise message', () => {
  const bad = (mutate: (s: ProcessSpec) => void, pattern: RegExp): void => {
    const copy = structuredClone(INTERVIEW);

    mutate(copy);
    assert.throws(() => buildProcessXml(copy, 'seed'), pattern);
  };

  bad((s) => (s.pools[0].steps[1].forEach!.table = 'Position'), /not a table field/);
  bad((s) => (s.pools[0].steps[1].forEach!.pool = 'Yok'), /not another pool/);
  bad((s) => (s.pools[1].steps[0].role = undefined), /needs a role/);
  bad((s) => (s.pools[1].roles![0].personField = 'Notes'), /not a `person` column/);
  bad((s) => (s.pools[0].steps[1].actions = []), /exactly one action/);
  bad((s) => (s.pools[0].steps[1].actions[0].routes![0].goto = 'Yok'), /goto "Yok"/);
  bad((s) => s.pools[0].sections![0].fields[1].columns!.push({ name: 'Notes', type: 'number' }), /one type/);
});

test('builder: two forEach tables without row names (both "Item") get their own names, also in the paths that use them', () => {
  const child = (name: string, person: string) => ({ name, roles: [{ name: 'W', personField: person }], fields: [{ name: 'Decision', type: 'select' as const, options: ['Evet', 'Hayir'] }], steps: [{ name: `${name} Adimi`, role: 'W', actions: [{ name: 'Done' }] }] });

  for (const explicit of [false, true]) {
    const spec: ProcessSpec = {
      pools: [
        {
          name: 'Talep', rootElement: 'Request',
          fields: [
            { name: 'Interviewers', type: 'table', columns: [{ name: 'Person', type: 'person' }, { name: 'Decision' }] },
            { name: 'Tasks', type: 'table', columns: [{ name: 'Owner', type: 'person' }] },
            { name: 'Notes', type: 'table', columns: [{ name: 'Text' }] },
          ],
          steps: [
            { name: 'Giris', actions: [{ name: 'Send', goto: 'Mulakatlar' }] },
            { name: 'Mulakatlar', forEach: { table: 'Interviewers', pool: 'Mulakat' }, actions: [{ name: 'Completed', goto: 'Gorevler', condition: "$Xml.Count(\"Interviewers/Item[Decision = 'Hayir']\") == 0;" }] },
            { name: 'Gorevler', forEach: { table: 'Tasks', pool: 'Gorev' }, actions: [{ name: 'Completed', condition: "$Xml.Count('Tasks/Item') > 0 && $Xml.Count('Notes/Item') > 0;", goto: 'Son' }] },
            { name: 'Son', actions: [{ name: 'Finish' }] },
          ],
        },
        { ...child('Mulakat', 'Person'), ...(explicit ? { rootElement: 'Item' } : {}) },
        { ...child('Gorev', 'Owner'), ...(explicit ? { rootElement: 'Item' } : {}) },
      ],
      reports: [{ name: 'Liste', source: 'Talep', columns: [{ name: 'First', label: 'Ilk', xpath: 'Tasks/Item[1]/Owner' }] }],
    };
    const xml = buildProcessXml(spec, 's');
    const roots = [...xml.matchAll(/<Pool [^>]*RootElement="([^"]+)"/g)].map((m) => m[1]);

    assert.equal(new Set(roots).size, 3, roots.join());
    assert.deepEqual(preflight(xml), []);
    for (const [table, root] of [['Interviewers', roots[1]], ['Tasks', roots[2]]]) {
      assert.ok(xml.includes(`<XPath><![CDATA[${table}/${root}]]></XPath>`));
      if (root !== 'Item') assert.doesNotMatch(xml, new RegExp(`${table}/Item`));
    }
    assert.match(xml, /Notes\/Item/, 'other tables keep their row name');
    assert.equal(buildProcessXml(spec, 's'), xml, 'a second run gives the same file');
  }
});

test('builder: a child pool with its own root element name gives that name to the row', () => {
  const copy = structuredClone(INTERVIEW);

  copy.pools[1].rootElement = 'Evaluation';

  const xml = buildProcessXml(copy, 'seed');

  assert.match(xml, /Name="Mulakat Degerlendirme" RootElement="Evaluation"/);
  assert.match(xml, /Interviewers\/Evaluation\[Decision = 'Olumsuz'\]/);
  assert.doesNotMatch(xml, /InterviewerRow/);
  assert.deepEqual(preflight(xml), []);
});
