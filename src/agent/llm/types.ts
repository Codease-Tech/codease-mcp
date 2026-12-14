import type { ModelTool } from '../../tool-registry.ts';

export type Message =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text: string; toolCalls: ToolCall[] }
  | { role: 'tool'; callId: string; text: string; error: boolean };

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
}

export interface LlmClient {
  chat(request: LlmRequest, options?: { signal?: AbortSignal; chunk?: (text: string) => void }): Promise<LlmResponse>;
}
