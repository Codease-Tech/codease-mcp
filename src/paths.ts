import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { AppError } from './errors.ts';

const OUTSIDE = 'The path is outside the work folder; only files inside the work folder can be accessed.';

/**
 * Resolves a relative (or absolute) path inside the work root; rejects with `AppError` every path that leaves the root (`..`, absolute
 * paths, symlinks pointing outside, including the nearest existing ancestor of a file that does not exist yet). Returns the lexical path (root + path).
 */
export function resolveInside(root: string, path: string): string {
  if (!path || path.includes('\0')) throw new AppError('The path cannot be empty.', 400);

  const full = resolve(root, path);
  const realRoot = realpathSync(root);
  const real = realPathOf(full);

  if (real !== realRoot && !real.startsWith(realRoot + sep)) throw new AppError(OUTSIDE, 400);

  return full;
}

function realPathOf(full: string): string {
  let current = full;
  const remaining: string[] = [];

  for (;;) {
    try {
      lstatSync(current);
      break;
    } catch {
      const parent = dirname(current);

      if (parent === current) break;

      remaining.unshift(basename(current));
      current = parent;
    }
  }

  try {
    return join(realpathSync(current), ...remaining);
  } catch {
    throw new AppError(OUTSIDE, 400); // broken symlink whose target cannot be resolved
  }
}
