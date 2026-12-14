import { AppError, userError } from '../../errors.ts';
import type { ToolCall, LlmRequest, LlmClient, LlmResponse, Message } from './types.ts';

export interface GeminiOptions {
  key: string;
  /** Gemini model name ("gemini-3.8-flash"); a leading "google/" (the OpenRouter spelling) is accepted and removed. */
  model: string;
  base?: string;
  fetchImpl?: typeof fetch;
}

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

/**
 * Google Gemini, `generateContent` API with SSE streaming (`models/<model>:streamGenerateContent?alt=sse`, header
 * `x-goog-api-key`). Stateless: the whole history is sent on every call. Thought signatures that Gemini attaches to
 * function calls are kept on the ToolCall (`signature`) and sent back unchanged, as the thinking models require.
 */
export class GeminiClient implements LlmClient {
  private readonly fetchImpl: typeof fetch;
  private readonly base: string;
  private readonly model: string;

  constructor(private readonly o: GeminiOptions) {
    this.fetchImpl = o.fetchImpl ?? fetch;
    this.base = (o.base ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.model = o.model.trim().replace(/^google\//, '').replace(/^models\//, '');
  }

  async chat(request: LlmRequest, options: { signal?: AbortSignal; chunk?: (text: string) => void } = {}): Promise<LlmResponse> {
    const res = await this.fetchImpl(`${this.base}/models/${encodeURIComponent(this.model)}:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': this.o.key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: request.system }] },
        contents: toContents(request.messages),
        ...(request.tools.length ? { tools: [{ functionDeclarations: request.tools.map((a) => ({ name: a.name, description: a.description, parameters: cleanSchema(a.schema) })) }] } : {}),
        ...(request.maxTokens ? { generationConfig: { maxOutputTokens: request.maxTokens } } : {}),
      }),
      signal: options.signal,
    });

    if (!res.ok) throw await this.httpError(res);
    if (!res.body) throw userError('llm.emptyResponse', {}, 502);

    let text = '';
    let finish: string | null = null;
    let usage: LlmResponse['usage'];
    const toolCalls: ToolCall[] = [];

    for await (const data of sseData(res.body)) {
      let event: StreamEvent;

      try {
        event = JSON.parse(data) as StreamEvent;
      } catch {
        continue;
      }

      if (event.error) throw userError('llm.streamBroken', { detail: this.cleanup(event.error.message ?? 'unknown error') }, 502);
      if (event.usageMetadata) usage = { input: event.usageMetadata.promptTokenCount ?? 0, output: (event.usageMetadata.candidatesTokenCount ?? 0) + (event.usageMetadata.thoughtsTokenCount ?? 0) };

      const candidate = event.candidates?.[0];

      if (!candidate) continue;
      if (candidate.finishReason) finish = candidate.finishReason;

      for (const part of candidate.content?.parts ?? []) {
        if (part.thought === true) continue;

        if (part.functionCall?.name) {
          const args = part.functionCall.args;
          const valid = typeof args === 'object' && args !== null && !Array.isArray(args);

          toolCalls.push({
            id: part.functionCall.id || `call-${toolCalls.length}`,
            name: part.functionCall.name,
            input: valid ? (args as Record<string, unknown>) : {},
            ...(args !== undefined && !valid ? { inputError: 'The tool input must be a JSON object.' } : {}),
            ...(part.thoughtSignature ? { signature: part.thoughtSignature } : {}),
          });
        } else if (typeof part.text === 'string' && part.text) {
          text += part.text;
          options.chunk?.(part.text);
        }
      }
    }

    if (!text && toolCalls.length === 0) throw userError('llm.emptyResponse', {}, 502);

    return { text, toolCalls, end: toolCalls.length ? 'tool' : finish === 'STOP' ? 'stop' : finish === 'MAX_TOKENS' ? 'length' : 'other', ...(usage ? { usage } : {}) };
  }

  private async httpError(res: Response): Promise<AppError> {
    const raw = await res.text().catch(() => '');
    let server = '';
    let reason = '';

    try {
      const parsed: unknown = JSON.parse(raw);
      const body = (Array.isArray(parsed) ? parsed[0] : parsed) as { error?: { message?: string; status?: string; details?: Array<{ reason?: string }> } } | undefined;

      server = body?.error?.message ?? '';
      reason = body?.error?.details?.find((d) => d.reason)?.reason ?? body?.error?.status ?? '';
    } catch {
      // not JSON: no detail is added
    }

    const key =
      res.status === 401 || res.status === 403 || reason === 'API_KEY_INVALID' ? 'llm.geminiInvalidKey'
      : res.status === 429 ? 'llm.geminiRateLimited'
      : res.status >= 500 ? 'llm.geminiTemporary'
      : 'llm.geminiRejected';

    return userError(key, { status: res.status, detail: server ? `: ${this.cleanup(server)}` : '' }, 502);
  }

  /** The key never leaks into the message even if the server echoed it; long messages are shortened. */
  private cleanup(message: string): string {
    const short = message.split('\n')[0].slice(0, 300);

    return this.o.key ? short.split(this.o.key).join('***') : short;
  }
}

interface StreamEvent {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string; thought?: boolean; thoughtSignature?: string; functionCall?: { id?: string; name?: string; args?: unknown } }> };
    finishReason?: string;
  }>;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  error?: { message?: string };
}

/** Yields the `data:` values of an SSE body in order; chunks may split mid-line. */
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

type Part = Record<string, unknown>;

/** Messages → Gemini contents. Consecutive tool results become one `user` content with several functionResponse parts. */
export function toContents(messages: Message[]): Array<{ role: 'user' | 'model'; parts: Part[] }> {
  const names = new Map<string, string>();
  const contents: Array<{ role: 'user' | 'model'; parts: Part[] }> = [];

  for (const m of messages) {
    if (m.role === 'user') {
      contents.push({ role: 'user', parts: [{ text: m.text }] });
    } else if (m.role === 'assistant') {
      const parts: Part[] = [];

      if (m.text) parts.push({ text: m.text });

      for (const c of m.toolCalls) {
        names.set(c.id, c.name);
        parts.push({ functionCall: { name: c.name, args: c.input }, ...(c.signature ? { thoughtSignature: c.signature } : {}) });
      }

      contents.push({ role: 'model', parts: parts.length ? parts : [{ text: '' }] });
    } else {
      const part = { functionResponse: { name: names.get(m.callId) ?? 'unknown', response: m.error ? { error: m.text } : { result: m.text } } };
      const last = contents.at(-1);

      if (last && last.role === 'user' && last.parts.every((p) => 'functionResponse' in p)) last.parts.push(part);
      else contents.push({ role: 'user', parts: [part] });
    }
  }

  return contents;
}

/** Gemini accepts an OpenAPI subset of JSON Schema: drop `$schema`, `additionalProperties` and similar keywords. */
export function cleanSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cleanSchema);

  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([k]) => k !== '$schema' && k !== 'additionalProperties' && k !== '$id').map(([k, v]) => [k, cleanSchema(v)]));
  }

  return value;
}
