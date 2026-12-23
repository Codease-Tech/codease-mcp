import { basename } from 'node:path';
import { AppError } from '../errors.ts';
import { plain } from '../text.ts';
import { listKnowledgeFiles, readKnowledgeFile, snapshotKey } from './store.ts';

type Chunk = { file: string; heading: string; text: string; headingKey: string; nameKey: string; bodyKey: string };
export type ExampleHit = { file: string; heading: string; snippet: string; score: number; /** The chunk's full (line-ending-normalised) text; `snippet` is its first 400 characters. */ text: string };

const SNIPPET = 400;
const cache = new Map<string, { key: string; chunks: Chunk[] }>();

function chunksOf(file: string, text: string): Chunk[] {
  const nameKey = plain(basename(file, '.md'));
  const out: Chunk[] = [];
  let heading = '';
  let lines: string[] = [];
  const flush = (): void => {
    const body = lines.join('\n');

    if (!body.trim()) return;

    // The top block's title is shown as its heading but only `##` headings count as heading matches; the `##` line is not body.
    const own = lines[0]?.startsWith('## ');

    out.push({ file, heading, text: body, headingKey: own ? plain(heading) : '', nameKey, bodyKey: plain(own ? lines.slice(1).join('\n') : body) });
  };

  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('## ')) {
      flush();
      heading = line.slice(3).trim();
      lines = [line];
    } else {
      if (!out.length && !lines.length && !heading) heading = line.replace(/^#\s+/, '').trim();
      lines.push(line);
    }
  }

  flush();

  return out;
}

function index(root: string): Chunk[] {
  const key = snapshotKey(root);
  const cached = cache.get(root);

  if (cached?.key === key) return cached.chunks;

  const chunks: Chunk[] = [];

  for (const file of listKnowledgeFiles(root)) {
    if (!file.startsWith('ornekler/') || file === 'ornekler/README.md') continue;

    try {
      chunks.push(...chunksOf(file, readKnowledgeFile(root, file)));
    } catch {
      // A file that vanished or became unreadable is simply not searched.
    }
  }

  cache.set(root, { key, chunks });

  return chunks;
}

/** Example files ranked (best chunk each) by query terms: heading 3, file name 2, body 1 per distinct term. */
export function searchExamples(root: string, query: string, limit = 5): ExampleHit[] {
  const terms = [...new Set(plain(query).split(' ').filter(Boolean))];

  if (!terms.length) throw new AppError('Give a search query with at least one letter or digit.', 400);

  const max = Math.min(10, Math.max(1, Math.trunc(Number.isFinite(limit) ? limit : 5)));
  const best = new Map<string, ExampleHit>();

  for (const c of index(root)) {
    let score = 0;

    for (const term of terms) {
      if (c.headingKey.includes(term)) score += 3;
      if (c.nameKey.includes(term)) score += 2;
      if (c.bodyKey.includes(term)) score += 1;
    }

    // One hit per file: its best-scoring chunk (the first on a tie).
    if (score > 0 && score > (best.get(c.file)?.score ?? 0)) best.set(c.file, { file: c.file, heading: c.heading, snippet: c.text.slice(0, SNIPPET), score, text: c.text });
  }

  return [...best.values()].sort((a, b) => b.score - a.score || a.file.localeCompare(b.file)).slice(0, max);
}
