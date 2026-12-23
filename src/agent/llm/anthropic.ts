import Anthropic from '@anthropic-ai/sdk';
import { userError } from '../../errors.ts';
import type { LlmClient, LlmRequest, LlmResponse, Message, ToolCall, ChatOptions, LlmUsage } from './types.ts';

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

export interface AnthropicOptions {
  key: string;
  /** Claude model id ("claude-opus-5-6"); the OpenRouter spelling "anthropic/claude-opus-5.6" is accepted too. */
  model: string;
  effort: Effort;
  fetchImpl?: typeof fetch;
}

type Beta = Anthropic.Beta.AnthropicBeta;
type MessageParam = Anthropic.Beta.BetaMessageParam;
type ContentParam = Anthropic.Beta.BetaContentBlockParam;

/** "anthropic/claude-opus-5.6" → "claude-opus-5-6"; null when it is not a Claude model name. */
export function claudeModelId(name: string): string | null {
  const id = name.trim().replace(/^anthropic\//, '').replace(/\./g, '-');

  return /^claude-[a-z0-9-]+$/.test(id) ? id : null;
}

/** Models with always-on adaptive thinking, effort levels and thinking blocks bound to the conversation. */
const CURRENT = /^claude-(fable-5-[12]|opus-5-[56]|sonnet-5-[56]|haiku-5-5)$/;
/** Models that accept the server-side refusal fallback. */
const WITH_FALLBACK = /^claude-(fable|opus|sonnet)-/;

/**
 * Claude over Anthropic's own Messages API (official SDK, streaming).
 *
 * - Caching: the system prompt (with the tools before it) is kept for an hour, the conversation for five minutes, so a step
 *   of a long turn pays the full price only for what is new. `appendOnly` asks the loop not to edit the history inside a turn.
 * - Thinking blocks must come back unchanged: the answer's raw content is kept on the message (`native`) and replayed as is.
 *   Between turns the loop does shorten the history; `drop_block` then drops the affected thinking instead of failing.
 * - Tool input is left buffered (no `eager_input_streaming`): the SDK parses eager input tolerantly, and a silently cut
 *   process XML is worse than a quiet stream.
 */
export class AnthropicClient implements LlmClient {
  readonly appendOnly = true;
  private readonly client: Anthropic;
  private readonly model: string;

  constructor(private readonly o: AnthropicOptions) {
    this.model = claudeModelId(o.model) ?? o.model.trim();
    // Everything is given explicitly, so ANTHROPIC_* variables of the shell that started the server have no effect.
    this.client = new Anthropic({ apiKey: o.key, authToken: null, baseURL: 'https://api.anthropic.com', ...(o.fetchImpl ? { fetch: o.fetchImpl, maxRetries: 0 } : {}) });
  }

  async chat(request: LlmRequest, options: ChatOptions = {}): Promise<LlmResponse> {
    const current = CURRENT.test(this.model);
    const fallback = current && WITH_FALLBACK.test(this.model);
    const betas: Beta[] = [
      ...(current ? (['thinking-binding-controls-2026-08-01', 'thinking-display-updates-2026-08-18'] as const) : []),
      ...(fallback ? (['server-side-fallback-2026-07-01'] as const) : []),
    ];
    let answer: Anthropic.Beta.BetaMessage;
    let started: Anthropic.Beta.BetaMessage | undefined;
    let outputSoFar = 0;
    const report = (m: Anthropic.Beta.BetaMessage, output: number): void => {
      const cached = m.usage.cache_read_input_tokens ?? 0;
      const written = m.usage.cache_creation_input_tokens ?? 0;
      const write1h = m.usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;

      options.usage?.({ model: m.model, input: m.usage.input_tokens + cached + written, output, cached, write5m: written - write1h, write1h });
    };

    try {
      const stream = this.client.beta.messages.stream(
        {
          model: this.model,
          max_tokens: request.maxTokens ?? (current ? 128_000 : 64_000),
          system: [{ type: 'text', text: request.system, cache_control: { type: 'ephemeral', ttl: '1h' } }],
          cache_control: { type: 'ephemeral' },
          messages: toClaudeMessages(request.messages),
          ...(request.tools.length ? { tools: request.tools.map((a) => ({ name: a.name, description: a.description, input_schema: a.schema as Anthropic.Beta.BetaTool.InputSchema })) } : {}),
          ...(current
            ? {
                // "updates": the reasoning stays hidden, the short progress notes between tool calls come back as thinking text.
                thinking: { type: 'adaptive' as const, display: 'updates' as const, block_binding: { prefix_mismatch_behavior: 'drop_block' as const } },
                output_config: { effort: this.o.effort },
              }
            : {}),
          ...(fallback ? { fallbacks: 'default' as const } : {}),
          ...(betas.length ? { betas } : {}),
        },
        { signal: options.signal },
      );
      let shownBlock = -1;

      for await (const event of stream) {
        if (event.type === 'message_start') started = event.message;
        if (event.type === 'message_delta') outputSoFar = event.usage.output_tokens;
        if (event.type !== 'content_block_delta') continue;

        const text = event.delta.type === 'text_delta' ? event.delta.text : event.delta.type === 'thinking_delta' ? event.delta.thinking : '';

        if (!text) continue;
        if (shownBlock >= 0 && shownBlock !== event.index) options.chunk?.('\n\n');

        shownBlock = event.index;
        options.chunk?.(text);
      }

      answer = await stream.finalMessage();
    } catch (e) {
      if (started) report(started, outputSoFar);

      options.signal?.throwIfAborted();

      throw this.toUserError(e);
    }

    const u = answer.usage;

    report(answer, u.output_tokens);

    const cached = u.cache_read_input_tokens ?? 0;
    const written = u.cache_creation_input_tokens ?? 0;

    if (process.env.CODEASE_MCP_DEBUG) {
      const dropped = answer.input_transformations?.length ?? 0;

      console.error(`[llm] ${answer.model} ${this.o.effort}: input ${u.input_tokens} new + ${written} cache write + ${cached} cache read, output ${u.output_tokens}, ${answer.stop_reason}${dropped ? `, ${dropped} thinking block(s) dropped` : ''}`);
    }

    if (answer.stop_reason === 'refusal') throw userError('llm.anthropicRefused', {}, 502);

    const text = answer.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
    // Only a finished tool_use answer has complete inputs; a cut-off one often still parses, so it must not run.
    const cutOff = answer.stop_reason === 'tool_use' ? null : `The answer ended early (${answer.stop_reason}), so this tool call may be incomplete and was not run. Send it again; split a very large input into smaller parts.`;
    const toolCalls = answer.content.flatMap((b): ToolCall[] => {
      if (b.type !== 'tool_use') return [];

      const valid = typeof b.input === 'object' && b.input !== null && !Array.isArray(b.input);
      const inputError = cutOff ?? (valid ? null : 'The tool input must be a JSON object.');

      return [{ id: b.id, name: b.name, input: valid ? (b.input as Record<string, unknown>) : {}, ...(inputError ? { inputError } : {}) }];
    });

    if (!text && toolCalls.length === 0) throw userError('llm.emptyResponse', {}, 502);

    return {
      text,
      toolCalls,
      end: toolCalls.length ? 'tool' : answer.stop_reason === 'end_turn' ? 'stop' : answer.stop_reason === 'max_tokens' ? 'length' : 'other',
      usage: { input: u.input_tokens + cached + written, output: u.output_tokens },
      native: { provider: 'anthropic', content: answer.content },
    };
  }

  private toUserError(e: unknown): unknown {
    if (e instanceof Anthropic.APIConnectionError) return userError('llm.anthropicTemporary', { detail: '' }, 502);
    if (!(e instanceof Anthropic.APIError)) return e;

    const body = e.error as { error?: { type?: string; message?: string } } | undefined;
    const type = e.type ?? body?.error?.type;
    const message = body?.error?.message ?? '';
    // An empty balance is reported as a plain 400, recognizable only by its text.
    const key =
      e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError ? 'llm.anthropicInvalidKey'
      : e.status === 402 || type === 'billing_error' || /credit balance/i.test(message) ? 'llm.anthropicNoCredit'
      : e instanceof Anthropic.RateLimitError || type === 'rate_limit_error' ? 'llm.anthropicRateLimited'
      : e instanceof Anthropic.InternalServerError || type === 'overloaded_error' || type === 'api_error' ? 'llm.anthropicTemporary'
      : 'llm.anthropicRejected';

    return userError(key, { status: e.status ?? '-', detail: message ? `: ${this.cleanup(message)}` : '' }, 502);
  }

  /** The key never leaks into the message even if the server echoed it; long messages are shortened. */
  private cleanup(message: string): string {
    const short = message.split('\n')[0].slice(0, 300);

    return this.o.key ? short.split(this.o.key).join('***') : short;
  }
}

/** Messages → Claude messages. The results of one step become one `user` message, as parallel tool calls require. */
export function toClaudeMessages(messages: Message[]): MessageParam[] {
  const out: MessageParam[] = [];
  /** Calls made by another provider get new ids: theirs repeat ("call-0" in every step), which Claude rejects. */
  const ids = new Map<string, string>();
  let renamed = 0;
  let results: ContentParam[] | null = null;

  for (const m of messages) {
    if (m.role === 'tool') {
      const block: ContentParam = { type: 'tool_result', tool_use_id: ids.get(m.callId) ?? m.callId, content: m.text, ...(m.error ? { is_error: true } : {}) };

      if (results) results.push(block);
      else out.push({ role: 'user', content: (results = [block]) });

      continue;
    }

    results = null;

    if (m.role === 'user') {
      out.push({ role: 'user', content: m.text });
    } else if (m.native?.provider === 'anthropic') {
      for (const c of m.toolCalls) ids.delete(c.id);

      out.push({ role: 'assistant', content: m.native.content as ContentParam[] });
    } else {
      const content: ContentParam[] = m.text.trim() ? [{ type: 'text', text: m.text }] : [];

      for (const c of m.toolCalls) {
        const id = `earlier_${++renamed}`;

        ids.set(c.id, id);
        content.push({ type: 'tool_use', id, name: c.name, input: c.input });
      }

      if (content.length) out.push({ role: 'assistant', content });
    }
  }

  return out;
}
