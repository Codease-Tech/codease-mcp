import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { tool, type ToolRegistrar } from './tool-registry.ts';
import { rootDir } from './config.ts';
import { AppError } from './errors.ts';
import { resolveInside } from './paths.ts';

export { resolveInside };

const SIZE_LIMIT = 20 * 1024 * 1024;
const READ_LINE_LIMIT = 400;
const SEARCH_LIMIT = 100;
const workDir = (): string => {
  const root = join(rootDir(), 'work');

  mkdirSync(root, { recursive: true });

  return root;
};

function readText(full: string): string {
  let size: number;

  try {
    const state = statSync(full);

    if (!state.isFile()) throw new AppError('Give a file path (not a folder).', 400);

    size = state.size;
  } catch (e) {
    if (e instanceof AppError) throw e;

    throw new AppError('File not found.', 404);
  }

  if (size > SIZE_LIMIT) throw new AppError('The file is larger than the 20 MB limit.', 400);

  return readFileSync(full, 'utf8');
}

function ensureWritableFile(full: string): void {
  const name = basename(full).normalize('NFC').toLowerCase();

  if (existsSync(`${full}.spec.json`) || name.includes('.spec.json')) throw new AppError('This process is written by design_process: an edit by hand would be lost at the next rebuild. Call design_process with `changes`; what the spec has no field for goes into a custom part or `patches`.', 400);
  if (name.includes('.provenance.json') || name.includes(':')) throw new AppError('Provenance files are managed by the tools and cannot be written by hand.', 400);
}

const lines = (text: string): string[] => {
  const all = text.split('\n').map((s) => s.replace(/\r$/, ''));

  if (all.length > 0 && all[all.length - 1] === '') all.pop();

  return all;
};

/**
 * Adds four tools to read and edit files in the work folder: `<root>/work` (per chat session in the web assistant,
 * `~/.codease-mcp/work` over stdio). Paths are confined to that folder in both modes.
 */
export function registerFileTools(target: ToolRegistrar): void {
  target.registerTool(
    'read_file',
    {
      description: `Reads a text file in the work folder with line numbers (at most ${READ_LINE_LIMIT} lines per call; continue with start for more).`,
      inputSchema: {
        path: z.string().describe('File path relative to the work folder'),
        start: z.number().int().min(1).optional().describe('First line (from 1, default 1)'),
        end: z.number().int().min(1).optional().describe('Last line (inclusive)'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    tool<{ path: string; start?: number; end?: number }>(({ path, start = 1, end }) => {
      const allLines = lines(readText(resolveInside(workDir(), path)));
      const last = Math.min(end ?? allLines.length, allLines.length, start + READ_LINE_LIMIT - 1);
      const selectedLines = allLines.slice(start - 1, last).map((s, i) => `${String(start + i).padStart(4)}│ ${s}`);
      const remaining = (end === undefined ? allLines.length : Math.min(end, allLines.length)) > last;

      return selectedLines.join('\n') + (remaining ? `\n… (continue with start=${last + 1})` : '');
    }),
  );

  target.registerTool(
    'search_file',
    {
      description: `Searches a file in the work folder for text or a regular expression; returns matching lines as "line: text" (at most ${SEARCH_LIMIT}).`,
      inputSchema: {
        path: z.string().describe('File path relative to the work folder'),
        pattern: z.string().describe('Text to search for'),
        regex: z.boolean().optional().describe('If true, the pattern is a regular expression'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    tool<{ path: string; pattern: string; regex?: boolean }>(({ path, pattern, regex }) => {
      let matches: (line: string) => boolean;

      if (regex) {
        if (pattern.length > 200 || /\([^)]*[+*][^)]*\)\s*[+*{]/.test(pattern)) throw new AppError('The regular expression is too complex or dangerous (nested quantifier); use a simpler pattern.', 400);

        let re: RegExp;

        try {
          re = new RegExp(pattern);
        } catch {
          throw new AppError('Invalid regular expression.', 400);
        }

        matches = (s) => re.test(s);
      } else {
        matches = (s) => s.includes(pattern);
      }

      const found = lines(readText(resolveInside(workDir(), path)))
        .flatMap((s, i) => (matches(s) ? [`${i + 1}: ${s}`] : []))
        .slice(0, SEARCH_LIMIT);

      return found.length ? found.join('\n') : 'No matches.';
    }),
  );

  target.registerTool(
    'edit_file',
    {
      description: 'Replaces `oldText` with `newText` in a file in the work folder. `oldText` must occur exactly once in the file; otherwise the edit is rejected (add more context).',
      inputSchema: {
        path: z.string().describe('File path relative to the work folder'),
        oldText: z.string().describe('Text to replace (must occur exactly once in the file)'),
        newText: z.string().describe('Replacement text'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    },
    tool<{ path: string; oldText: string; newText: string }>(({ path, oldText, newText }) => {
      const full = resolveInside(workDir(), path);

      ensureWritableFile(full);

      if (!oldText) throw new AppError('`oldText` cannot be empty.', 400);

      const text = readText(full);
      const crlf = text.includes('\r\n');
      const search = crlf && !oldText.includes('\r') ? oldText.replace(/\n/g, '\r\n') : oldText;
      const replacement = crlf && !newText.includes('\r') ? newText.replace(/\n/g, '\r\n') : newText;
      const count = text.split(search).length - 1;

      if (count === 0) throw new AppError('oldText was not found in the file.', 400);
      if (count > 1) throw new AppError(`oldText occurs ${count} times in the file; add more context.`, 400);

      const position = text.indexOf(search);
      const result = text.slice(0, position) + replacement + text.slice(position + search.length);

      if (Buffer.byteLength(result) > SIZE_LIMIT) throw new AppError('The result exceeds the 20 MB limit.', 400);

      writeFileSync(full, result);

      return `Replaced (line ${text.slice(0, position).split('\n').length})`;
    }),
  );

  target.registerTool(
    'write_file',
    {
      description: 'Creates a new file in the work folder or overwrites an existing one with the full content (parent folders are created if needed).',
      inputSchema: {
        path: z.string().describe('File path relative to the work folder'),
        content: z.string().describe('Full content of the file'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    tool<{ path: string; content: string }>(({ path, content }) => {
      const full = resolveInside(workDir(), path);

      ensureWritableFile(full);

      if (Buffer.byteLength(content) > SIZE_LIMIT) throw new AppError('The content exceeds the 20 MB limit.', 400);

      mkdirSync(dirname(full), { recursive: true });
      resolveInside(workDir(), path); // re-check after creating folders, against symlink escapes
      writeFileSync(full, content);

      return `Written: ${path}`;
    }),
  );
}
