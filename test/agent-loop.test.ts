import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { agentTurn, trimHistory, type AgentEvent, type TurnInput } from '../src/agent/loop.ts';
import type { ToolCall, LlmRequest, LlmClient, LlmResponse, Message } from '../src/agent/llm/types.ts';
import { ToolCollector } from '../src/tool-registry.ts';
import { rootDir } from '../src/config.ts';
import type { Context } from '../src/context.ts';

const context = (root: string): Context => ({ root, environments: [], token: () => null });
const reply = (text: string): LlmResponse => ({ text, toolCalls: [], end: 'stop' });
const toolRequest = (...c: ToolCall[]): LlmResponse => ({ text: '', toolCalls: c, end: 'tool' });
const call = (id: string, name: string, input: Record<string, unknown> = {}, inputError?: string): ToolCall => ({ id, name, input, ...(inputError ? { inputError } : {}) });

/** Scripted fake model: returns the next response on each call; records the requests (with a copy of the messages). */
function scriptedLlm(responses: Array<LlmResponse | ((i: LlmRequest) => Promise<LlmResponse> | LlmResponse)>) {
  const requests: LlmRequest[] = [];
  let order = 0;
  const llm: LlmClient = {
    async chat(request, options) {
      requests.push({ ...request, messages: [...request.messages] });
      const y = responses[Math.min(order++, responses.length - 1)];
      const result = typeof y === 'function' ? await y(request) : y;

      if (result.text) options?.chunk?.(result.text);

      return result;
    },
  };

  return { llm, requests };
}

function tools() {
  const t = new ToolCollector();
  const runners: string[] = [];
  t.registerTool('get_root', { description: 'Returns the context root', inputSchema: {}, annotations: { readOnlyHint: true } }, async () => {
    await new Promise((r) => setTimeout(r, 5));
    runners.push('get_root');

    return { content: [{ type: 'text', text: rootDir() }] };
  });
  t.registerTool('add', { description: 'Adds', inputSchema: { a: z.number(), b: z.number() } }, async ({ a, b }: { a: number; b: number }) => {
    runners.push('add');

    return { content: [{ type: 'text', text: String(a + b) }] };
  });
  t.registerTool('long_output', { description: 'Very long text', inputSchema: {} }, async () => ({ content: [{ type: 'text', text: 'x'.repeat(5_100_000) }] }));

  return { t, runners };
}

function input(llm: LlmClient, extra: Partial<TurnInput> = {}): { g: TurnInput; events: AgentEvent[]; runners: string[] } {
  const { t, runners } = tools();
  const events: AgentEvent[] = [];
  const g: TurnInput = { llm, system: 'S', history: [], text: 'Hello', tools: t, context: context('/tmp/root-a'), stepLimit: 25, historyLimit: 40, event: (o) => events.push(o), ...extra };

  return { g, events, runners };
}

test("a reply without tools ends in one round; 'chunk' and 'done' events arrive, user+assistant are added to the history", async () => {
  const { llm, requests } = scriptedLlm([reply('Hi!')]);
  const { g, events } = input(llm);
  const result = await agentTurn(g);

  assert.deepEqual(events, [{ type: 'chunk', text: 'Hi!' }, { type: 'done', text: 'Hi!' }]);
  assert.deepEqual(result, [{ role: 'user', text: 'Hello' }, { role: 'assistant', text: 'Hi!', toolCalls: [] }]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].system, 'S');
  assert.deepEqual(requests[0].tools.map((a) => a.name).sort(), ['add', 'get_root', 'long_output']);
  assert.deepEqual(g.history, [], 'the caller history is not changed');
});

test('tool call → the tool runs inside the context → the result goes back to the model → final text', async () => {
  const { llm, requests } = scriptedLlm([toolRequest(call('c1', 'get_root'), call('c2', 'add', { a: 2, b: 3 })), reply('Done')]);
  const { g } = input(llm);
  const result = await agentTurn(g);

  assert.deepEqual(result.slice(2, 4), [
    { role: 'tool', callId: 'c1', text: '/tmp/root-a', error: false },
    { role: 'tool', callId: 'c2', text: '5', error: false },
  ]);
  assert.equal(result.at(-1)!.role, 'assistant');
  assert.equal(requests.length, 2);
  assert.equal(requests[1].messages.at(-1)!.role, 'tool');
});

test("a 'status' event comes before every tool call and never shows the internal tool name", async () => {
  const { llm } = scriptedLlm([toolRequest(call('c1', 'add', { a: 1, b: 1 }), call('c2', 'get_root')), reply('ok')]);
  const { g, events } = input(llm);
  await agentTurn(g);

  const states = events.filter((o) => o.type === 'status').map((o) => o.text);
  assert.equal(states.length, 2);
  assert.equal(states[0], 'Thinking…');
  assert.equal(states[1], 'Thinking…');
  assert.ok(states.every((s) => !/add|get_root/.test(s)));
});

test('a call with inputError, an unknown tool and invalid input become error results without running the tool; the turn goes on', async () => {
  const { llm } = scriptedLlm([
    toolRequest(call('c1', 'add', {}, 'The tool input is not valid JSON.'), call('c2', 'missing_tool'), call('c3', 'add', { a: 'two' })),
    reply('summed up'),
  ]);
  const { g, runners } = input(llm);
  const result = await agentTurn(g);
  const results = result.filter((m): m is Extract<Message, { role: 'tool' }> => m.role === 'tool');

  assert.equal(results.length, 3);
  assert.ok(results.every((s) => s.error));
  assert.match(results[0].text, /not valid JSON/);
  assert.match(results[1].text, /unknown tool/i);
  assert.match(results[2].text, /invalid input/i);
  assert.deepEqual(runners, [], 'no tool body ran');
  assert.equal(result.at(-1)!.role, 'assistant');
});

test('two concurrent agentTurn calls with different context roots: each tool sees its own root', async () => {
  const attempt = (root: string) => {
    const { llm } = scriptedLlm([toolRequest(call('c1', 'get_root')), reply('ok')]);
    const { g } = input(llm, { context: context(root) });

    return agentTurn(g);
  };
  const [a, b] = await Promise.all([attempt('/tmp/session-a'), attempt('/tmp/session-b')]);

  assert.equal((a[2] as { text: string }).text, '/tmp/session-a');
  assert.equal((b[2] as { text: string }).text, '/tmp/session-b');
});

test("step limit: if the model keeps asking for tools it stops after N steps with a 'done' event saying the limit was reached", async () => {
  const { llm, requests } = scriptedLlm([toolRequest(call('c', 'add', { a: 1, b: 1 }))]);
  const { g, events } = input(llm, { stepLimit: 3 });
  const result = await agentTurn(g);

  assert.equal(requests.length, 3);
  const last = events.at(-1)!;
  assert.equal(last.type, 'done');
  assert.match(last.text, /Step limit reached \(3\)/);
  assert.equal(result.at(-1)!.role, 'assistant', 'the history ends with an assistant message (the next user message is appended cleanly)');
  assert.equal(result.filter((m) => m.role === 'tool').length, 3);
});

test('a tool result is limited to 5 000 000 characters for the model and carries a truncation note', async () => {
  const { llm } = scriptedLlm([toolRequest(call('c1', 'long_output')), reply('ok')]);
  const history = await agentTurn(input(llm).g);
  const result = history[2] as { text: string };

  assert.ok(result.text.length < 5_000_200);
  assert.match(result.text, /… truncated/);
  assert.ok(result.text.startsWith('x'.repeat(5_000_000)));
});

test('signal abort: the running tool finishes, later ones do not run, AbortError is thrown, the caller history is intact', async () => {
  const controller = new AbortController();
  const t = new ToolCollector();
  const running: string[] = [];
  t.registerTool('first', { description: 'b', inputSchema: {} }, async () => {
    controller.abort();
    await new Promise((r) => setTimeout(r, 10));
    running.push('first-done');

    return { content: [{ type: 'text', text: 'b' }] };
  });
  t.registerTool('second', { description: 'i', inputSchema: {} }, async () => {
    running.push('second');

    return { content: [{ type: 'text', text: 'i' }] };
  });
  const old: Message[] = [{ role: 'user', text: 'before' }, { role: 'assistant', text: 'ok', toolCalls: [] }];
  const { llm, requests } = scriptedLlm([toolRequest(call('c1', 'first'), call('c2', 'second')), reply('never')]);
  const { g } = input(llm, { tools: t, history: old, signal: controller.signal });

  await assert.rejects(agentTurn(g), (e: Error) => e.name === 'AbortError');
  assert.deepEqual(running, ['first-done']);
  assert.equal(requests.length, 1, 'the model is not called after the abort');
  assert.deepEqual(old, [{ role: 'user', text: 'before' }, { role: 'assistant', text: 'ok', toolCalls: [] }]);
  assert.equal(g.history, old);
});

test('an already aborted signal: the model is never called', async () => {
  const controller = new AbortController();
  controller.abort();
  const { llm, requests } = scriptedLlm([reply('x')]);

  await assert.rejects(agentTurn(input(llm, { signal: controller.signal }).g), (e: Error) => e.name === 'AbortError');
  assert.equal(requests.length, 0);
});

test('trimHistory: the last two turns stay whole, older turns shrink to user + final text, the oldest go first', () => {
  const k = (m: string): Message => ({ role: 'user', text: m });
  const a = (id: string): Message => ({ role: 'assistant', text: '', toolCalls: [call(id, 'add')] });
  const s = (id: string): Message => ({ role: 'tool', callId: id, text: '1', error: false });
  const last = (m: string): Message => ({ role: 'assistant', text: m, toolCalls: [] });
  const all = [k('1'), a('x'), s('x'), last('r1'), k('2'), a('y'), s('y'), last('r2'), k('3'), last('r3')];

  assert.deepEqual(trimHistory(all, 100), all);
  // limit=9: turn 1 shrinks to [user, final text]; turns 2 and 3 are whole
  assert.deepEqual(trimHistory(all, 9), [k('1'), last('r1'), ...all.slice(4)]);
  // limit=6: turn 1 no longer fits and goes; the last two turns are kept whole
  assert.deepEqual(trimHistory(all, 6), all.slice(4));
  // limit=1: the last two turns are still kept (limit only bounds the older ones)
  assert.deepEqual(trimHistory(all, 1), all.slice(4));
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9]) assert.equal(trimHistory(all, n)[0].role, 'user');
});

test('trimHistory: a long tool-heavy turn followed by a short answer keeps the request and the question (regression: "1" lost its context)', () => {
  const msgs: Message[] = [{ role: 'user', text: 'Mali işler masraf formu, KDV' }];
  for (let i = 0; i < 23; i++) msgs.push({ role: 'assistant', text: '', toolCalls: [call(`c${i}`, 'add')] }, { role: 'tool', callId: `c${i}`, text: 'x'.repeat(60_000), error: false });
  msgs.push({ role: 'assistant', text: 'Hangi yapıyı tercih edersiniz?', toolCalls: [] }, { role: 'user', text: '1' });

  const trimmed = trimHistory(msgs, 40);
  assert.equal(trimmed.length, msgs.length);
  assert.equal(trimmed[0].role === 'user' && trimmed[0].text, 'Mali işler masraf formu, KDV');
  assert.equal(trimmed.at(-2)?.role === 'assistant' && (trimmed.at(-2) as { text: string }).text, 'Hangi yapıyı tercih edersiniz?');
  // the previous turn's tool results are shortened
  assert.ok(trimmed.every((m) => m.role !== 'tool' || m.text.length < 50_100));
});

test('trimHistory: inside the current turn only results older than the last steps are shortened; a cancelled older turn is dropped', () => {
  const msgs: Message[] = [{ role: 'user', text: 'old, cancelled' }, { role: 'assistant', text: '', toolCalls: [call('z', 'add')] }, { role: 'tool', callId: 'z', text: 'r', error: false }, { role: 'user', text: 'now' }];
  for (let i = 0; i < 10; i++) msgs.push({ role: 'assistant', text: '', toolCalls: [call(`n${i}`, 'add')] }, { role: 'tool', callId: `n${i}`, text: 'y'.repeat(60_000), error: false });

  const trimmed = trimHistory(msgs, 4);
  assert.equal(trimmed[0].role === 'user' && trimmed[0].text, 'old, cancelled'); // previous turn is always kept
  const tools = trimmed.filter((m) => m.role === 'tool');
  assert.equal(tools.filter((m) => m.text.length > 50_100).length, 6);
  assert.equal(tools.filter((m) => m.text.length <= 50_100).length, tools.length - 6);
  assert.deepEqual(trimHistory([{ role: 'user', text: 'a' }, { role: 'user', text: 'b' }, { role: 'user', text: 'c' }], 1), [{ role: 'user', text: 'b' }, { role: 'user', text: 'c' }]);
});

test('agentTurn: the history limit applies (the model only sees the trimmed history)', async () => {
  const old: Message[] = [];
  for (let i = 0; i < 30; i++) old.push({ role: 'user', text: `s${i}` }, { role: 'assistant', text: `c${i}`, toolCalls: [] });

  const { llm, requests } = scriptedLlm([reply('ok')]);
  await agentTurn(input(llm, { history: old, historyLimit: 10 }).g);

  assert.ok(requests[0].messages.length <= 10);
  assert.equal(requests[0].messages[0].role, 'user');
  assert.deepEqual(requests[0].messages.at(-1), { role: 'user', text: 'Hello' });
});

test('review: an abort after a tool ran carries partialHistory (call + results complete, the call that did not run gets a "did not run" result)', async () => {
  const controller = new AbortController();
  const t = new ToolCollector();
  t.registerTool('writer', { description: 'y', inputSchema: {} }, async () => { controller.abort(); return { content: [{ type: 'text', text: 'written' }] }; });
  t.registerTool('later', { description: 's', inputSchema: {} }, async () => ({ content: [{ type: 'text', text: 'x' }] }));
  const { llm } = scriptedLlm([toolRequest(call('c1', 'writer'), call('c2', 'later')), reply('never')]);
  const { g } = input(llm, { tools: t, signal: controller.signal });

  await assert.rejects(agentTurn(g), (e: Error & { partialHistory?: Message[] }) => {
    assert.equal(e.name, 'AbortError');
    const k = e.partialHistory!;
    assert.deepEqual(k.map((m) => m.role), ['user', 'assistant', 'tool', 'tool']);
    assert.deepEqual(k[2], { role: 'tool', callId: 'c1', text: 'written', error: false });
    assert.equal((k[3] as { error: boolean; text: string }).error, true);
    assert.match((k[3] as { text: string }).text, /did not run/);
    return true;
  });
});

test('review: no partialHistory when aborted before any tool ran', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(agentTurn(input(scriptedLlm([reply('x')]).llm, { signal: controller.signal }).g), (e: Error & { partialHistory?: unknown }) => e.partialHistory === undefined);
});

test('CodEase-changing tools need the approver: no approver or a refusal means the tool does not run and the model gets an error result; approval runs it; read-only tools never ask', async () => {
  const ran: string[] = [];
  const collector = new ToolCollector();
  collector.registerTool('create_process', { description: 'writes', inputSchema: {}, annotations: { readOnlyHint: false } }, async () => { ran.push('create_process'); return { content: [{ type: 'text', text: 'created' }] }; });
  collector.registerTool('list_processes', { description: 'reads', inputSchema: {}, annotations: { readOnlyHint: true } }, async () => { ran.push('list_processes'); return { content: [{ type: 'text', text: 'list' }] }; });

  const run = async (approve: TurnInput['approve']) => {
    ran.length = 0;
    const asked: string[] = [];
    const { llm } = scriptedLlm([toolRequest(call('a', 'list_processes'), call('b', 'create_process')), reply('end')]);
    const messages = await agentTurn({ llm, system: 's', history: [], text: 'go', tools: collector, context: context(rootDir()), stepLimit: 5, historyLimit: 40, event: () => {}, ...(approve ? { approve: async (c) => { asked.push(c.name); return approve(c); } } : {}) });

    return { messages, asked, ran: [...ran] };
  };

  const none = await run(undefined);
  assert.deepEqual(none.ran, ['list_processes'], 'fail closed without an approver');
  assert.match((none.messages.find((m) => m.role === 'tool' && m.callId === 'b') as { text: string }).text, /did not approve/);

  const no = await run(async () => false);
  assert.deepEqual(no.asked, ['create_process'], 'only the changing tool asked');
  assert.deepEqual(no.ran, ['list_processes']);

  const yes = await run(async () => true);
  assert.deepEqual(yes.ran, ['list_processes', 'create_process']);

  const thrown = await run(async () => { throw new Error('boom'); });
  assert.deepEqual(thrown.ran, ['list_processes'], 'an approver error counts as a refusal');
});

test('after five file reads in one turn the tool result carries a reminder to use describe_form', async () => {
  const calls = Array.from({ length: 7 }, (_, i) => call(`r${i}`, 'read_file', { n: i }));
  const { llm } = scriptedLlm([toolRequest(...calls), reply('ok')]);
  const { g } = input(llm);

  g.tools.registerTool('read_file', { description: 'Reads', inputSchema: { n: z.number() }, annotations: { readOnlyHint: true } }, async () => ({ content: [{ type: 'text', text: 'text' }] }));

  const history = await agentTurn(g);
  const results = history.filter((m) => m.role === 'tool').map((m) => (m as { text: string }).text);

  assert.equal(results.length, 7);
  assert.deepEqual(results.map((x) => /describe_form/.test(x)), [false, false, false, false, false, true, true]);
});

test('a reply that announces a write tool without calling it is nudged once; a question to the user is not', async () => {
  const { llm, requests } = scriptedLlm([reply('Şimdi push_process çağrısını gönderiyorum.'), reply('Gerekli dosya çok büyük, gönderemedim.')]);
  const { g, events } = input(llm);
  const result = await agentTurn(g);

  assert.equal(requests.length, 2);
  assert.equal(result[2].role, 'user');
  assert.match((result[2] as { text: string }).text, /Call the tool now/);
  assert.equal(events.filter((e) => e.type === 'done').length, 1, 'only the final reply ends the turn');

  const asking = scriptedLlm([reply('push_process ile göndereyim mi?')]);
  await agentTurn(input(asking.llm).g);
  assert.equal(asking.requests.length, 1);

  for (const promise of ['Süreç dosyasını hazırlayıp göndereceğim (push). İşleme başlıyorum.', 'I will push the file now.']) {
    const p = scriptedLlm([reply(promise), reply('Gönderemedim: dosya çok büyük.')]);
    await agentTurn(input(p.llm).g);
    assert.equal(p.requests.length, 2, promise);
  }

  for (const plain of ['Bunu bilmiyorum.', 'Değişiklik tamamlandı ve kaydedildi.']) {
    const p = scriptedLlm([reply(plain)]);
    await agentTurn(input(p.llm).g);
    assert.equal(p.requests.length, 1, plain);
  }

  const stubborn = scriptedLlm([reply('push_process çağırıyorum.')]);
  await agentTurn(input(stubborn.llm).g);
  assert.equal(stubborn.requests.length, 2, 'a second promise ends the turn: one nudge per turn');
});

test('after save_process the model is asked once to read back what the server kept; verifying first, or no save, needs no nudge', async () => {
  const withTools = (llm: LlmClient) => {
    const g = input(llm).g;

    for (const name of ['save_process', 'pull_process']) g.tools.registerTool(name, { description: name, inputSchema: {} }, async () => ({ content: [{ type: 'text', text: 'ok' }] }));

    return { ...g, approve: async () => true };
  };

  const lazy = scriptedLlm([toolRequest(call('1', 'save_process')), reply('Kaydedildi.'), reply('Doğrulandı.')]);
  await agentTurn(withTools(lazy.llm));
  assert.equal(lazy.requests.length, 3);
  assert.match((lazy.requests[2].messages.at(-1) as { text: string }).text, /did not read back/);

  const careful = scriptedLlm([toolRequest(call('1', 'save_process')), toolRequest(call('2', 'pull_process')), reply('Kaydedildi ve doğrulandı.')]);
  await agentTurn(withTools(careful.llm));
  assert.equal(careful.requests.length, 3);

  const nothing = scriptedLlm([reply('Merhaba.')]);
  await agentTurn(withTools(nothing.llm));
  assert.equal(nothing.requests.length, 1);
});

/** Runs a turn with a fake work_item_action that answers from `outcomes` in order (an Error = a failed call). */
async function repeatedActions(outcomes: Array<string | Error>, actions: string[] = []) {
  const { llm, requests } = scriptedLlm([
    ...outcomes.map((_, i) => toolRequest(call(`w${i}`, 'work_item_action', { action: actions[i] ?? 'Send' }), call(`a${i}`, 'add', { a: 1, b: 1 }))),
    reply('Finished.'),
  ]);
  const { g, events } = input(llm);
  let order = 0;
  g.tools.registerTool('work_item_action', { description: 'x', inputSchema: { action: z.string() } }, async () => {
    const outcome = outcomes[order++];

    return outcome instanceof Error ? { content: [{ type: 'text', text: outcome.message }], isError: true } : { content: [{ type: 'text', text: outcome }] };
  });

  const messages = await agentTurn({ ...g, approve: async () => true });

  return { messages, requests, last: events.at(-1)! };
}

const reminders = (messages: Array<{ role: string; text: string }>): number => messages.filter((m) => m.role === 'tool' && /Reminder: this is the same error/.test(m.text)).length;

test('repeated error: the turn goes on; from the 3rd time the result reminds the model to change its approach', async () => {
  // Other tools succeed in between and the ids in the message differ: still the same error.
  const { messages, requests, last } = await repeatedActions([1, 2, 3, 4, 5].map((n) => new Error(`commit: item 622f0bdd-3719-446f-8472-301b9058d58${n} (line ${n}): undefined cannot be converted`)));

  assert.equal(requests.length, 6);
  assert.equal(last.text, 'Finished.');
  assert.equal(reminders(messages), 3);
});

test('repeated error: different errors, the write-spacing wait and a success of the same action give no reminder', async () => {
  const wait = (n: number) => new Error(`To spare the server, write operations are at least 5 seconds apart; try again in ${n} s (wait).`);
  const same = new Error('No participant');

  for (const outcomes of [[new Error('a'), new Error('b'), new Error('c'), new Error('d')], [wait(1), wait(2), wait(1), wait(3)], [same, same, 'ok', same, same]]) {
    const { messages, last } = await repeatedActions(outcomes);

    assert.equal(last.text, 'Finished.');
    assert.equal(reminders(messages), 0);
  }
});

test('repeated error: a success of another action does not reset the count of the failing one', async () => {
  const same = new Error('No participant');
  const { messages } = await repeatedActions([same, 'ok', same, 'ok', same], ['Invite', 'Send', 'Invite', 'Send', 'Invite']);

  assert.equal(reminders(messages), 1);
});

test('repeated error: equal errors of parallel calls in one step count once (the model has not seen them yet)', async () => {
  const bad = (step: number) => toolRequest(...[1, 2, 3].map((n) => call(`${step}-${n}`, 'missing_tool')));
  const { llm, requests } = scriptedLlm([bad(1), bad(2), reply('Gave up.')]);
  const { g, events } = input(llm);
  await agentTurn(g);

  assert.equal(requests.length, 3);
  assert.equal(events.at(-1)!.text, 'Gave up.');
});

test('append-only model: a short history is sent once, not twice (regression: the turn was duplicated and never cached)', async () => {
  let n = 0;
  const { llm, requests } = scriptedLlm([() => (++n < 5 ? toolRequest(call(`c${n}`, 'add', { a: 1, b: 2 })) : reply('done'))]);

  await agentTurn(input({ ...llm, appendOnly: true }, { historyLimit: 40 }).g);

  assert.deepEqual(requests.map((r) => r.messages.length), [1, 3, 5, 7, 9]);
  for (let i = 1; i < requests.length; i++) assert.deepEqual(requests[i].messages.slice(0, requests[i - 1].messages.length), requests[i - 1].messages);
});

test('append-only model: inside a turn every request extends the previous one, and the raw content comes back', async () => {
  const native = { provider: 'anthropic' as const, content: [{ type: 'thinking', thinking: '', signature: 's' }] };
  let n = 0;
  const { llm, requests } = scriptedLlm([() => (++n < 8 ? { ...toolRequest(call(`c${n}`, 'add', { a: 1, b: 2 })), native } : reply('done'))]);
  const history: Message[] = Array.from({ length: 6 }, (_, i): Message[] => [{ role: 'user', text: `q${i}` }, { role: 'assistant', text: `a${i}`, toolCalls: [] }]).flat();

  await agentTurn(input({ ...llm, appendOnly: true }, { history, historyLimit: 10 }).g);

  assert.equal(requests.length, 8);
  for (let i = 1; i < requests.length; i++) assert.deepEqual(requests[i].messages.slice(0, requests[i - 1].messages.length), requests[i - 1].messages);
  assert.ok(requests[0].messages.length <= 10, 'trimmed once, at the start of the turn');
  assert.deepEqual((requests[1].messages.at(-2) as { native?: unknown }).native, native);
});
