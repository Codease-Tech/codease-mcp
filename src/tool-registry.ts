import { z } from 'zod';
import { AppError } from './errors.ts';

/**
 * Tools that exist only in the web chat because they are bound to a chat session. Every other tool is registered by
 * `buildServer` and is therefore available identically over stdio and in the chat (checked by test/entry-points.test.ts).
 */
export const CHAT_ONLY_TOOLS: readonly string[] = [];

type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError?: boolean };

/** Wraps a tool body: turns the text into a response and an error into a message without a stack trace. */
export function tool<A>(body: (input: A) => Promise<string> | string): (input: A) => Promise<ToolResult> {
  return async (input) => {
    try {
      return { content: [{ type: 'text', text: await body(input) }] };
    } catch (e) {
      const message = e instanceof AppError ? e.message : `Unexpected error: ${String((e as Error)?.message ?? e).split('\n')[0]}`;

      return { isError: true, content: [{ type: 'text', text: message }] };
    }
  };
}

/** The side that registers tools: the MCP server (stdio) or `ToolCollector` (web chat). `buildServer` registers with the same code for both. */
export interface ToolRegistrar {
  registerTool(name: string, definition: ToolDefinition, body: (input: never) => Promise<ToolResponse> | ToolResponse): unknown;
}

export interface ToolDefinition {
  description: string;
  inputSchema?: z.ZodRawShape;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean };
}

export type ToolResponse = { content: Array<{ type: string; text?: string }>; isError?: boolean };

export interface ModelTool {
  name: string;
  description: string;
  /** JSON schema given to the model (`type: "object"`, `properties`, `required` when any). */
  schema: Record<string, unknown>;
  readOnly: boolean;
  destructive: boolean;
}

interface Entry {
  definition: ToolDefinition;
  input: z.ZodObject;
  body: (input: never) => Promise<ToolResponse> | ToolResponse;
}

/**
 * Calls tools without an MCP server: turns tool definitions into JSON schemas, validates input and runs the body.
 * The tools themselves (`tools.ts`) are unchanged; environment, token and directory come from the `Context`.
 */
export class ToolCollector implements ToolRegistrar {
  private readonly entries = new Map<string, Entry>();

  registerTool(name: string, definition: ToolDefinition, body: (input: never) => Promise<ToolResponse> | ToolResponse): this {
    this.entries.set(name, { definition, input: z.object(definition.inputSchema ?? {}), body });

    return this;
  }

  definitions(): ModelTool[] {
    return [...this.entries].map(([name, { definition, input }]) => ({
      name,
      description: definition.description,
      schema: toJsonSchema(input),
      readOnly: definition.annotations?.readOnlyHint === true,
      destructive: definition.annotations?.destructiveHint === true,
    }));
  }

  async call(name: string, raw: unknown): Promise<{ text: string; error: boolean }> {
    const entry = this.entries.get(name);

    if (!entry) return { text: `Unknown tool: ${name}`, error: true };

    const result = entry.input.safeParse(raw ?? {});

    if (!result.success) {
      const details = result.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ');

      return { text: `Invalid input: ${details}`, error: true };
    }

    const response = await entry.body(result.data as never);

    return { text: response.content.map((c) => c.text ?? '').join('\n'), error: response.isError === true };
  }
}

function toJsonSchema(input: z.ZodObject): Record<string, unknown> {
  const { $schema: _skip, additionalProperties: _extra, ...schema } = z.toJSONSchema(input, { io: 'input' }) as Record<string, unknown>;

  if (Array.isArray(schema.required) && schema.required.length === 0) delete schema.required;

  return schema;
}
