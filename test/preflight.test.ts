import assert from 'node:assert/strict';
import test from 'node:test';
import { buildProcessXml, type ProcessSpec } from '../src/process-builder.ts';
import { hasUnconditionalThrow, preflight } from '../src/preflight.ts';

const spec = (preWork: string, condition?: string): ProcessSpec => ({
  pools: [{ name: 'Is', rootElement: 'Job', fields: [{ name: 'Title' }], steps: [{ name: 'Giris', preWork, actions: [{ name: 'Send', goto: 'Son', condition }] }, { name: 'Son', actions: [{ name: 'Finish' }] }] }],
});

test('preflight: a throw that always runs is found, a guarded one is not', () => {
  for (const code of ["throw 'Child XML=' + $Xml.OuterXml();", "var a = 1;\nthrow a;", "foo()\nthrow 'x'", "if (a) { b(); }\nthrow 'x';"]) assert.equal(hasUnconditionalThrow(code), true, code);
  for (const code of ["if (!a) throw 'Eksik';", "if (a) b(); else throw 'x';", "if (a) {\n  throw 'x';\n}", "// throw 'x';\nvar a = 'throw';", "$Xml.SelectAll('A', function () { throw 'x'; });", 'if (/\\)/.test(a)) throw a;', '']) assert.equal(hasUnconditionalThrow(code), false, code);
});

test('preflight: script and reference mistakes are named with their place', () => {
  assert.deepEqual(preflight(buildProcessXml(spec("$Xml.SetValue('Title', 'a');"), 's')), []);
  assert.match(preflight(buildProcessXml(spec("throw 'x';"), 's')).join(), /Pool "Is" › Task "Giris" › PreWork: a "throw" that always runs/);
  // XPath's "and" in a script condition.
  assert.match(preflight(buildProcessXml(spec('', "$Xml.Evaluate('A') == 1 and $Xml.Evaluate('B') == 2;"), 's')).join(), /Action "Send" › ValidationScript: script syntax error/);

  const xml = buildProcessXml(spec(''), 's');

  assert.match(preflight(xml.replace('RootElement="Job"', 'RootElement="Other"')).join(), /root element "Other" is not a top-level element/);
  assert.match(preflight(xml.replace(/Target="[^"]+"/, 'Target="00000000-0000-4000-a000-000000000000"')).join(), /route leads to a step that does not exist/);
});
