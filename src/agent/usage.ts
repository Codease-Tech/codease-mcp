import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { LlmUsage } from './llm/types.ts';

/** USD per million tokens. `cached` = read from the cache; `write5m` / `write1h` = written to it (Claude only). */
interface Price {
  input: number;
  output: number;
  cached: number;
  write5m?: number;
  write1h?: number;
}

const million = 1_000_000;
const gemini31Pro = (prompt: number): Price => (prompt > 200_000 ? { input: 4, output: 18, cached: 0.4 } : { input: 2, output: 12, cached: 0.2 });
const gemini3Flash = (_prompt: number, at: Date): Price => (at < new Date('2027-01-01T00:00:00Z') ? { input: 0.75, output: 3.75, cached: 0.075 } : { input: 1.5, output: 7.5, cached: 0.15 });

/** List prices read on 2026-12-23 (Gemini: the pricing page of Google AI Studio, standard paid tier; Claude: Anthropic's price list). A model not listed has no cost, only tokens. */
const PRICES: ReadonlyArray<readonly [RegExp, (prompt: number, at: Date) => Price]> = [
  [/^gemini-3\.1-pro/, gemini31Pro],
  [/^gemini-3\.[68]-flash$/, gemini3Flash],
  [/^gemini-3\.5-flash-lite/, () => ({ input: 0.3, output: 2.5, cached: 0.03 })],
  [/^claude-opus-5-[56]/, () => ({ input: 4, output: 20, cached: 0.2, write5m: 5, write1h: 8 })],
  [/^claude-sonnet-5-[56]/, () => ({ input: 2, output: 10, cached: 0.1, write5m: 2.5, write1h: 4 })],
  [/^claude-fable-5-2/, () => ({ input: 8, output: 40, cached: 0.2, write5m: 10, write1h: 16 })],
];

/** What a call cost in USD; null when the price of the model is not known. */
export function costOf(u: LlmUsage, at: Date = new Date()): number | null {
  if (typeof u.cost === 'number') return u.cost;

  const price = PRICES.find(([name]) => name.test(u.model))?.[1](u.input, at);

  if (!price) return null;

  const cached = u.cached ?? 0;
  const write5m = u.write5m ?? 0;
  const write1h = u.write1h ?? 0;
  const fresh = Math.max(u.input - cached - write5m - write1h, 0);

  return (fresh * price.input + cached * price.cached + write5m * (price.write5m ?? price.input) + write1h * (price.write1h ?? price.input) + u.output * price.output) / million;
}

interface UsageRecord extends LlmUsage {
  at: string;
  /** One user message and everything the model did for it. */
  turn: string;
  tenant: string;
  usd: number | null;
}

export interface UsageSum {
  calls: number;
  input: number;
  cached: number;
  output: number;
  usd: number;
  /** Calls of a model without a known price: `usd` does not contain them. */
  unpriced: number;
  models: string[];
}

export interface UsageReport {
  days: Array<UsageSum & { day: string }>;
  turns: Array<UsageSum & { at: string; tenant: string }>;
}

const add = (sum: UsageSum | undefined, r: UsageRecord): UsageSum => ({
  calls: (sum?.calls ?? 0) + 1,
  input: (sum?.input ?? 0) + r.input,
  cached: (sum?.cached ?? 0) + (r.cached ?? 0),
  output: (sum?.output ?? 0) + r.output,
  usd: (sum?.usd ?? 0) + (r.usd ?? 0),
  unpriced: (sum?.unpriced ?? 0) + (r.usd === null ? 1 : 0),
  models: [...new Set([...(sum?.models ?? []), r.model])],
});

const localDay = (iso: string): string => {
  const d = new Date(iso);

  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const usageLine = (s: UsageSum): string =>
  `${s.calls} model call(s), input ${s.input} (${s.cached} cached), output ${s.output}, ${s.unpriced ? `$${s.usd.toFixed(4)} + ${s.unpriced} call(s) without a known price` : `$${s.usd.toFixed(4)}`} · ${s.models.join(', ')}`;

/** Appends every model call to a JSON-lines file (tokens and cost only, no text) and sums it up for the admin page. */
export class UsageLog {
  constructor(private readonly file: string) {}

  add(turn: string, tenant: string, u: LlmUsage, at: Date = new Date()): void {
    const record: UsageRecord = { at: at.toISOString(), turn, tenant, ...u, usd: costOf(u, at) };

    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    appendFileSync(this.file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  }

  /** The sum of one turn; null when it made no counted call. */
  turn(id: string): UsageSum | null {
    return this.records().filter((r) => r.turn === id).reduce<UsageSum | null>((sum, r) => add(sum ?? undefined, r), null);
  }

  /** Newest first. */
  report(days = 14, turns = 20): UsageReport {
    const byDay = new Map<string, UsageSum>();
    const byTurn = new Map<string, UsageSum & { at: string; tenant: string }>();

    for (const r of this.records()) {
      const day = localDay(r.at);

      byDay.set(day, add(byDay.get(day), r));
      byTurn.set(r.turn, { ...add(byTurn.get(r.turn), r), at: byTurn.get(r.turn)?.at ?? r.at, tenant: r.tenant });
    }

    return {
      days: [...byDay].map(([day, sum]) => ({ day, ...sum })).sort((a, b) => b.day.localeCompare(a.day)).slice(0, days),
      turns: [...byTurn.values()].sort((a, b) => b.at.localeCompare(a.at)).slice(0, turns),
    };
  }

  private records(): UsageRecord[] {
    let text: string;

    try {
      text = readFileSync(this.file, 'utf8');
    } catch {
      return [];
    }

    return text.split('\n').flatMap((line) => {
      try {
        return line ? [JSON.parse(line) as UsageRecord] : [];
      } catch {
        return []; // a line cut off by a crash
      }
    });
  }
}
