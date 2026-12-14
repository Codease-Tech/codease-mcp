import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { rootDir, type Environment } from './config.ts';
import type { VersionState, Process, Version } from './codease/platform.ts';
import { AppError } from './errors.ts';

/** Where, when and with what content a pulled file came (its provenance). Pushing checks this record. */
export interface Provenance {
  environment: string;
  address: string;
  processId: string;
  processName: string;
  versionId: string;
  versionNumber: string;
  state: VersionState;
  lastModified: string | null;
  pulledAt: string;
  sha256: string;
}

const TR_FOLD: Record<string, string> = { İ: 'i', I: 'i', ı: 'i', Ş: 's', ş: 's', Ğ: 'g', ğ: 'g', Ü: 'u', ü: 'u', Ö: 'o', ö: 'o', Ç: 'c', ç: 'c' };

/** A file-system-safe, lower-case ASCII folder name derived from a process name. */
export function safeName(name: string): string {
  const plain = name
    .replace(/[İIıŞşĞğÜüÖöÇç]/g, (h) => TR_FOLD[h])
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');

  return plain || 'process';
}

const shortId = (id: string): string => id.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || '0';

const safeNumber = (number: string): string => number.replace(/[^0-9A-Za-z.]/g, '').replace(/\.{2,}/g, '.').replace(/^\.+|\.+$/g, '') || '0';

export const hashOf = (content: string | Buffer): string => createHash('sha256').update(content).digest('hex');

const pad2 = (n: number): string => String(n).padStart(2, '0');

const stamp = (t: Date): string =>
  `${t.getFullYear()}${pad2(t.getMonth() + 1)}${pad2(t.getDate())}-${pad2(t.getHours())}${pad2(t.getMinutes())}${pad2(t.getSeconds())}`;

const provenancePath = (file: string): string => file.replace(/\.xml$/i, '') + '.provenance.json';

function findGitRepo(dir: string): string | null {
  let d = resolve(dir);

  for (;;) {
    if (existsSync(join(d, '.git'))) return d;

    const parent = dirname(d);

    if (parent === d) return null;

    d = parent;
  }
}

export function readProvenance(file: string): Provenance | null {
  const path = provenancePath(file);

  if (!existsSync(path)) return null;

  try {
    const data = JSON.parse(readFileSync(path, 'utf8')) as Provenance;

    return data && typeof data === 'object' && typeof data.sha256 === 'string' && typeof data.versionId === 'string' ? data : null;
  } catch {
    return null;
  }
}

/** Is the file identical to the hash in its provenance? (Not edited by hand since it was pulled.) */
function unchanged(file: string): boolean {
  const provenance = readProvenance(file);

  return provenance !== null && provenance.sha256 === hashOf(readFileSync(file));
}

/**
 * Writes a pulled XML into the work folder:
 *   <root>/work/<environment>/<process name>-<process Id 8>/v<version no>-<version Id 8>.xml  (+ .provenance.json with the same name)
 * Never overwrites a locally edited file; a new pull goes to a separate time-stamped file.
 * Pulled files may contain real keys, so it refuses when the target is inside a git repository.
 */
export function savePulledFile(environment: Environment, process: Process, version: Version, xml: string, now: Date = new Date()): { file: string; provenanceFile: string; note: string | null } {
  const dir = join(rootDir(), 'work', safeName(environment.name), `${safeName(process.name)}-${shortId(process.id)}`);
  const store = findGitRepo(dir);

  if (store) {
    throw new AppError(
      `The work folder is inside a git repository (${store}). Pulled processes may contain real keys; point CODEASE_MCP_HOME to a directory outside the repository.`,
    );
  }

  const base = `v${safeNumber(version.number)}-${shortId(version.id)}`;
  const original = join(dir, `${base}.xml`);
  let file = original;
  let note: string | null = null;

  if (existsSync(original) && !unchanged(original)) {
    let order = 0;

    do {
      file = join(dir, `${base}-${stamp(now)}${order ? `-${order}` : ''}.xml`);
      order++;
    } while (existsSync(file));

    note = `The locally edited file was not touched: ${original}. The current server content was written to a separate file.`;
  }

  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(file, xml, { encoding: 'utf8', mode: 0o600 });

  const provenance: Provenance = {
    environment: environment.name,
    address: environment.address,
    processId: process.id,
    processName: process.name,
    versionId: version.id,
    versionNumber: version.number,
    state: version.state,
    lastModified: version.lastModified,
    pulledAt: now.toISOString(),
    sha256: hashOf(Buffer.from(xml, 'utf8')),
  };
  const provenanceFile = provenancePath(file);

  writeFileSync(provenanceFile, JSON.stringify(provenance, null, 2), { encoding: 'utf8', mode: 0o600 });

  return { file, provenanceFile, note };
}

/** Updates the provenance (e.g. the new server date after a save). */
export function writeProvenance(file: string, provenance: Provenance): void {
  writeFileSync(provenancePath(file), JSON.stringify(provenance, null, 2), { encoding: 'utf8', mode: 0o600 });
}
