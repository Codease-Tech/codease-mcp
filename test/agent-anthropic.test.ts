import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AnthropicClient, claudeModelId, toClaudeMessages } from '../src/agent/llm/anthropic.ts';
import type { LlmRequest, Message } from '../src/agent/llm/types.ts';
import { AppError } from '../src/errors.ts';

const KEY = 'sk-ant-api03-very-secret';
const BASE: LlmRequest = { system: 'System', messages: [{ role: 'user', text: 'Hello' }], tools: [] };

type Block = Record<string, unknown>;

/** A Messages API stream: each block is sent as start, one delta, stop. */
function sse(blocks: Block[], stopReason: string): string {
  const events: Block[] = [{ type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20, output_tokens: 1 } } }];

  blocks.forEach((b, index) => {
    const start = b.type === 'text' ? { ...b, text: '' } : b.type === 'thinking' ? { ...b, thinking: '', signature: '' } : { ...b, input: {} };

    events.push({ type: 'content_block_start', index, content_block: start });
    if (b.type === 'text') events.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: b.text } });
    else if (b.type === 'thinking') {
      if (b.thinking) events.push({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: b.thinking } });
      events.push({ type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: b.signature } });
    } else events.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } });
    events.push({ type: 'content_block_stop', index });
  });
  events.push({ type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 7 } }, { type: 'message_stop' });

  return events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
}

function fake(body: string, state = 200) {
  const calls: Array<{ url: string; headers: Headers; body: Record<string, any> }> = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });

    return new Response(body, { status: state, headers: { 'content-type': state === 200 ? 'text/event-stream' : 'application/json' } });
  }) as typeof fetch;

  return { fetchImpl, calls };
}

const client = (fetchImpl: typeof fetch, model = 'claude-opus-5-6') => new AnthropicClient({ key: KEY, model, effort: 'high', fetchImpl });
const TEXT = { type: 'text', text: 'Hi' };
const TOOL = { type: 'tool_use', id: 'toolu_1', name: 'add', input: { a: 1 } };

test('model names: the OpenRouter spelling is accepted, other providers are not', () => {
  assert.equal(claudeModelId('anthropic/claude-opus-5.6'), 'claude-opus-5-6');
  assert.equal(claudeModelId(' claude-sonnet-5-6 '), 'claude-sonnet-5-6');
  assert.equal(claudeModelId('google/gemini-pro-latest'), null);
});

test('request: key in the header only, cached prompt, effort, thinking that survives trimmed history, tools', async () => {
  const f = fake(sse([TEXT], 'end_turn'));
  const schema = { type: 'object', properties: { a: { type: 'number' } } };

  await client(f.fetchImpl, 'anthropic/claude-opus-5.6').chat({ ...BASE, tools: [{ name: 'add', description: 'Adds', schema, readOnly: true, destructive: false }] });

  const { url, headers, body } = f.calls[0];
  assert.match(url, /^https:\/\/api\.anthropic\.com\/v1\/messages/);
  assert.equal(headers.get('authorization'), `Bearer ${KEY}`);
  assert.ok(!JSON.stringify(body).includes('secret'));
  assert.equal(body.model, 'claude-opus-5-6');
  assert.equal(body.stream, true);
  assert.deepEqual(body.system, [{ type: 'text', text: 'System', cache_control: { type: 'ephemeral', ttl: '1h' } }]);
  assert.deepEqual(body.cache_control, { type: 'ephemeral' });
  assert.deepEqual(body.output_config, { effort: 'high' });
  assert.deepEqual(body.thinking, { type: 'adaptive', display: 'updates', block_binding: { prefix_mismatch_behavior: 'drop_block' } });
  assert.equal(body.fallbacks, 'default');
  assert.deepEqual(body.tools, [{ name: 'add', description: 'Adds', input_schema: schema }]);
  for (const beta of ['thinking-binding-controls-2026-08-01', 'thinking-display-updates-2026-08-18', 'server-side-fallback-2026-07-01']) assert.ok(headers.get('anthropic-beta')?.includes(beta), beta);
});

test('an older model gets none of the settings it would reject', async () => {
  const f = fake(sse([TEXT], 'end_turn'));

  await client(f.fetchImpl, 'claude-haiku-4-5').chat(BASE);
  for (const key of ['thinking', 'output_config', 'fallbacks']) assert.equal(f.calls[0].body[key], undefined, key);
});

test('answer: progress note and text are streamed as separate paragraphs, cached tokens are counted, the raw content is replayed unchanged', async () => {
  const thinking = { type: 'thinking', thinking: 'Reading the process.', signature: 'sig' };
  const f = fake(sse([thinking, TEXT, TOOL], 'tool_use'));
  const chunks: string[] = [];
  const r = await client(f.fetchImpl).chat(BASE, { chunk: (t) => chunks.push(t) });

  assert.deepEqual(chunks, ['Reading the process.', '\n\n', 'Hi']);
  assert.equal(r.text, 'Hi');
  assert.equal(r.end, 'tool');
  assert.deepEqual(r.toolCalls, [{ id: 'toolu_1', name: 'add', input: { a: 1 } }]);
  assert.deepEqual(r.usage, { input: 125, output: 7 });

  const [message] = toClaudeMessages([{ role: 'assistant', text: r.text, toolCalls: r.toolCalls, native: r.native }]);
  assert.deepEqual(JSON.parse(JSON.stringify(message.content)), [thinking, TEXT, TOOL]);
});

test('a tool call of an answer that ended early is never run', async () => {
  const r = await client(fake(sse([TOOL], 'max_tokens')).fetchImpl).chat(BASE);

  assert.match(r.toolCalls[0].inputError ?? '', /max_tokens.*was not run/);
});

test('messages: results of one step are one user message; repeated ids of another provider become unique', () => {
  const step = (n: number): Message[] => [
    { role: 'assistant', text: '', toolCalls: [{ id: 'call-0', name: 'a', input: { n } }, { id: 'call-1', name: 'b', input: {} }] },
    { role: 'tool', callId: 'call-0', text: 'ok', error: false },
    { role: 'tool', callId: 'call-1', text: 'bad', error: true },
  ];
  const out = toClaudeMessages([{ role: 'user', text: 'go' }, ...step(1), ...step(2)]) as Array<{ role: string; content: any }>;

  assert.deepEqual(out.map((m) => m.role), ['user', 'assistant', 'user', 'assistant', 'user']);
  const used = [...out[1].content, ...out[3].content].map((b) => b.id);
  assert.equal(new Set(used).size, 4);
  assert.deepEqual([...out[2].content, ...out[4].content].map((b) => b.tool_use_id), used);
  assert.equal(out[2].content[1].is_error, true);
});

test('errors: mapped to a clear message, the key is never echoed; a refusal is an error', async () => {
  const cases: Array<[number, string, string, string]> = [
    [401, 'authentication_error', `invalid x-api-key ${KEY}`, 'llm.anthropicInvalidKey'],
    [400, 'invalid_request_error', 'Your credit balance is too low to access the Anthropic API.', 'llm.anthropicNoCredit'],
    [429, 'rate_limit_error', 'slow down', 'llm.anthropicRateLimited'],
    [529, 'overloaded_error', 'Overloaded', 'llm.anthropicTemporary'],
    [404, 'not_found_error', 'model: x', 'llm.anthropicRejected'],
  ];

  for (const [state, type, message, key] of cases) {
    await assert.rejects(client(fake(JSON.stringify({ type: 'error', error: { type, message } }), state).fetchImpl).chat(BASE), (e: unknown) => e instanceof AppError && e.key === key && !e.message.includes('secret'), key);
  }

  await assert.rejects(client(fake(sse([TEXT], 'refusal')).fetchImpl).chat(BASE), (e: unknown) => e instanceof AppError && e.key === 'llm.anthropicRefused');
  await assert.rejects(client(fake(`event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })}\n\n`).fetchImpl).chat(BASE), (e: unknown) => e instanceof AppError && e.key === 'llm.anthropicTemporary');
});

test('abort: ends as an abort, not as a provider error', async () => {
  const controller = new AbortController();
  const fetchImpl = (async () => { controller.abort(); throw new DOMException('Aborted', 'AbortError'); }) as unknown as typeof fetch;

  await assert.rejects(client(fetchImpl).chat(BASE, { signal: controller.signal }), { name: 'AbortError' });
});
