import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildServer } from '../src/tools.ts';
import { chatToolCollector } from '../src/agent/http.ts';
import { CHAT_ONLY_TOOLS, ToolCollector } from '../src/tool-registry.ts';
import { runInContext } from '../src/context.ts';
import { loadSystemPrompt } from '../src/agent/system-prompt.ts';
import { knowledgeSections } from '../src/platform-knowledge.ts';

async function stdioToolNames(): Promise<string[]> {
  // The stdio entry point (src/server.ts) connects exactly this server to a stdio transport.
  const server = buildServer();
  const [clientEnd, serverEnd] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });

  await Promise.all([server.connect(serverEnd), client.connect(clientEnd)]);

  const names = (await client.listTools()).tools.map((t) => t.name).sort();

  await client.close();

  return names;
}

test('both entry points expose the same shared tools; only the documented chat-only tools differ', async () => {
  const stdio = await stdioToolNames();
  const chat = chatToolCollector().definitions().map((d) => d.name).sort();

  assert.deepEqual(chat.filter((n) => !CHAT_ONLY_TOOLS.includes(n)), stdio);
  assert.deepEqual(chat.filter((n) => CHAT_ONLY_TOOLS.includes(n)), [...CHAT_ONLY_TOOLS].sort());
  for (const name of ['environment_capabilities', 'platform_knowledge', 'find_examples', 'read_knowledge_file', 'read_file', 'edit_file']) assert.ok(stdio.includes(name), name);
});

test('the chat system prompt names every chat tool and only real ones', () => {
  const prompt = loadSystemPrompt('/nonexistent/SKILL.md', 'en', null, () => {});
  const real = new Set(chatToolCollector().definitions().map((d) => d.name));
  const mentioned = new Set([...prompt.matchAll(/`([a-z]+_[a-z_]+)`/g)].map((m) => m[1]));

  for (const name of mentioned) assert.ok(real.has(name), `prompt mentions an unknown tool: ${name}`);
  for (const name of real) assert.ok(mentioned.has(name), `prompt does not mention: ${name}`);
});

test('environment_capabilities: write folders or read-only per environment, from the context in the chat', async () => {
  const t = buildServer({}, new ToolCollector());
  const environments = [
    { name: 'a.codease.io', address: 'https://a.codease.io/', writeFolders: ['Sandbox'] },
    { name: 'b.codease.io', address: 'https://b.codease.io/', writeFolders: [] },
  ];
  const r = await runInContext({ root: mkdtempSync(join(tmpdir(), 'caps-')), environments, token: (n) => (n === 'a.codease.io' ? 'T' : null) }, () => t.call('environment_capabilities', {}));

  assert.equal(r.error, false);
  assert.match(r.text, /a\.codease\.io · https:\/\/a\.codease\.io\/\n {2}login: logged in\n {2}writing: on, only in these folders \(and their subfolders\): Sandbox/);
  assert.match(r.text, /b\.codease\.io[\s\S]*writing: off/);

  const one = await runInContext({ root: '/tmp/x', environments, token: () => null }, () => t.call('environment_capabilities', { environment: 'B.CODEASE.IO' }));
  assert.doesNotMatch(one.text, /a\.codease\.io/);
  assert.equal((await runInContext({ root: '/tmp/x', environments, token: () => null }, () => t.call('environment_capabilities', { environment: 'nope' }))).error, true);
});

test('platform_knowledge: lists headings, returns one section (case-insensitive), errors when missing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'knowledge-'));
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'SKILL.md');
  writeFileSync(file, '# CodEase\nintro\n## Scripts\nPostWork runs after.\n### Script API\napi text\n## Forms\nform text\n```\n## not a heading\n```\n');
  const t = buildServer({}, new ToolCollector());
  const call = (input: unknown, knowledgePath = file) => runInContext({ root: dir, environments: [], token: () => null, knowledgePath }, () => t.call('platform_knowledge', input));

  assert.equal((await call({})).text, 'CodEase\n  Scripts\n    Script API\n  Forms');
  assert.equal((await call({ section: 'scripts' })).text, '## Scripts\nPostWork runs after.\n### Script API\napi text');
  assert.match((await call({ section: 'form' })).text, /^## Forms\nform text\n```\n## not a heading\n```$/);
  assert.equal((await call({ section: 'nothing' })).error, true);
  assert.equal((await call({}, join(dir, 'missing.md'))).error, true);
  assert.equal(knowledgeSections('no headings').length, 0);
});
