import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AnthropicClient } from '../src/agent/llm/anthropic.ts';
import { GeminiClient } from '../src/agent/llm/gemini.ts';
import { OpenRouterClient } from '../src/agent/llm/openrouter.ts';
import type { LlmClient, LlmUsage } from '../src/agent/llm/types.ts';
import { UsageLog, costOf } from '../src/agent/usage.ts';

const near = (a: number | null, b: number) => assert.ok(a !== null && Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);
const sse = (...events: unknown[]) => (async () => new Response(events.map((e) => `event: ${(e as { type?: string }).type ?? 'message'}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })) as unknown as typeof fetch;
const ask = async (llm: LlmClient): Promise<LlmUsage[]> => {
  const seen: LlmUsage[] = [];

  await llm.chat({ system: 's', messages: [{ role: 'user', text: 'x' }], tools: [] }, { usage: (u) => seen.push(u) }).catch(() => {});

  return seen;
};

test('cost: list price with cached tokens, the long-prompt tier, the price change of 2027 and Claude cache writes', () => {
  near(costOf({ model: 'gemini-3.1-pro-preview', input: 100_000, cached: 40_000, output: 10_000 }), 0.06 * 2 + 0.04 * 0.2 + 0.01 * 12);
  near(costOf({ model: 'gemini-3.1-pro-preview', input: 300_000, output: 10_000 }), 0.3 * 4 + 0.01 * 18);
  near(costOf({ model: 'gemini-3.8-flash', input: 1_000_000, output: 0 }, new Date('2026-12-31T12:00:00Z')), 0.75);
  near(costOf({ model: 'gemini-3.8-flash', input: 1_000_000, output: 0 }, new Date('2027-01-02T00:00:00Z')), 1.5);
  near(costOf({ model: 'claude-opus-5-6', input: 100_000, cached: 50_000, write5m: 20_000, write1h: 20_000, output: 1_000 }), 0.01 * 4 + 0.05 * 0.2 + 0.02 * 5 + 0.02 * 8 + 0.001 * 20);
  assert.equal(costOf({ model: 'gemini-9-pro', input: 5, output: 5 }), null, 'an unknown model is not guessed');
  assert.equal(costOf({ model: 'x/y', input: 5, output: 5, cost: 0.12 }), 0.12);
});

test('Gemini: the last count of the stream is reported once with the model that really answered, also when the stream breaks', async () => {
  const count = (candidatesTokenCount: number) => ({ promptTokenCount: 1000, cachedContentTokenCount: 600, candidatesTokenCount, thoughtsTokenCount: 50 });
  const first = { modelVersion: 'gemini-3.1-pro-preview', usageMetadata: count(1), candidates: [{ content: { parts: [{ text: 'a' }] } }] };
  const expected = { model: 'gemini-3.1-pro-preview', input: 1000, cached: 600 };
  const client = (...e: unknown[]) => new GeminiClient({ key: 'k', model: 'gemini-pro-latest', fetchImpl: sse(...e) });

  assert.deepEqual(await ask(client(first, { modelVersion: 'gemini-3.1-pro-preview', usageMetadata: count(20), candidates: [{ finishReason: 'STOP' }] })), [{ ...expected, output: 70 }]);
  assert.deepEqual(await ask(client(first, { error: { message: 'broken' } })), [{ ...expected, output: 51 }]);
});

test('OpenRouter: tokens and the cost it reports itself', async () => {
  const seen = await ask(new OpenRouterClient({ key: 'k', model: 'x/y', fetchImpl: sse({ choices: [{ delta: { content: 'a' }, finish_reason: 'stop' }] }, { choices: [], usage: { prompt_tokens: 10, completion_tokens: 3, cost: 0.5, prompt_tokens_details: { cached_tokens: 4 } } }) }));

  assert.deepEqual(seen, [{ model: 'x/y', input: 10, output: 3, cached: 4, cost: 0.5 }]);
});

test('Claude: the cache parts are part of the input; a call that breaks off is counted once', async () => {
  const start = { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 30, cache_creation: { ephemeral_5m_input_tokens: 10, ephemeral_1h_input_tokens: 20 }, output_tokens: 1 } } };
  const text = [{ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'a' } }, { type: 'content_block_stop', index: 0 }];
  const end = [{ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 7 } }, { type: 'message_stop' }];
  const client = (...e: unknown[]) => new AnthropicClient({ key: 'sk-ant-test', model: 'claude-opus-5-6', effort: 'high', fetchImpl: sse(...e) } as never);
  const expected = { model: 'claude-opus-5-6', input: 140, cached: 100, write5m: 10, write1h: 20 };

  assert.deepEqual(await ask(client(start, ...text, ...end)), [{ ...expected, output: 7 }]);
  assert.equal((await ask(client(start, ...text))).length, 1);
});

test('usage log: private file without texts; sums per day and per request, newest first; a damaged line is skipped', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'usage-')), 'records', 'usage.jsonl');
  const log = new UsageLog(file);

  assert.deepEqual(log.report(), { days: [], turns: [] });
  log.add('t1', 'https://a/', { model: 'gemini-3.1-pro-preview', input: 100_000, output: 0 }, new Date(2026, 11, 22, 12));
  log.add('t1', 'https://a/', { model: 'gemini-3.1-pro-preview', input: 100_000, cached: 100_000, output: 0 }, new Date(2026, 11, 22, 13));
  appendFileSync(file, '{"at":"20\n');
  log.add('t2', 'https://a/', { model: 'unknown', input: 7, output: 1 }, new Date(2026, 11, 23, 12));

  const { days, turns } = log.report();
  assert.deepEqual(days.map((d) => [d.day, d.calls, d.input, d.cached, d.unpriced]), [['2026-12-23', 1, 7, 0, 1], ['2026-12-22', 2, 200_000, 100_000, 0]]);
  near(days[1].usd, 0.22);
  assert.equal(turns.length, 2);
  near(log.turn('t1')!.usd, 0.22);
  assert.equal(log.turn('none'), null);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.doesNotMatch(readFileSync(file, 'utf8'), /"text"/);
});
