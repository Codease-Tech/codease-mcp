import { runInContext, type Context } from '../context.ts';
import type { ToolCollector } from '../tool-registry.ts';
import { t, type Locale } from '../i18n/index.ts';
import type { ToolCall, LlmClient, Message } from './llm/types.ts';

/** SSE events of a turn: `status` (a tool is running), `chunk` (streamed model text), `done` (final text). */
export type AgentEvent = { type: 'status'; text: string } | { type: 'chunk'; text: string } | { type: 'done'; text: string };

/** Tools that change something in CodEase. The user must approve each call before it runs (fail closed: no approver, no run). */
export const CODEASE_WRITE_TOOLS: ReadonlySet<string> = new Set([
  'create_process', 'open_version', 'push_process', 'save_process', 'activate_version', 'archive_version', 'set_version_test', 'start_work_item', 'work_item_action', 'discard_push',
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
  /** Asks the user to approve a CodEase-changing tool call; resolves true only on an explicit approval. */
  approve?: (call: ToolCall) => Promise<boolean>;
}

const RESULT_LIMIT = 20_000;
/** Work-folder file tools: shown as one friendly line instead of the tool name. */
/** The friendly status line for a tool (never its internal name). */
const STATUS_GROUPS: Record<string, 'chat.statusLook' | 'chat.statusFind' | 'chat.statusData' | 'chat.statusChange'> = {
  list_environments: 'chat.statusLook', environment_capabilities: 'chat.statusLook', platform_knowledge: 'chat.statusLook',
  list_processes: 'chat.statusFind', list_versions: 'chat.statusFind', list_start_steps: 'chat.statusFind', open_version: 'chat.statusFind',
  query_data: 'chat.statusData', get_work_item: 'chat.statusData', describe_form: 'chat.statusData', pull_process: 'chat.statusData',
  create_process: 'chat.statusChange', push_process: 'chat.statusChange', save_process: 'chat.statusChange', activate_version: 'chat.statusChange', archive_version: 'chat.statusChange',
  set_version_test: 'chat.statusChange', discard_push: 'chat.statusChange', start_work_item: 'chat.statusChange', work_item_action: 'chat.statusChange',
};
function statusKey(tool: string): 'chat.fileWork' | 'chat.toolRunning' | 'chat.statusLook' | 'chat.statusFind' | 'chat.statusData' | 'chat.statusChange' {
  return LOCAL_FILE_TOOLS.has(tool) ? 'chat.fileWork' : STATUS_GROUPS[tool] ?? 'chat.toolRunning';
}

const FILE_READ_TOOLS: ReadonlySet<string> = new Set(['read_file', 'search_file']);
const FILE_READ_NUDGE_AFTER = 5;

const LOCAL_FILE_TOOLS: ReadonlySet<string> = new Set(['read_file', 'search_file', 'edit_file', 'write_file', 'process_outline']);

/** The model/tool loop after a user message; returns the new full history (the caller's `history` array is not touched; nothing is kept on abort). */
export async function agentTurn(g: TurnInput): Promise<Message[]> {
  const messages: Message[] = [...g.history, { role: 'user', text: g.text }];
  const definitions = g.tools.definitions();
  let spoken = false;
  let fileReads = 0;

  for (let step = 1; step <= g.stepLimit; step++) {
    g.signal?.throwIfAborted();

    let stepSpoke = false;
    const response = await g.llm.chat(
      { system: g.system, messages: trimHistory(messages, g.historyLimit), tools: definitions },
      {
        signal: g.signal,
        chunk: (text) => {
          // Text of a later model step starts a new paragraph instead of running into the earlier one.
          if (!stepSpoke && spoken) g.event({ type: 'chunk', text: '\n\n' });

          stepSpoke = true;
          spoken = true;
          g.event({ type: 'chunk', text });
        },
      },
    );

    messages.push({ role: 'assistant', text: response.text, toolCalls: response.toolCalls });

    if (response.toolCalls.length === 0) {
      g.event({ type: 'done', text: response.text });

      return messages;
    }

    let anyRan = false;

    for (const [order, call] of response.toolCalls.entries()) {
      if (g.signal?.aborted) {
        if (anyRan) {
          // Write tools may have run: keep the record so the model does not retry. Calls that did not run get a result (call/result pairs stay intact).
          for (const remaining of response.toolCalls.slice(order)) messages.push({ role: 'tool', callId: remaining.id, text: 'The request was cancelled; the tool did not run.', error: true });
        }

        throwAbort(g.signal, anyRan ? messages : undefined);
      }

      g.event({ type: 'status', text: t(g.locale ?? 'en', statusKey(call.name)) });

      const result = await runTool(g, call);

      if (process.env.CODEASE_MCP_DEBUG) console.error(`[tool] ${call.name} ${result.error ? 'ERROR' : 'ok'}: ${result.text.slice(0, 300).replace(/\s+/g, ' ')}${call.name === 'work_item_action' ? ` <= ${JSON.stringify(call.input).slice(0, 1200)}` : ''}`);

      // Reading the process file piece by piece is slow: after several reads in one turn the result carries a reminder.
      if (FILE_READ_TOOLS.has(call.name) && ++fileReads > FILE_READ_NUDGE_AFTER) {
        result.text += '\n\n[Reminder: many file reads in this turn. `describe_form` returns forms, scripts and import plans in one call; if what you need is not there, ask the user instead of searching further.]';
      }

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

/**
 * Keeps the last `limit` messages. If the cut falls on a `tool` result or inside an assistant call, it moves forward so that
 * call/result pairs are never split and the history always starts with a `user` message. With no user message in the tail,
 * it starts from the last user message.
 */
export function trimHistory(messages: Message[], limit: number): Message[] {
  if (messages.length <= limit) return messages;

  let start = messages.length - limit;

  while (start < messages.length && messages[start].role !== 'user') start++;

  if (start >= messages.length) {
    start = messages.length - 1;

    while (start > 0 && messages[start].role !== 'user') start--;
  }

  return messages.slice(Math.max(start, 0));
}
