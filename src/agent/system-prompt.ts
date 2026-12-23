import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Anonymizer } from '../knowledge/anonymize.ts';
import { knowledgeRoot } from '../knowledge/store.ts';
import { resolveKnowledgePath } from '../platform-knowledge.ts';
import type { Locale } from '../i18n/index.ts';
/** Rule files that every session needs before any change: put into the prompt itself, because a model that is only told to read them skips them. */
const ALWAYS_LOADED = ['referans/00-izin-verilenler.md', 'referans/01-surec-tanimi-xml.md', 'referans/04-form-ve-ekran.md', 'referans/05-lokalizasyon.md', 'referans/07-tuzaklar.md'];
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
 * The knowledge text passes through the customer-name anonymizer (aliases in `aliasFile`). A relative knowledge path is resolved against the project root. If that file is missing only the prompt is used and `warn` is told (default: stderr).
 */
export function loadSystemPrompt(
  platformKnowledgePath: string,
  locale: Locale = 'en',
  culture: string | null = null,
  warn: (message: string) => void = (m) => process.stderr.write(`${m}\n`),
  aliasFile: string | null = null,
): string {
  const input = `${readFileSync(PROMPT_PATH, 'utf8').trimEnd()}\n\n${languageBlock(locale, culture)}`;
  const root = knowledgeRoot(platformKnowledgePath);
  const given = resolveKnowledgePath(platformKnowledgePath);
  const path = existsSync(given) && statSync(given).isFile() ? given : join(root, 'SKILL.md');

  if (!existsSync(path)) {
    warn(`Warning: platform knowledge file not found (${path}); the assistant will run with the base prompt only.`);

    return input;
  }

  const anonymizer = new Anonymizer(root, aliasFile, warn);
  const skill = anonymizer.text(readFileSync(path, 'utf8'));
  const rules = ALWAYS_LOADED.flatMap((rel) => {
    const file = join(root, rel);

    return existsSync(file) && statSync(file).isFile() ? [`### ${rel}\n\n${anonymizer.text(readFileSync(file, 'utf8')).trim()}`] : [];
  });
  const rulesBlock = rules.length > 0 ? `\n\n---\n\n## Reference rules (already loaded in full: you do not need to read these files again)\n\n${rules.join('\n\n')}` : '';

  return `${input}\n\n---\n\n${skill}${rulesBlock}`;
}
