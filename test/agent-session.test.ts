import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SessionStore } from '../src/agent/session.ts';
import { PROMPT_PATH, languageBlock, loadSystemPrompt } from '../src/agent/system-prompt.ts';
import { ToolCollector } from '../src/tool-registry.ts';
import { buildServer } from '../src/tools.ts';
import { AppError } from '../src/errors.ts';

const setup = (extra: { timeout?: number; now?: () => number } = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'agent-session-'));

  return { root, d: new SessionStore({ root, ttlMinutes: () => extra.timeout ?? 120, now: extra.now }) };
};

test('a created session has a 0700 directory and a fresh UUID id', () => {
  const { root, d } = setup();
  const a = d.create('k1', 'alice');
  const b = d.create('k1', 'alice');

  assert.match(a.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(a.id, b.id);
  assert.equal(a.root, join(root, a.id));
  assert.equal(statSync(a.root).mode & 0o777, 0o700);
  assert.deepEqual([a.history, a.busy, a.tenant, a.user], [[], false, 'k1', 'alice']);
});

test('get: returns the same session to its owner; wrong user, wrong tenant and unknown id give 404', () => {
  const { d } = setup();
  const o = d.create('k1', 'alice');

  assert.equal(d.get(o.id, 'k1', 'alice'), o);
  for (const [id, k, u] of [[o.id, 'k1', 'bob'], [o.id, 'k2', 'alice'], ['missing', 'k1', 'alice']] as const) {
    assert.throws(() => d.get(id, k, u), (e: Error) => e instanceof AppError && (e as AppError).status === 404);
  }
});

test('get updates lastUsed; cleanup deletes the expired session directory, leaves fresh and busy sessions', () => {
  let now = 0;
  const { d } = setup({ timeout: 10, now: () => now });
  const old = d.create('k', 'u');
  const busy = d.create('k', 'u');
  const fresh = d.create('k', 'u');
  busy.busy = true;

  now = 9 * 60_000;
  d.get(fresh.id, 'k', 'u');
  now = 10 * 60_000 + 1;

  assert.equal(d.cleanup(), 1);
  assert.ok(!existsSync(old.root));
  assert.ok(existsSync(busy.root));
  assert.ok(existsSync(fresh.root));
  assert.throws(() => d.get(old.id, 'k', 'u'), AppError);

  busy.busy = false;
  assert.equal(d.cleanup(), 1, 'once no longer busy it is removed by the next cleanup');
});

test('deleteAll removes every session and its directory', () => {
  const { d } = setup();
  const a = d.create('k', 'u');
  const b = d.create('k', 'u');
  d.deleteAll();

  assert.ok(!existsSync(a.root) && !existsSync(b.root));
  assert.throws(() => d.get(a.id, 'k', 'u'), AppError);
});

test('loadSystemPrompt: prompt + language block + separator + platform file; missing file gives the prompt only and a warning', () => {
  const prompt = readFileSync(PROMPT_PATH, 'utf8').trimEnd();
  const input = `${prompt}\n\n${languageBlock('en')}`;
  const dir = mkdtempSync(join(tmpdir(), 'agent-system-'));
  const skill = join(dir, 'SKILL.md');
  writeFileSync(skill, '# Platform knowledge\nProcess = XML');

  assert.equal(loadSystemPrompt(skill), `${input}\n\n---\n\n# Platform knowledge\nProcess = XML`);

  const warnings: string[] = [];
  assert.equal(loadSystemPrompt(join(dir, 'missing.md'), 'en', null, (m) => warnings.push(m)), input);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /missing\.md/);
});

const realToolNames = (): Set<string> => {
  const collector = new ToolCollector();
  buildServer({}, collector);

  return new Set(collector.definitions().map((d) => d.name));
};

test('system prompt: role, tool order and core rules; mentions every real tool and only real tools', () => {
  const prompt = readFileSync(PROMPT_PATH, 'utf8');
  const real = realToolNames();
  const mentioned = new Set([...prompt.matchAll(/`([a-z]+_[a-z_]+)`/g)].map((m) => m[1]));

  assert.equal(real.size, 29);
  for (const name of mentioned) assert.ok(real.has(name), `prompt mentions an unknown tool: ${name}`);
  for (const name of real) assert.ok(mentioned.has(name), `prompt does not mention tool: ${name}`);

  assert.match(prompt, /develops and edits processes/i);
  assert.match(prompt, /Work on a copy/);
  assert.match(prompt, /Do not repeat a rejected operation/);
  assert.ok(prompt.replace(/```xml[\s\S]*?```/g, '').split('\n').length <= 80);
});

for (const [locale, language] of [['en', 'English'], ['tr', 'Turkish'], ['de', 'German'], ['fi', 'Finnish']] as const) {
  test(`system prompt for ${locale}: tells the model to always answer in ${language}, names no other language, keeps the tool names`, () => {
    const prompt = loadSystemPrompt('/nonexistent/SKILL.md', locale, `${locale}-XX`, () => {});
    const block = languageBlock(locale, `${locale}-XX`);

    assert.ok(prompt.endsWith(block));
    assert.match(block, new RegExp(`Always answer in ${language}`));
    assert.match(block, new RegExp(`${locale}-XX`));
    for (const other of ['English', 'Turkish', 'German', 'Finnish'].filter((l) => l !== language)) assert.doesNotMatch(block, new RegExp(other));
    for (const name of realToolNames()) assert.ok(prompt.includes(`\`${name}\``), name);
  });
}

test('review: create gives 429 above the per-user session cap; cleanup frees a slot', () => {
  let now = 0;
  const root = mkdtempSync(join(tmpdir(), 'agent-session-'));
  const d = new SessionStore({ root, ttlMinutes: () => 10, now: () => now, perUserLimit: 2 });
  d.create('k', 'u'); d.create('k', 'u'); d.create('k', 'other');

  assert.throws(() => d.create('k', 'u'), (e: Error) => (e as AppError).status === 429);
  now = 11 * 60_000;
  d.cleanup();
  assert.doesNotThrow(() => d.create('k', 'u'));
});
