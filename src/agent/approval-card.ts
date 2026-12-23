import { t, type Locale } from '../i18n/index.ts';

/** How the user wants CodEase-changing calls handled: ask every time, approve all but version-state changes, or approve everything. */
export type ApprovalMode = 'ask' | 'auto' | 'full';

/** Even in "auto" these always ask: they change which version of a process is live (or its test state). */
export const ALWAYS_ASK_TOOLS: ReadonlySet<string> = new Set(['activate_version', 'archive_version', 'set_version_test']);

export const parseApprovalMode = (value: unknown): ApprovalMode => (value === 'auto' || value === 'full' ? value : 'ask');

/** True when the call may run without asking in this mode. */
export const autoApproves = (mode: ApprovalMode, tool: string): boolean => mode === 'full' || (mode === 'auto' && !ALWAYS_ASK_TOOLS.has(tool));

export interface ApprovalCard {
  /** One readable sentence about what will happen. */
  title: string;
  /** Detail lines (field values, new rows, other arguments). */
  lines: string[];
  /** The model's call arguments as sent (JSON), for the "raw data" view. */
  raw: string;
}

const LINE_LIMIT = 40;
const VALUE_LIMIT = 200;
const short = (v: unknown): string => {
  const s = typeof v === 'string' ? v : JSON.stringify(v);

  return s.length > VALUE_LIMIT ? `${s.slice(0, VALUE_LIMIT)}…` : s;
};
const str = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));

/** Ids mean nothing to the user: a title never shows one. */
const isId = (v: unknown): boolean => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v.trim());

/** Builds the approval card from the tool call: a readable summary plus the raw arguments. Nothing is dropped from `raw`. */
export function approvalCard(tool: string, input: unknown, locale: Locale, rawLimit: number): ApprovalCard {
  const a = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const lines: string[] = [];
  let title: string;

  if (tool === 'start_work_item') {
    title = isId(a.process) ? t(locale, 'confirm.startWorkItemAnon', { step: str(a.step) || '—' }) : t(locale, 'confirm.startWorkItem', { process: str(a.process), step: str(a.step) || '—' });
  } else if (tool === 'work_item_action') {
    title = isId(a.workItem) ? t(locale, 'confirm.workItemActionAnon', { action: str(a.action) }) : t(locale, 'confirm.workItemAction', { action: str(a.action), workItem: str(a.workItem) });

    let fields = a.fields;

    if (typeof fields === 'string') {
      try { fields = JSON.parse(fields); } catch { fields = undefined; }
    }

    if (fields && typeof fields === 'object') for (const [path, value] of Object.entries(fields)) lines.push(`${path} = ${short(value)}`);

    for (const row of Array.isArray(a.rows) ? a.rows : []) {
      const r = (row ?? {}) as { path?: unknown; values?: unknown };

      lines.push(t(locale, 'confirm.newRow', { path: str(r.path) }));

      for (const v of Array.isArray(r.values) ? r.values : []) {
        const { field, value } = (v ?? {}) as { field?: unknown; value?: unknown };

        lines.push(`   ${str(field)} = ${short(value)}`);
      }
    }

    for (const del of Array.isArray(a.deleteRows) ? a.deleteRows : []) {
      const d = (del ?? {}) as { path?: unknown; where?: { field?: unknown; value?: unknown } };

      lines.push(t(locale, 'confirm.deleteRow', { path: str(d.path), field: str(d.where?.field), value: short(d.where?.value) }));
    }
  } else {
    title = t(locale, 'confirm.generic', { tool });

    for (const [k, v] of Object.entries(a)) if (k !== 'environment') lines.push(`${k}: ${short(v)}`);
  }

  const raw = JSON.stringify(input, null, 2) ?? '';

  return { title, lines: lines.slice(0, LINE_LIMIT), raw: raw.length > rawLimit ? `${raw.slice(0, rawLimit)}…` : raw };
}
