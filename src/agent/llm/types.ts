import type { ModelTool } from '../../tool-registry.ts';

export type Message =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text: string; toolCalls: ToolCall[]; native?: NativeContent }
  | { role: 'tool'; callId: string; text: string; error: boolean };

/** The provider's own content of an answer, replayed unchanged to the same provider (Claude's thinking blocks); others ignore it. */
export interface NativeContent {
  provider: 'anthropic';
  content: unknown[];
}

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
  /** Why the arguments sent by the model could not be parsed (broken JSON, not an object); the input is then `{}`. */
  inputError?: string;
  /** Provider data that must come back unchanged with the call (Gemini's thought signature). */
  signature?: string;
}

export interface LlmRequest {
  system: string;
  messages: Message[];
  tools: ModelTool[];
  maxTokens?: number;
}

export interface LlmResponse {
  text: string;
  toolCalls: ToolCall[];
  end: 'stop' | 'tool' | 'length' | 'other';
  usage?: { input: number; output: number };
  native?: NativeContent;
}

/** Tokens of one model call, as the provider counted them. `input` is the whole prompt, the cached parts included; `output` includes thinking. */
export interface LlmUsage {
  /** The model that really answered (an alias such as gemini-pro-latest is resolved by the provider). */
  model: string;
  input: number;
  output: number;
  cached?: number;
  write5m?: number;
  write1h?: number;
  /** USD, when the provider reports it itself (OpenRouter). */
  cost?: number;
}

export interface ChatOptions {
  signal?: AbortSignal;
  chunk?: (text: string) => void;
  /** Called once per billed call, also when it is cancelled or its answer is rejected. */
  usage?: (u: LlmUsage) => void;
}

export interface LlmClient {
  /** The history must not be edited inside a turn (prompt cache and thinking blocks depend on it); it is trimmed once, at the start of the turn. */
  readonly appendOnly?: boolean;
  chat(request: LlmRequest, options?: ChatOptions): Promise<LlmResponse>;
}
