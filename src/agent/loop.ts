import { runInContext, type Context } from '../context.ts';
import type { ToolCollector } from '../tool-registry.ts';
import { t, type Locale } from '../i18n/index.ts';
import type { ToolCall, LlmClient, LlmUsage, Message } from './llm/types.ts';

/** SSE events of a turn: `status` (a tool is running), `chunk` (streamed model text), `done` (final text). */
export type AgentEvent = { type: 'status'; text: string } | { type: 'chunk'; text: string } | { type: 'done'; text: string };

/** Tools that change something in CodEase. The user must approve each call before it runs (fail closed: no approver, no run). */
export const CODEASE_WRITE_TOOLS: ReadonlySet<string> = new Set([
  'create_folder', 'create_process', 'open_version', 'push_process', 'save_process', 'activate_version', 'archive_version', 'set_version_test', 'start_work_item', 'work_item_action', 'discard_push',
]);

export interface TurnInput {
  llm: LlmClient;
  system: string;
  history: Message[];
  text: string;
  tools: ToolCollector;
  context: Context;
  stepLimit: number;
  historyLimit: number;
  /** Language of user-visible texts produced by the loop itself (status line, step-limit notice); default English. */
  locale?: Locale;
  signal?: AbortSignal;
  event: (o: AgentEvent) => void;
  /** Tokens of every model call of the turn. */
  usage?: (u: LlmUsage) => void;
  /** Asks the user to approve a CodEase-changing tool call; resolves true only on an explicit approval. */
  approve?: (call: ToolCall) => Promise<boolean>;
}

const RESULT_LIMIT = 5_000_000;
/** An append-only turn larger than this (characters; roughly 600 000 tokens) is trimmed after all, before it outgrows the model's context. */
const APPEND_ONLY_LIMIT = 2_000_000;
const sizeOf = (messages: Message[]): number => messages.reduce((n, m) => n + m.text.length + (m.role === 'assistant' ? JSON.stringify(m.native?.content ?? m.toolCalls).length : 0), 0);
const FILE_READ_TOOLS: ReadonlySet<string> = new Set(['read_file', 'search_file']);
const FILE_READ_NUDGE_AFTER = 5;

const ANNOUNCE_NUDGE = '[System note, not from the user: your last reply said you would call a tool but made no call. Call the tool now in this reply. If you cannot (too large, missing input, no suitable tool), say plainly what blocks you and do not claim anything was done.]';
const VERIFY_NUDGE = '[System note, not from the user: you saved a process in this turn but did not read back what the server kept. Do step 6 of the workflow now: pull_process of the saved version, process_outline / describe_form for the main pools, and for each settings pool start_work_item, get_work_item, work_item_action and a second start_work_item to check that a sample row persisted. Fix what is wrong, then give the final summary. If you cannot, say plainly what blocks you.]';
const VERIFY_TOOLS: ReadonlySet<string> = new Set(['pull_process', 'get_work_item']);
const ACTION_TOOLS = [...CODEASE_WRITE_TOOLS, 'write_file', 'edit_file'];

/** After the same call failed with the same error this often, its result carries a reminder to change the approach. The turn goes on (only `stepLimit` ends it). */
const REPEATED_ERROR_REMINDER = 3;
/** The write gate's "wait a few seconds" answer (codease/writer.ts): retrying it is correct, so it is never counted. */
const WAIT_ERROR = /try again in \d+ s \(wait\)/;

/** What is being attempted: the tool, plus the action for work_item_action (another action succeeding says nothing about this one). */
const attemptKey = (call: ToolCall): string => `${call.name}|${typeof call.input?.action === 'string' ? call.input.action : ''}`;

/** The error without ids and numbers, so the same failure on another work item or line counts as the same. */
const errorKey = (text: string): string => text.replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, '#').replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();

/** First-person "I am doing / will do it now" phrases (Turkish and English) that name an action verb. */
const PROMISE = new RegExp(
  '(gönder|başl|başlat|hazırl|yükl|uygul|oluştur|güncell|çağır|kaydet|aktar|birleştir|yap|çalıştır)\\p{L}*(yorum|eceğim|acağım)(?![\\p{L}])' +
    "|\\bpush\\b|\\b(I will|I'll|I am going to|I am now|I'm now|starting now|proceeding)\\b",
  'iu',
);

/** True when a final reply promises to act ("İşleme başlıyorum", "I will push it") or names a changing tool, and is not a question to the user: a promise without a call. */
function announcesWithoutCalling(text: string): boolean {
  const trimmed = text.trim();

  if (trimmed === '' || /[?？]$/.test(trimmed)) return false;

  return ACTION_TOOLS.some((name) => trimmed.includes(name)) || PROMISE.test(trimmed);
}

/** The model/tool loop after a user message; returns the new full history (the caller's `history` array is not touched; nothing is kept on abort). */
export async function agentTurn(g: TurnInput): Promise<Message[]> {
  const messages: Message[] = [...g.history, { role: 'user', text: g.text }];
  const turnStart = messages.length;
  // A copy: trimHistory returns the same array when there is nothing to trim, and `messages` grows during the turn (the new part would be sent twice).
  const trimmedStart = [...trimHistory(messages, g.historyLimit)];
  const forModel = (): Message[] => {
    if (!g.llm.appendOnly) return trimHistory(messages, g.historyLimit);

    const whole = [...trimmedStart, ...messages.slice(turnStart)];

    return sizeOf(whole) > APPEND_ONLY_LIMIT ? trimHistory(messages, g.historyLimit) : whole;
  };
  const definitions = g.tools.definitions();
  let spoken = false;
  let fileReads = 0;
  let nudged = false;
  let verifyNudged = false;
  let savedUnverified = false;
  /** Attempt → error → number of steps it failed in; a success of the same attempt clears it. */
  const failures = new Map<string, Map<string, number>>();

  for (let step = 1; step <= g.stepLimit; step++) {
    g.signal?.throwIfAborted();

    let stepSpoke = false;
    const response = await g.llm.chat(
      { system: g.system, messages: forModel(), tools: definitions },
      {
        signal: g.signal,
        usage: g.usage,
        chunk: (text) => {
          // Text of a later model step starts a new paragraph instead of running into the earlier one.
          if (!stepSpoke && spoken) g.event({ type: 'chunk', text: '\n\n' });

          stepSpoke = true;
          spoken = true;
          g.event({ type: 'chunk', text });
        },
      },
    );

    messages.push({ role: 'assistant', text: response.text, toolCalls: response.toolCalls, ...(response.native ? { native: response.native } : {}) });

    // The model announced a change ("I am calling push_process") but made no call: tell it once to act now or say what blocks it, instead of ending the turn on a promise.
    if (response.toolCalls.length === 0 && !nudged && step < g.stepLimit && announcesWithoutCalling(response.text)) {
      nudged = true;
      messages.push({ role: 'user', text: ANNOUNCE_NUDGE });

      continue;
    }

    // A process was saved in this turn and the model stops without reading back what the server kept: ask once for the verification.
    if (response.toolCalls.length === 0 && savedUnverified && !verifyNudged && step < g.stepLimit) {
      verifyNudged = true;
      messages.push({ role: 'user', text: VERIFY_NUDGE });

      continue;
    }

    if (response.toolCalls.length === 0) {
      g.event({ type: 'done', text: response.text });

      return messages;
    }

    let anyRan = false;
    const countedThisStep = new Set<string>();

    for (const [order, call] of response.toolCalls.entries()) {
      if (g.signal?.aborted) {
        if (anyRan) {
          // Write tools may have run: keep the record so the model does not retry. Calls that did not run get a result (call/result pairs stay intact).
          for (const remaining of response.toolCalls.slice(order)) messages.push({ role: 'tool', callId: remaining.id, text: 'The request was cancelled; the tool did not run.', error: true });
        }

        throwAbort(g.signal, anyRan ? messages : undefined);
      }

      g.event({ type: 'status', text: t(g.locale ?? 'en', 'widget.thinking') });

      const result = await runTool(g, call);

      if (process.env.CODEASE_MCP_DEBUG) console.error(`[tool] ${call.name} ${result.error ? 'ERROR' : 'ok'}: ${result.text.slice(0, 300).replace(/\s+/g, ' ')}${call.name === 'work_item_action' ? ` <= ${JSON.stringify(call.input).slice(0, 1200)}` : ''}`);

      const attempt = attemptKey(call);

      if (!result.error) failures.delete(attempt);
      else if (!WAIT_ERROR.test(result.text)) {
        const error = errorKey(result.text);

        // Parallel calls of one step count once: the model has not seen the error yet.
        if (!countedThisStep.has(`${attempt}|${error}`)) {
          countedThisStep.add(`${attempt}|${error}`);

          const counts = failures.get(attempt) ?? new Map<string, number>();
          const count = (counts.get(error) ?? 0) + 1;
          counts.set(error, count);
          failures.set(attempt, counts);

          if (count >= REPEATED_ERROR_REMINDER) result.text += `\n\n[Reminder: this is the same error for the ${count}th time. Repeating the call will not help: find the cause and change what the message names, then go on.]`;
        }
      }

      // Reading the process file piece by piece is slow: after several reads in one turn the result carries a reminder.
      if (FILE_READ_TOOLS.has(call.name) && ++fileReads > FILE_READ_NUDGE_AFTER) {
        result.text += '\n\n[Reminder: many file reads in this turn. `describe_form` returns forms, scripts and import plans in one call; if what you need is not there, ask the user instead of searching further.]';
      }

      if (call.name === 'save_process' && !result.error) savedUnverified = true;
      else if (VERIFY_TOOLS.has(call.name) && !result.error) savedUnverified = false;

      messages.push({ role: 'tool', callId: call.id, text: truncate(result.text), error: result.error });
      anyRan = true;
    }

    if (g.signal?.aborted) throwAbort(g.signal, messages);
  }

  const limit = t(g.locale ?? 'en', 'chat.stepLimit', { limit: g.stepLimit });

  messages.push({ role: 'assistant', text: limit, toolCalls: [] });
  g.event({ type: 'done', text: limit });

  return messages;
}

/** Throws the AbortError with the consistent history so far (tool results included) attached; the caller may keep it. */
function throwAbort(signal: AbortSignal, partialHistory?: Message[]): never {
  try {
    signal.throwIfAborted();
  } catch (e) {
    if (partialHistory) (e as { partialHistory?: Message[] }).partialHistory = [...partialHistory];

    throw e;
  }

  throw new DOMException('Aborted', 'AbortError');
}

async function runTool(g: TurnInput, call: ToolCall): Promise<{ text: string; error: boolean }> {
  if (call.inputError) return { text: call.inputError, error: true };

  if (CODEASE_WRITE_TOOLS.has(call.name)) {
    const approved = g.approve ? await g.approve(call).catch(() => false) : false;

    if (!approved) return { text: 'The user did not approve this action (declined, no answer in time, or approval is not available); nothing was done. Do not retry it unless the user asks again.', error: true };
  }

  try {
    return await runInContext(g.context, () => g.tools.call(call.name, call.input));
  } catch (e) {
    return { text: `Unexpected error while running the tool: ${String((e as Error)?.message ?? e).split('\n')[0]}`, error: true };
  }
}

const truncate = (text: string): string => (text.length > RESULT_LIMIT ? `${text.slice(0, RESULT_LIMIT)}\n… truncated (${text.length - RESULT_LIMIT} more characters)` : text);

/** A tool result outside the newest steps keeps this many characters (the model remembers what was done, the bulk is dropped). */
const OLD_RESULT_LIMIT = 50_000;
/** Tool results of the last this-many steps of the current turn stay whole. */
const RECENT_STEPS = 6;

const shrinkResult = (m: Message): Message =>
  m.role === 'tool' && m.text.length > OLD_RESULT_LIMIT ? { ...m, text: `${m.text.slice(0, OLD_RESULT_LIMIT)}\n… (${m.text.length - OLD_RESULT_LIMIT} more characters not kept)` } : m;

/**
 * History for the model, cut at turn boundaries (a turn = one user message and everything the model did for it) and never inside a turn:
 * - the current (last) turn is kept whole; only the tool results older than its last few steps are shortened;
 * - the turn before it is kept whole too (the answer to the model's own question must see what it asked), with shortened tool results;
 * - older turns shrink to the user message and the model's final text, and the oldest of them go first when `limit` is exceeded.
 * Call/result pairs are never split and the history always starts with a `user` message. `limit` only bounds the older turns:
 * the last two turns are always kept, so one long tool-heavy turn cannot push the request it answers out of the window.
 */
export function trimHistory(messages: Message[], limit: number): Message[] {
  if (messages.length <= limit) return messages;

  const starts = messages.flatMap((m, i) => (m.role === 'user' ? [i] : []));

  if (starts.length === 0) return messages;

  const turns = starts.map((from, n) => messages.slice(from, starts[n + 1] ?? messages.length));
  const current = turns.at(-1) ?? [];
  const previous = turns.length > 1 ? turns[turns.length - 2] : [];
  const older = turns.slice(0, -2);

  let toolsLeft = current.filter((m) => m.role === 'tool').length - RECENT_STEPS;
  const currentKept = current.map((m) => (m.role === 'tool' && toolsLeft-- > 0 ? shrinkResult(m) : m));
  const previousKept = previous.map(shrinkResult);

  // An older turn becomes [user, final model text]; one without a final text (cancelled midway) is dropped.
  const compact = older.flatMap((turn): Message[][] => {
    const answer = [...turn].reverse().find((m) => m.role === 'assistant' && m.text.trim());

    return answer && answer.role === 'assistant' ? [[turn[0], { role: 'assistant', text: answer.text, toolCalls: [] }]] : [];
  });

  let budget = Math.max(limit - currentKept.length - previousKept.length, 0);
  const keptOlder: Message[][] = [];

  for (let i = compact.length - 1; i >= 0 && compact[i].length <= budget; i--) {
    keptOlder.unshift(compact[i]);
    budget -= compact[i].length;
  }

  return [...keptOlder.flat(), ...previousKept, ...currentKept];
}
