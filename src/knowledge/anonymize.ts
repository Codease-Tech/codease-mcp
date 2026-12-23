import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { listKnowledgeFiles, readKnowledgeFile, snapshotKey } from './store.ts';

export interface Customer {
  key: string;
  terms: string[];
}

const EXCLUDED = new Set(['README.md', 'SABLON.md']);
const OPT_OUT = '<!-- anonim: hayir -->';
const LONG_TERM = 5;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

function addTerm(terms: string[], raw: string): void {
  const term = raw.trim();

  if (term && !terms.some((x) => fold(x) === fold(term))) terms.push(term);
}

function termsOf(content: string): string[] {
  const terms: string[] = [];
  const heading = /^#[ \t]+(.+?)[ \t]*$/m.exec(content)?.[1] ?? '';

  for (const part of heading.split(/[()/]/)) {
    const p = part.trim();

    if (!p) continue;

    addTerm(terms, p);

    const words = p.split(/\s+/);

    if (words.length > 1 && words[0]!.length >= 2) addTerm(terms, words[0]!);
  }

  const extra = /^\*\*Anonimleştirme adları:\*\*[ \t]*(.*)$/m.exec(content)?.[1] ?? '';

  for (const name of extra.split(',')) addTerm(terms, name);

  return terms;
}

/** One entry per customer environment file (`ortamlar/*.md` minus README, SABLON and opted-out files). */
export function discoverCustomers(root: string): Customer[] {
  const out: Customer[] = [];

  for (const rel of listKnowledgeFiles(root)) {
    if (!rel.startsWith('ortamlar/') || EXCLUDED.has(basename(rel))) continue;

    let content: string;

    try {
      content = readKnowledgeFile(root, rel);
    } catch {
      continue;
    }

    if (content.replace(/^\uFEFF/, '').trimStart().startsWith(OPT_OUT)) continue;

    out.push({ key: basename(rel, '.md'), terms: termsOf(content) });
  }

  return out;
}

/** Case folding that treats Turkish İ/ı like i. */
function fold(s: string): string {
  return s.replace(/[İIı]/g, 'i').toLowerCase();
}

function escapeTerm(term: string): string {
  let out = '';

  for (const ch of term) {
    if (/[iıİI]/.test(ch)) out += '[iıİI]';
    else out += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  return out;
}

/** 1 -> A, 26 -> Z, 27 -> AA. */
function letters(n: number): string {
  let out = '';

  for (let i = n; i > 0; i = Math.floor((i - 1) / 26)) out = String.fromCharCode(65 + ((i - 1) % 26)) + out;

  return out;
}

type Aliases = Map<string, string>;

const TTL_MS = 1000;

const aliasSlug = (label: string): string => label.toLowerCase().replace(' ', '-');

export class Anonymizer {
  private aliases: Aliases = new Map();
  private lastCheck: number | null = null;
  private pathOwners = new Map<string, string>();
  private stemOwners = new Map<string, string>();
  private snapshot: string | null = null;
  private pattern: RegExp | null = null;
  private owners = new Map<string, string>();
  private corruptWarned = false;
  private writeWarned = false;
  private blocked = false;

  constructor(
    private readonly root: string,
    private readonly aliasFile: string | null,
    private readonly warn: (m: string) => void = () => {},
    private readonly now: () => number = Date.now,
  ) {}

  text(s: string): string {
    this.refresh();

    if (!this.pattern) return s;

    return s.replace(this.pattern, (match: string, offset: number) => {
      const f = fold(match);
      const pathKey = this.pathOwners.get(f);

      if (pathKey) return `ortamlar/${aliasSlug(this.aliases.get(pathKey)!)}.md`;

      const key = this.owners.get(f);
      const stemKey = key ? undefined : this.stemOwners.get(f);

      if (stemKey) return aliasSlug(this.aliases.get(stemKey)!);

      const label = key ? this.aliases.get(key) : undefined;

      if (!label) return match;

      const before = s[offset - 1] ?? '';
      const beforeThat = s[offset - 2] ?? '';
      const after = s[offset + match.length] ?? '';
      const afterThat = s[offset + match.length + 1] ?? '';
      const identifier =
        before === '_' ||
        before === '@' ||
        LETTER_OR_DIGIT.test(before) ||
        (before === '.' && LETTER_OR_DIGIT.test(beforeThat)) ||
        after === '_' ||
        after === '@' ||
        LETTER_OR_DIGIT.test(after) ||
        (after === '.' && /\p{L}/u.test(afterThat));

      return identifier ? label.replace(' ', '') : label;
    });
  }

  path(rel: string): string {
    this.refresh();

    const m = /^ortamlar\/([^/]+)\.md$/.exec(rel);
    const label = m ? this.aliases.get(m[1]!) : undefined;

    return label ? `ortamlar/${aliasSlug(label)}.md` : rel;
  }

  resolvePath(rel: string): string {
    this.refresh();

    const m = /^ortamlar\/(firma-[a-z]+)\.md$/.exec(rel);

    if (!m) return rel;

    for (const [key, label] of this.aliases) {
      if (aliasSlug(label) === m[1]) return `ortamlar/${key}.md`;
    }

    return rel;
  }

  private refresh(): void {
    const t = this.now();

    if (this.lastCheck !== null && t - this.lastCheck < TTL_MS) return;

    this.lastCheck = t;

    const snap = snapshotKey(this.root);

    if (snap === this.snapshot) return;

    this.snapshot = snap;

    const customers = discoverCustomers(this.root);

    if (customers.some((c) => !this.aliases.has(c.key))) this.assign(customers);

    this.build(customers);
  }

  private assign(customers: Customer[]): void {
    // Re-read just before assigning so another process's assignments are respected.
    this.aliases = new Map([...this.load(), ...this.aliases]);

    const used = new Set(this.aliases.values());
    let next = 1;
    let changed = false;

    for (const c of customers) {
      if (this.aliases.has(c.key)) continue;

      while (used.has(`Firma ${letters(next)}`)) next++;

      const label = `Firma ${letters(next)}`;

      this.aliases.set(c.key, label);
      used.add(label);
      changed = true;
    }

    if (changed) this.save();
  }

  private load(): Aliases {
    if (!this.aliasFile) return new Map();

    let raw: string;

    try {
      raw = readFileSync(this.aliasFile, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
        this.blocked = false;

        return new Map();
      }

      return this.unreadable(`cannot read ${this.aliasFile}: ${(e as Error).message}`);
    }

    try {
      const data: unknown = JSON.parse(raw);

      if (data && typeof data === 'object' && !Array.isArray(data) && Object.values(data).every((v) => typeof v === 'string')) {
        this.blocked = false;
        this.corruptWarned = false;

        return new Map(Object.entries(data as Record<string, string>));
      }
    } catch {
      // Falls through to the corrupt-file handling below.
    }

    return this.unreadable(`alias file ${this.aliasFile} is corrupt; it is left untouched and aliases are kept in memory`);
  }

  private unreadable(message: string): Aliases {
    this.blocked = true;

    if (!this.corruptWarned) {
      this.corruptWarned = true;
      this.warn(message);
    }

    return new Map();
  }

  private save(): void {
    if (!this.aliasFile || this.blocked) return;

    const tmp = `${this.aliasFile}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;

    try {
      mkdirSync(dirname(this.aliasFile), { recursive: true });
      writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.aliases), null, 2) + '\n', { mode: 0o600 });
      renameSync(tmp, this.aliasFile);
      this.writeWarned = false;
    } catch (e) {
      rmSync(tmp, { force: true });

      if (!this.writeWarned) {
        this.writeWarned = true;
        this.warn(`cannot write ${this.aliasFile}: ${(e as Error).message}; aliases are kept in memory`);
      }
    }
  }

  private build(customers: Customer[]): void {
    this.owners = new Map();

    const entries: string[] = [];

    for (const c of customers) {
      for (const term of c.terms) {
        const k = fold(term);

        if (!this.owners.has(k)) {
          this.owners.set(k, c.key);
          entries.push(term);
        }
      }
    }

    this.pathOwners = new Map();
    this.stemOwners = new Map();

    for (const c of customers) {
      const path = `ortamlar/${c.key}.md`;

      this.pathOwners.set(fold(path), c.key);
      entries.push(path);

      if (!this.owners.has(fold(c.key)) && !this.stemOwners.has(fold(c.key))) {
        this.stemOwners.set(fold(c.key), c.key);
        entries.push(c.key);
      }
    }

    if (entries.length === 0) {
      this.pattern = null;

      return;
    }

    const alternatives = entries
      .sort((a, b) => b.length - a.length)
      .map((term) => {
        const body = escapeTerm(term);

        return [...term].length >= LONG_TERM ? body : `(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`;
      });

    this.pattern = new RegExp(alternatives.join('|'), 'giu');
  }
}
