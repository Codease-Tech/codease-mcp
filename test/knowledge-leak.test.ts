import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { loadSystemPrompt } from '../src/agent/system-prompt.ts';
import { runInContext } from '../src/context.ts';
import { discoverCustomers } from '../src/knowledge/anonymize.ts';
import { searchExamples } from '../src/knowledge/search.ts';
import { ToolCollector } from '../src/tool-registry.ts';
import { buildServer } from '../src/tools.ts';

const realRoot = resolve(import.meta.dirname, '..', '..', 'codease-platform');
const present = existsSync(join(realRoot, 'SKILL.md'));

function leaks(text: string, terms: string[]): string[] {
  const lower = text.toLowerCase();

  return terms.filter((term) => {
    const t = term.toLowerCase();

    if (t.length >= 5) return lower.includes(t);

    const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u').test(lower);
  });
}

test('no customer name leaks through the real platform knowledge checkout', { skip: !present && 'codease-platform checkout not found' }, async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'kleak-'));

  t.after(() => rmSync(base, { recursive: true, force: true }));

  const persistent = join(base, 'state');
  const aliasFile = join(base, 'anonim.json');

  mkdirSync(persistent);

  const customers = discoverCustomers(realRoot);
  // 'Tarım Kredi' is the full name behind the TK Teknoloji heading: guards that the environment file declares it.
  const terms = [...new Set([...customers.flatMap((c) => c.terms), 'Tarım Kredi'])];

  assert.ok(customers.length > 0, 'no customers discovered');

  const collector = buildServer({}, new ToolCollector());
  const call = (name: string, input: unknown) => runInContext({ root: base, environments: [], token: () => null, knowledgePath: realRoot, persistent }, () => collector.call(name, input));
  const problems: string[] = [];
  const check = (where: string, text: string) => {
    const found = leaks(text, terms);

    if (found.length) problems.push(`${where}: ${found.join(', ')}`);
  };

  check('system prompt', loadSystemPrompt(realRoot, 'tr', null, () => {}, aliasFile));

  const listing = await call('platform_knowledge', {});

  assert.equal(listing.error, false);
  check('platform_knowledge', listing.text);

  const files = [...new Set([...listing.text.matchAll(/^(\S+\.md) › /gm)].map((m) => m[1]!))];

  assert.ok(files.length > 0);

  for (const file of files) {
    check(`platform_knowledge ${file}`, (await call('platform_knowledge', { file })).text);
    check(`read_knowledge_file ${file}`, (await call('read_knowledge_file', { file })).text);
  }

  for (const c of customers) check(`find_examples ${c.key}`, (await call('find_examples', { query: c.key })).text);

  assert.deepEqual(problems, []);
  assert.equal(searchExamples(realRoot, 'fatura')[0]?.file, 'ornekler/fatura-yonetimi.md');
});
