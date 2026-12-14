import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GeminiClient, cleanSchema, toContents } from '../src/agent/llm/gemini.ts';
import type { LlmRequest } from '../src/agent/llm/types.ts';
import { AppError } from '../src/errors.ts';

interface Call { url: string; headerMap: Record<string, string>; body: Record<string, any>; signal?: AbortSignal | null }

function flow(chunks: string[], state = 200): Response {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({ start(c) { for (const p of chunks) c.enqueue(enc.encode(p)); c.close(); } });

  return new Response(body, { status: state, headers: { 'content-type': 'text/event-stream' } });
}

function fake(response: () => Response) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, headerMap: init.headers as Record<string, string>, body: JSON.parse(init.body as string), signal: init.signal });

    return response();
  }) as unknown as typeof fetch;

  return { fetchImpl, calls };
}

const ev = (parts: unknown[], finishReason?: string, usage?: unknown) => `data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts }, ...(finishReason ? { finishReason } : {}) }], ...(usage ? { usageMetadata: usage } : {}) })}\r\n\r\n`;
const BASE: LlmRequest = { system: 'System', messages: [{ role: 'user', text: 'Hello' }], tools: [] };
const client = (fetchImpl: typeof fetch, model = 'gemini-3.8-flash') => new GeminiClient({ key: 'AIza-very-secret', model, fetchImpl });

test('request: model in the URL (google/ prefix removed), key in the header only, system instruction, contents, no tools key without tools', async () => {
  const f = fake(() => flow([ev([{ text: 'Hi' }], 'STOP')]));

  await client(f.fetchImpl, 'google/gemini-3.8-flash').chat({ ...BASE, maxTokens: 50 });

  assert.equal(f.calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse');
  assert.equal(f.calls[0].headerMap['x-goog-api-key'], 'AIza-very-secret');
  assert.ok(!f.calls[0].url.includes('AIza') && !JSON.stringify(f.calls[0].body).includes('AIza'));
  assert.deepEqual(f.calls[0].body.systemInstruction, { parts: [{ text: 'System' }] });
  assert.deepEqual(f.calls[0].body.contents, [{ role: 'user', parts: [{ text: 'Hello' }] }]);
  assert.equal(f.calls[0].body.tools, undefined);
  assert.equal(f.calls[0].body.generationConfig.maxOutputTokens, 50);
});

test('text stream (split mid-line, CRLF) is passed on chunk by chunk; thought parts are skipped; usage and STOP are mapped', async () => {
  const full = ev([{ text: 'Hel' }]) + ev([{ thought: true, text: 'thinking…' }, { text: 'lo' }], 'STOP', { promptTokenCount: 12, candidatesTokenCount: 3, thoughtsTokenCount: 4 });
  const f = fake(() => flow([full.slice(0, 30), full.slice(30, 120), full.slice(120)]));
  const seen: string[] = [];
  const r = await client(f.fetchImpl).chat(BASE, { chunk: (x) => seen.push(x) });

  assert.deepEqual(seen, ['Hel', 'lo']);
  assert.deepEqual(r, { text: 'Hello', toolCalls: [], end: 'stop', usage: { input: 12, output: 7 } });
});

test('function calls: generated ids, args object, thought signature kept; end is "tool"; bad args give inputError', async () => {
  const f = fake(() => flow([ev([{ functionCall: { name: 'list_environments', args: { a: 1 } }, thoughtSignature: 'SIG1' }, { functionCall: { name: 'x', args: [1] } }], 'STOP')]));
  const r = await client(f.fetchImpl).chat({ ...BASE, tools: [{ name: 'list_environments', description: 'd', schema: { type: 'object', properties: {}, additionalProperties: false, $schema: 'x' }, readOnly: true, destructive: false }] });

  assert.equal(r.end, 'tool');
  assert.deepEqual(r.toolCalls[0], { id: 'call-0', name: 'list_environments', input: { a: 1 }, signature: 'SIG1' });
  assert.equal(r.toolCalls[1].inputError, 'The tool input must be a JSON object.');
  assert.deepEqual(f.calls[0].body.tools[0].functionDeclarations[0].parameters, { type: 'object', properties: {} }, 'unsupported schema keywords are dropped');
});

test('history: assistant tool calls (with signature) and consecutive tool results are rebuilt in Gemini format', () => {
  const contents = toContents([
    { role: 'user', text: 'go' },
    { role: 'assistant', text: 'ok', toolCalls: [{ id: 'c1', name: 'a', input: { x: 1 }, signature: 'S' }, { id: 'c2', name: 'b', input: {} }] },
    { role: 'tool', callId: 'c1', text: 'R1', error: false },
    { role: 'tool', callId: 'c2', text: 'bad', error: true },
    { role: 'assistant', text: 'done', toolCalls: [] },
  ]);

  assert.deepEqual(contents, [
    { role: 'user', parts: [{ text: 'go' }] },
    { role: 'model', parts: [{ text: 'ok' }, { functionCall: { name: 'a', args: { x: 1 } }, thoughtSignature: 'S' }, { functionCall: { name: 'b', args: {} } }] },
    { role: 'user', parts: [{ functionResponse: { name: 'a', response: { result: 'R1' } } }, { functionResponse: { name: 'b', response: { error: 'bad' } } }] },
    { role: 'model', parts: [{ text: 'done' }] },
  ]);
});

test('cleanSchema removes $schema/additionalProperties at any depth', () => {
  assert.deepEqual(cleanSchema({ $schema: 's', type: 'object', additionalProperties: false, properties: { a: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {} } } } }), { type: 'object', properties: { a: { type: 'array', items: { type: 'object', properties: {} } } } });
});

test('HTTP errors: key problems, rate limit, 5xx and others map to localised keys; the key never leaks', async () => {
  const cases: Array<[number, unknown, string]> = [
    [400, [{ error: { message: 'API key not valid. AIza-very-secret', status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } }], 'llm.geminiInvalidKey'],
    [403, { error: { message: 'denied' } }, 'llm.geminiInvalidKey'],
    [429, { error: { message: 'quota' } }, 'llm.geminiRateLimited'],
    [503, { error: { message: 'overloaded' } }, 'llm.geminiTemporary'],
    [404, { error: { message: 'model not found' } }, 'llm.geminiRejected'],
  ];

  for (const [status, body, key] of cases) {
    const f = fake(() => new Response(JSON.stringify(body), { status }));
    const e = await client(f.fetchImpl).chat(BASE).then(() => null, (x: unknown) => x as AppError & { key?: string });

    assert.ok(e instanceof AppError, String(status));
    assert.equal((e as unknown as { key?: string }).key, key, String(status));
    assert.ok(!e!.message.includes('AIza-very-secret'), 'key not in the message');
  }
});

test('an empty response and an error event are 502 AppErrors; the abort signal is passed on', async () => {
  const empty = fake(() => flow([ev([], 'STOP')]));
  await assert.rejects(() => client(empty.fetchImpl).chat(BASE), (e: AppError) => e.status === 502);

  const broken = fake(() => flow([`data: ${JSON.stringify({ error: { message: 'boom AIza-very-secret' } })}\n\n`]));
  await assert.rejects(() => client(broken.fetchImpl).chat(BASE), (e: AppError) => e.status === 502 && !e.message.includes('AIza-very-secret'));

  const controller = new AbortController();
  const ok = fake(() => flow([ev([{ text: 'x' }], 'STOP')]));
  await client(ok.fetchImpl).chat(BASE, { signal: controller.signal });
  assert.equal(ok.calls[0].signal, controller.signal);
});
