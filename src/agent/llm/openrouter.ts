import { AppError, userError } from '../../errors.ts';
import type { ToolCall, LlmRequest, LlmClient, LlmResponse, Message, ChatOptions, LlmUsage } from './types.ts';

export interface OpenRouterOptions {
  key: string;
  /** OpenRouter model name with the provider prefix (e.g. "anthropic/claude-sonnet-5.5"). */
  model: string;
  base?: string;
  fetchImpl?: typeof fetch;
}

const DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';

/** OpenRouter (OpenAI-compatible chat completions, SSE stream). This package's own adapter; it does not use codease-asistan's LLM layer. */
export class OpenRouterClient implements LlmClient {
  private readonly fetchImpl: typeof fetch;
  private readonly base: string;

  constructor(private readonly o: OpenRouterOptions) {
    this.fetchImpl = o.fetchImpl ?? fetch;
    this.base = (o.base ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  }

  async chat(request: LlmRequest, options: ChatOptions = {}): Promise<LlmResponse> {
    const res = await this.fetchImpl(`${this.base}/chat/completions`, {
      method: 'POST',
      // Authentication only; the optional HTTP-Referer / X-Title are not sent (no product/project name goes to a third party).
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.o.key}` },
      body: JSON.stringify({
        model: this.o.model,
        stream: true,
        stream_options: { include_usage: true },
        ...(request.maxTokens ? { max_tokens: request.maxTokens } : {}),
        messages: [{ role: 'system', content: request.system }, ...request.messages.map(toOpenAiMessage)],
        ...(request.tools.length
          ? { tools: request.tools.map((a) => ({ type: 'function', function: { name: a.name, description: a.description, parameters: a.schema } })) }
          : {}),
      }),
      signal: options.signal,
    });

    if (!res.ok) throw await this.httpError(res);
    if (!res.body) throw userError('llm.emptyResponse', {}, 502);

    let text = '';
    let end: string | null = null;
    let usage: LlmResponse['usage'];
    let billed: LlmUsage | undefined;
    const calls: Array<{ id: string; name: string; arg: string }> = [];

    try {
      for await (const data of sseData(res.body)) {
        if (data === '[DONE]') break;

        let event: SseEvent;

        try {
          event = JSON.parse(data) as SseEvent;
        } catch {
          continue;
        }

        if (event.error) throw userError('llm.streamBroken', { detail: this.cleanup(event.error.message ?? 'unknown error') }, 502);
        if (event.usage) usage = { input: event.usage.prompt_tokens ?? 0, output: event.usage.completion_tokens ?? 0 };
        if (event.usage && usage) billed = { model: this.o.model, ...usage, cached: event.usage.prompt_tokens_details?.cached_tokens ?? 0, ...(typeof event.usage.cost === 'number' ? { cost: event.usage.cost } : {}) };

        const choice = event.choices?.[0];

        if (!choice) continue;
        if (choice.finish_reason) end = choice.finish_reason;

        if (choice.delta?.content) {
          text += choice.delta.content;
          options.chunk?.(choice.delta.content);
        }

        for (const p of choice.delta?.tool_calls ?? []) {
          const c = (calls[p.index ?? 0] ??= { id: '', name: '', arg: '' });

          if (p.id) c.id = p.id;
          if (p.function?.name) c.name += p.function.name;
          if (p.function?.arguments) c.arg += p.function.arguments;
        }
      }
    } finally {
      if (billed) options.usage?.(billed);
    }

    const toolCalls = calls.flatMap((c, i) => (c ? [parseToolCall(c, i)] : []));

    if (!text && toolCalls.length === 0) throw userError('llm.emptyResponse', {}, 502);

    return { text, toolCalls, end: mapFinish(end), ...(usage ? { usage } : {}) };
  }

  private async httpError(res: Response): Promise<AppError> {
    const raw = await res.text().catch(() => '');
    let server = '';

    try {
      server = (JSON.parse(raw) as { error?: { message?: string } }).error?.message ?? '';
    } catch {
      // not JSON: no detail is added
    }

    const key =
      res.status === 401 ? 'llm.invalidKey'
      : res.status === 402 ? 'llm.noCredit'
      : res.status === 429 ? 'llm.rateLimited'
      : res.status >= 500 ? 'llm.temporary'
      : 'llm.rejected';

    return userError(key, { status: res.status, detail: server ? `: ${this.cleanup(server)}` : '' }, 502);
  }

  /** The key never leaks into the message even if the server echoed it; long messages are shortened. */
  private cleanup(message: string): string {
    const short = message.split('\n')[0].slice(0, 300);

    return this.o.key ? short.split(this.o.key).join('***') : short;
  }
}

interface SseEvent {
  choices?: Array<{ delta?: { content?: string | null; tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> }; finish_reason?: string | null }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number; prompt_tokens_details?: { cached_tokens?: number } | null };
  error?: { message?: string };
}

/** Yields the `data:` values of an SSE body in order; chunks may split mid-line, comment lines starting with `:` are skipped. */
async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    for (;;) {
      const { done, value } = await reader.read();

      buffer += decoder.decode(value, { stream: !done });

      let last: number;

      while ((last = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, last).replace(/\r$/, '');

        buffer = buffer.slice(last + 1);

        if (line.startsWith('data:')) yield line.slice(5).trimStart();
      }

      if (done) break;
    }

    if (buffer.startsWith('data:')) yield buffer.slice(5).trimStart();
  } finally {
    reader.cancel().catch(() => {});
  }
}

function parseToolCall(c: { id: string; name: string; arg: string }, order: number): ToolCall {
  const common = { id: c.id || `call-${order}`, name: c.name };

  if (!c.arg.trim()) return { ...common, input: {} };

  try {
    const input: unknown = JSON.parse(c.arg);

    if (typeof input !== 'object' || input === null || Array.isArray(input)) return { ...common, input: {}, inputError: 'The tool input must be a JSON object.' };

    return { ...common, input: input as Record<string, unknown> };
  } catch {
    return { ...common, input: {}, inputError: 'The tool input is not valid JSON.' };
  }
}

function mapFinish(b: string | null): LlmResponse['end'] {
  return b === 'tool_calls' ? 'tool' : b === 'stop' ? 'stop' : b === 'length' ? 'length' : 'other';
}

function toOpenAiMessage(m: Message): unknown {
  switch (m.role) {
    case 'user':
      return { role: 'user', content: m.text };
    case 'assistant':
      return {
        role: 'assistant',
        content: m.text || (m.toolCalls.length ? null : ''),
        ...(m.toolCalls.length ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input) } })) } : {}),
      };
    case 'tool':
      return { role: 'tool', tool_call_id: m.callId, content: m.error ? `Error: ${m.text}` : m.text };
  }
}
