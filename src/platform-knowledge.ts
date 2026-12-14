import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = fileURLToPath(new URL('../', import.meta.url));

/** Default platform knowledge file (SKILL.md of the codease-platform skill), relative to the project root. */
export const DEFAULT_KNOWLEDGE_PATH = '../codease-platform/SKILL.md';

/** An absolute knowledge path; a relative one is resolved against the project root. */
export function resolveKnowledgePath(path: string): string {
  return isAbsolute(path) ? path : resolve(PROJECT_ROOT, path);
}

/** The knowledge file's text, or null when it does not exist. */
export function readKnowledge(path: string): string | null {
  const full = resolveKnowledgePath(path);

  return existsSync(full) ? readFileSync(full, 'utf8') : null;
}

export interface KnowledgeSection {
  level: number;
  title: string;
  /** The heading line and its body up to the next heading of the same or a higher level. */
  text: string;
}

/** Markdown sections (`#`…`###`) of a knowledge text; headings inside fenced code blocks are ignored. */
export function knowledgeSections(text: string): KnowledgeSection[] {
  const lines = text.split('\n');
  const headings: Array<{ line: number; level: number; title: string }> = [];
  let fenced = false;

  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;

    const m = fenced ? null : /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(line);

    if (m) headings.push({ line: i, level: m[1].length, title: m[2] });
  });

  return headings.map((h, k) => {
    const next = headings.slice(k + 1).find((o) => o.level <= h.level);

    return { level: h.level, title: h.title, text: lines.slice(h.line, next ? next.line : lines.length).join('\n').trimEnd() };
  });
}
