import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { AppError } from '../errors.ts';
import { resolveKnowledgePath } from '../platform-knowledge.ts';

const SUBDIRS = ['referans', 'ortamlar', 'ornekler'];

/** The knowledge folder: the resolved path, or its directory when the path is a file (e.g. SKILL.md). */
export function knowledgeRoot(path: string): string {
  const full = resolveKnowledgePath(path);

  return existsSync(full) && statSync(full).isFile() ? dirname(full) : full;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Sorted posix-relative `.md` files: SKILL.md plus one level of referans/, ortamlar/ and ornekler/. Broken entries are skipped. */
export function listKnowledgeFiles(root: string): string[] {
  const out: string[] = [];

  if (isFile(join(root, 'SKILL.md'))) out.push('SKILL.md');

  for (const dir of SUBDIRS) {
    let names: string[];

    try {
      names = readdirSync(join(root, dir));
    } catch {
      continue;
    }

    for (const name of names) {
      if (name.endsWith('.md') && isFile(join(root, dir, name))) out.push(`${dir}/${name}`);
    }
  }

  return out.sort();
}

/** A knowledge file's text. 400 when the path leaves the root (including via symlinks), 404 when it is not a listed knowledge file. */
export function readKnowledgeFile(root: string, rel: string): string {
  const lexRoot = resolve(root);
  const target = resolve(lexRoot, rel);

  if (!target.startsWith(lexRoot + sep)) throw new AppError(`Path is outside the knowledge folder: ${rel}`, 400);

  let real: string;

  try {
    const realRoot = realpathSync(lexRoot);

    real = realpathSync(target);

    if (!real.startsWith(realRoot + sep)) throw new AppError(`Path is outside the knowledge folder: ${rel}`, 400);
  } catch (e) {
    if (e instanceof AppError) throw e;

    throw new AppError(`Knowledge file not found: ${rel}`, 404);
  }

  const key = relative(lexRoot, target).split(sep).join('/');

  if (!listKnowledgeFiles(lexRoot).includes(key)) throw new AppError(`Knowledge file not found: ${rel}`, 404);

  try {
    return readFileSync(real, 'utf8');
  } catch {
    throw new AppError(`Knowledge file not found: ${rel}`, 404);
  }
}

/** Changes when any listed file's mtime changes or the file count changes. */
export function snapshotKey(root: string): string {
  const parts: string[] = [];

  for (const f of listKnowledgeFiles(root)) {
    try {
      parts.push(String(statSync(join(root, f)).mtimeMs));
    } catch {
      // The file disappeared after listing; it is simply not part of the key.
    }
  }

  return `${parts.length}:${parts.join(',')}`;
}
