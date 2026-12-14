import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OpenRouterClient } from '../src/agent/llm/openrouter.ts';
import type { LlmRequest } from '../src/agent/llm/types.ts';
import { AppError } from '../src/errors.ts';

interface Call { url: string; method: string; headerMap: Record<string, string>; body: Record<string, any>; signal?: AbortSignal | null }

/** Serves the body as `chunks`; the tests use chunks split mid-line. */
function flow(chunks: string[], state = 200): Response {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const p of chunks) c.enqueue(enc.encode(p));
      c.close();
    },
  });

  return new Response(body, { status: state, headers: { 'content-type': 'text/event-stream' } });
}

function fake(response: () => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method!, headerMap: init.headers as Record<string, string>, body: JSON.parse(init.body as string), signal: init.signal });

    return response();
  }) as unknown as typeof fetch;

  return { fetchImpl, calls };
}

const ev = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
const delta = (d: Record<string, unknown>, end: string | null = null) => ev({ choices: [{ index: 0, delta: d, finish_reason: end }] });
const BASE: LlmRequest = { system: 'System', messages: [{ role: 'user', text: 'Hello' }], tools: [] };
const client = (fetchImpl: typeof fetch) => new OpenRouterClient({ key: 'sk-or-very-secret', model: 'anthropic/claude-sonnet-5.5', fetchImpl });

test('the text stream is passed on chunk by chunk (even split mid-line) and the joined text is returned', async () => {
  const full = delta({ content: 'Hel' }) + delta({ content: 'lo' }) + delta({}, 'stop') + ev({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } }) + 'data: [DONE]\n\n';
  const cut = [full.slice(0, 20), full.slice(20, 75), full.slice(75, 140), full.slice(140)];
  const { fetchImpl } = fake(() => flow(cut));
  const chunks: string[] = [];
  const y = await client(fetchImpl).chat(BASE, { chunk: (m) => chunks.push(m) });

  assert.deepEqual(chunks, ['Hel', 'lo']);
  assert.equal(y.text, 'Hello');
  assert.equal(y.end, 'stop');
  assert.deepEqual(y.toolCalls, []);
  assert.deepEqual(y.usage, { input: 12, output: 3 });
});

test('tool call arguments split into chunks are joined and parsed as JSON; end is tool', async () => {
  const { fetchImpl } = fake(() => flow([
    delta({ tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'list_processes', arguments: '{"environment":' } }] }),
    delta({ tool_calls: [{ index: 0, function: { arguments: '"metro"}' } }] }),
    delta({ tool_calls: [{ index: 1, id: 'c2', type: 'function', function: { name: 'list_environments', arguments: '' } }] }),
    delta({}, 'tool_calls'),
    'data: [DONE]\n\n',
  ]));
  const y = await client(fetchImpl).chat(BASE);

  assert.equal(y.end, 'tool');
  assert.deepEqual(y.toolCalls, [
    { id: 'c1', name: 'list_processes', input: { environment: 'metro' } },
    { id: 'c2', name: 'list_environments', input: {} },
  ]);
});

test('request body and headers: model, stream, system + user/assistant(tool_calls)/tool messages, function tools; Authorization Bearer', async () => {
  const { fetchImpl, calls } = fake(() => flow([delta({ content: 'ok' }, 'stop'), 'data: [DONE]\n\n']));
  await client(fetchImpl).chat({
    system: 'System',
    maxTokens: 321,
    tools: [{ name: 'search', description: 'Searches', schema: { type: 'object', properties: { q: { type: 'string' } } }, readOnly: true, destructive: false }],
    messages: [
      { role: 'user', text: 'Find the expense' },
      { role: 'assistant', text: 'Searching', toolCalls: [{ id: 'a1', name: 'search', input: { q: 'expense' } }] },
      { role: 'tool', callId: 'a1', text: 'found', error: false },
      { role: 'assistant', text: '', toolCalls: [{ id: 'a2', name: 'search', input: {} }] },
      { role: 'tool', callId: 'a2', text: 'blew up', error: true },
    ],
  });

  const c = calls[0];
  assert.equal(c.url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(c.method, 'POST');
  assert.equal(c.headerMap.authorization, 'Bearer sk-or-very-secret');
  assert.equal(c.body.model, 'anthropic/claude-sonnet-5.5');
  assert.equal(c.body.stream, true);
  assert.deepEqual(c.body.stream_options, { include_usage: true });
  assert.equal(c.body.max_tokens, 321);
  assert.deepEqual(c.body.tools, [{ type: 'function', function: { name: 'search', description: 'Searches', parameters: { type: 'object', properties: { q: { type: 'string' } } } } }]);
  assert.deepEqual(c.body.messages, [
    { role: 'system', content: 'System' },
    { role: 'user', content: 'Find the expense' },
    { role: 'assistant', content: 'Searching', tool_calls: [{ id: 'a1', type: 'function', function: { name: 'search', arguments: '{"q":"expense"}' } }] },
    { role: 'tool', tool_call_id: 'a1', content: 'found' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'a2', type: 'function', function: { name: 'search', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'a2', content: 'Error: blew up' },
  ]);
});

test('no tools field without tools; no product/project name in the headers', async () => {
  const { fetchImpl, calls } = fake(() => flow([delta({ content: 'ok' }, 'stop')]));
  await client(fetchImpl).chat(BASE);

  assert.ok(!('tools' in calls[0].body));
  assert.deepEqual(Object.keys(calls[0].headerMap).sort(), ['authorization', 'content-type']);
});

test('broken argument JSON does not throw: input {} and inputError set', async () => {
  const { fetchImpl } = fake(() => flow([
    delta({ tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'list_processes', arguments: '{"environment": ' } }] }),
    delta({}, 'tool_calls'),
  ]));
  const y = await client(fetchImpl).chat(BASE);

  assert.equal(y.toolCalls[0].name, 'list_processes');
  assert.deepEqual(y.toolCalls[0].input, {});
  assert.match(y.toolCalls[0].inputError!, /JSON/);
});

test('input that is not an object (array/number) sets inputError and input {}', async () => {
  const { fetchImpl } = fake(() => flow([delta({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'x', arguments: '[1,2]' } }] }, 'tool_calls')]));
  const y = await client(fetchImpl).chat(BASE);

  assert.deepEqual(y.toolCalls[0].input, {});
  assert.ok(y.toolCalls[0].inputError);
});

test('HTTP errors become clear AppErrors with a catalog key, the server message is appended, the key is in no message', async () => {
  for (const [state, chunk, key] of [[401, 'key is not valid', 'llm.invalidKey'], [402, 'insufficient credit', 'llm.noCredit'], [429, 'rate limit', 'llm.rateLimited'], [503, 'temporary error', 'llm.temporary']] as const) {
    const { fetchImpl } = fake(() => new Response(JSON.stringify({ error: { message: 'server-message' } }), { status: state, headers: { 'content-type': 'application/json' } }));

    await assert.rejects(client(fetchImpl).chat(BASE), (e: Error) => {
      assert.ok(e instanceof AppError);
      assert.match(e.message, new RegExp(chunk));
      assert.equal((e as AppError).key, key);
      assert.match(e.message, /server-message/);
      assert.ok(!e.message.includes('sk-or-very-secret'));
      return true;
    });
  }
});

test('an error response without a (JSON) body also gives an AppError', async () => {
  const { fetchImpl } = fake(() => new Response('<html>bad gateway</html>', { status: 502 }));
  await assert.rejects(client(fetchImpl).chat(BASE), (e: Error) => e instanceof AppError && /temporary error/.test(e.message));
});

test('an error event inside the stream becomes an AppError', async () => {
  const { fetchImpl } = fake(() => flow([delta({ content: 'a' }), ev({ error: { message: 'stream broke', code: 502 } })]));
  await assert.rejects(client(fetchImpl).chat(BASE), /stream broke/);
});

test('empty response (no text, no tools) → "The model returned an empty response."', async () => {
  const { fetchImpl } = fake(() => flow([delta({}, 'stop'), 'data: [DONE]\n\n']));
  await assert.rejects(client(fetchImpl).chat(BASE), (e: Error) => e instanceof AppError && e.message === 'The model returned an empty response.');
});

test('finish_reason mapping: length → length, unknown → other', async () => {
  const long = fake(() => flow([delta({ content: 'half' }, 'length')]));
  assert.equal((await client(long.fetchImpl).chat(BASE)).end, 'length');

  const other = fake(() => flow([delta({ content: 'x' }, 'content_filter')]));
  assert.equal((await client(other.fetchImpl).chat(BASE)).end, 'other');
});

test("OpenRouter comment lines (': OPENROUTER PROCESSING') and [DONE] are ignored", async () => {
  const { fetchImpl } = fake(() => flow([': OPENROUTER PROCESSING\n\n', delta({ content: 'a' }), ': OPENROUTER PROCESSING\n\n', delta({ content: 'b' }, 'stop'), 'data: [DONE]\n\n']));
  assert.equal((await client(fetchImpl).chat(BASE)).text, 'ab');
});

test('the abort signal is passed to fetch and AbortError reaches the caller', async () => {
  const controller = new AbortController();
  const { fetchImpl, calls } = fake(async () => {
    controller.abort();
    throw new DOMException('This operation was aborted', 'AbortError');
  });

  await assert.rejects(client(fetchImpl).chat(BASE, { signal: controller.signal }), (e: Error) => e.name === 'AbortError');
  assert.equal(calls[0].signal, controller.signal);
});

test('aborting while the stream is read raises AbortError', async () => {
  const controller = new AbortController();
  const enc = new TextEncoder();
  const { fetchImpl } = fake(() => new Response(new ReadableStream({
    start(c) { c.enqueue(enc.encode(delta({ content: 'a' }))); },
    pull() { controller.abort(); throw new DOMException('aborted', 'AbortError'); },
  })));

  await assert.rejects(client(fetchImpl).chat(BASE, { signal: controller.signal }), (e: Error) => e.name === 'AbortError');
});
