import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Locale } from '../i18n/index.ts';
import { resolveKnowledgePath } from '../platform-knowledge.ts';
export const PROMPT_PATH = fileURLToPath(new URL('./prompts/system.md', import.meta.url));

/** The language the model must answer in, per locale (the prompt itself is English). */
export const ANSWER_LANGUAGE: Readonly<Record<Locale, string>> = { en: 'English', tr: 'Turkish (Türkçe)', de: 'German (Deutsch)', fi: 'Finnish (suomi)' };

/** The per-locale block appended to the English prompt: the user's CodEase culture decides the answer language. */
export function languageBlock(locale: Locale, culture?: string | null): string {
  const language = ANSWER_LANGUAGE[locale];
  const source = culture ? ` (CodEase culture "${culture}")` : '';

  return `## Language\n\nThe user's language is ${language}${source}. Always answer in ${language}, even if tool results, process data or this prompt are in another language. Keep tool names, ids and XML exactly as they are.`;
}

/**
 * System prompt: `src/agent/prompts/system.md` (role and rules) + the language block for `locale` + the platform knowledge file (SKILL.md).
 * A relative knowledge path is resolved against the project root. If that file is missing only the prompt is used and `warn` is told (default: stderr).
 */
export function loadSystemPrompt(
  platformKnowledgePath: string,
  locale: Locale = 'en',
  culture: string | null = null,
  warn: (message: string) => void = (m) => process.stderr.write(`${m}\n`),
): string {
  const input = `${readFileSync(PROMPT_PATH, 'utf8').trimEnd()}\n\n${languageBlock(locale, culture)}`;
  const path = resolveKnowledgePath(platformKnowledgePath);

  if (!existsSync(path)) {
    warn(`Warning: platform knowledge file not found (${path}); the assistant will run with the base prompt only.`);

    return input;
  }

  return `${input}\n\n---\n\n${readFileSync(path, 'utf8')}`;
}
