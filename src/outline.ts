import { DOMParser, type Element as XElement, type Node as XNode } from '@xmldom/xmldom';
import { AppError } from './errors.ts';

/**
 * Outline of a process XML: to find things in a large file without reading it end to end.
 * Element names and positions were verified against real exports (codease-platform/surecler)
 * (Pools/Pool/{Roles,Tasks,Forms}, Task/{PreWork,PostWork,Evaluation,Configurations,Actions}, Screens, Schemas,
 * WebServices/WebService/Contracts/Contract/Operations/Operation). Scripts always live in a <Content> element.
 */
export interface Script {
  /** Where the script is, e.g. `PreWork` or `Action "Approve" / AutoSelectRuleScript`. */
  type: string;
  line: number;
  lineCount: number;
}

export interface Action {
  id: string;
  caption: string;
  order: number | null;
  targets: string[];
  line: number;
}

export interface Step {
  id: string;
  name: string;
  caption: string;
  kind: string;
  initiator: boolean;
  role: string | null;
  line: number;
  actions: Action[];
  scripts: Script[];
}

export interface Pool {
  id: string;
  name: string;
  rootElement: string;
  line: number;
  roles: { id: string; name: string; line: number }[];
  steps: Step[];
  forms: { id: string; name: string; line: number }[];
  /** Pool-level scripts: Opening/Closing/Execution/TerminationWork, role and form scripts. */
  scripts: Script[];
}

export interface Outline {
  versionAttribute: string | null;
  lineCount: number;
  pools: Pool[];
  screens: { id: string; name: string; line: number; scriptLine: number | null }[];
  schemas: { name: string; tableCount: number; line: number }[];
  libraries: { name: string; line: number; lineCount: number }[];
  /** Steps with an enabled scheduled task (saving creates a scheduled job on the server). */
  scheduled: string[];
  /** Steps that listen to events. */
  events: string[];
  warnings: string[];
}

const LIMIT = 20_000;
const POOL_WORKS = ['OpeningWork', 'ExecutionWork', 'ClosingWork', 'TerminationWork'] as const;
/** Containers whose name is not written in a script path. */
const CONTAINERS = new Set(['Content', 'Actions', 'Routes', 'Configurations']);

const isElement = (n: XNode | null): n is XElement => n !== null && n.nodeType === 1;

export function children(elem: XElement, name?: string): XElement[] {
  const result: XElement[] = [];

  for (let n = elem.firstChild; n; n = n.nextSibling) {
    if (isElement(n) && (!name || n.nodeName === name)) result.push(n);
  }

  return result;
}

function child(elem: XElement | null, ...path: string[]): XElement | null {
  let current = elem;

  for (const name of path) {
    if (!current) return null;
    current = children(current, name)[0] ?? null;
  }

  return current;
}

const attr = (elem: XElement, name: string): string => elem.getAttribute(name) ?? '';
const lineOf = (elem: XElement): number => (elem as unknown as { lineNumber?: number }).lineNumber ?? 0;
const countLines = (text: string): number => text.split('\n').length;

/** Lists the non-empty <Content> elements under `owner` as scripts, in document order. */
function collectScripts(owner: XElement, label: (elem: XElement) => string | null, on = ''): Script[] {
  const result: Script[] = [];

  const walk = (elem: XElement, path: string[]): void => {
    for (const c of children(elem)) {
      if (c.nodeName === 'Content') {
        const text = (c.textContent ?? '').trim();

        if (text && children(c).length === 0) result.push({ type: [on, ...path].filter(Boolean).join(' / '), line: lineOf(c), lineCount: countLines(text) });

        continue;
      }

      const name = label(c);

      walk(c, name === null ? path : [...path, name]);
    }
  };

  walk(owner, []);

  return result;
}

export function parseXml(xml: string): XElement {
  // xmldom throws ParseError on fatal errors (with locator.lineNumber); other errors go to onError.
  let error: { message: string; line: number } | null = null;
  let root: XElement | null = null;

  try {
    const doc = new DOMParser({
      onError: (level, message, context) => {
        if (level !== 'warning' && !error) error = { message: String(message), line: context?.locator?.lineNumber ?? 0 };
      },
    }).parseFromString(xml.replace(/^\uFEFF/, ''), 'text/xml');

    root = doc.documentElement as XElement | null;
  } catch (e) {
    const h = e as Error & { locator?: { lineNumber?: number } };

    error = { message: h.message, line: h.locator?.lineNumber ?? 0 };
  }

  const found = error as { message: string; line: number } | null;

  if (found || !root) {
    const message = (found?.message ?? 'no root element').split('\n')[0];

    throw new AppError(`Not valid XML${found && found.line > 0 ? ` (line ${found.line})` : ''}: ${message}`);
  }

  return root;
}

export function extractOutline(xml: string): Outline {
  const root = parseXml(xml);

  if (root.nodeName !== 'ProcessDefinition') {
    throw new AppError(`This is not a process definition: root element is <${root.nodeName}>, expected <ProcessDefinition>.`);
  }

  const warnings: string[] = [];
  const scheduled: string[] = [];
  const events: string[] = [];
  const poolElements = children(child(root, 'Pools') ?? root, 'Pool');
  const stepNames = new Map<string, string>();

  for (const h of poolElements) {
    for (const t of children(child(h, 'Tasks') ?? h, 'Task')) stepNames.set(attr(t, 'Id').toLowerCase(), attr(t, 'Name'));
  }

  const targetName = (target: string): string => stepNames.get(target.toLowerCase()) ?? target;

  const pools: Pool[] = poolElements.map((h) => {
    const poolName = attr(h, 'Name');
    const roleElements = children(child(h, 'Roles') ?? h, 'Role');
    const roleNames = new Map(roleElements.map((r) => [attr(r, 'Id').toLowerCase(), attr(r, 'Name')] as const));
    const formElements = children(child(h, 'Forms') ?? h, 'Form');

    const steps: Step[] = children(child(h, 'Tasks') ?? h, 'Task').map((t) => {
      const stepName = attr(t, 'Name');
      const roleId = attr(child(t, 'Configurations', 'User') ?? t, 'Role');

      const actions: Action[] = children(child(t, 'Actions') ?? t, 'Action').map((a) => {
        const targets: string[] = [];

        for (const r of children(child(a, 'Routes') ?? a, 'Route')) {
          const target = attr(r, 'Target');

          if (!target) continue;

          if (!stepNames.has(target.toLowerCase())) {
            warnings.push(`Pool "${poolName}", step "${stepName}", action "${attr(a, 'Name')}": route target not found (${target}).`);
          }

          targets.push(targetName(target));
        }

        const order = attr(a, 'Order');

        return {
          id: attr(a, 'Id'),
          caption: attr(a, 'Caption') || attr(a, 'Name'),
          order: order !== '' && Number.isFinite(Number(order)) ? Number(order) : null,
          targets,
          line: lineOf(a),
        };
      });

      // Besides Task/Evaluation, the server also reads the old location (Configurations/User/Evaluation).
      const evaluation = [...children(t, 'Evaluation'), ...children(child(t, 'Configurations') ?? t, 'User').flatMap((u) => children(u, 'Evaluation'))].find(scheduleEnabled);

      if (evaluation) {
        const schedule = attr(child(evaluation, 'Schedule') ?? evaluation, 'Name');

        const where = `pool "${poolName}", step "${stepName}"${schedule ? `, schedule "${schedule}"` : ''}`;

        scheduled.push(where);
        warnings.push(`Scheduled task: ${where}.`);
      }

      const event = (child(t, 'Configurations', 'Event', 'EventName')?.textContent ?? '').trim();

      if (event) {
        const where = `pool "${poolName}", step "${stepName}", event "${event}"`;

        events.push(where);
        warnings.push(`Event listener: ${where}.`);
      }

      return {
        id: attr(t, 'Id'),
        name: stepName,
        caption: attr(t, 'Caption') || stepName,
        kind: attr(t, 'Module') && attr(t, 'Module') !== 'None' ? attr(t, 'Module') : attr(t, 'Type'),
        initiator: attr(t, 'IsInitiator').toLowerCase() === 'true',
        role: roleId ? (roleNames.get(roleId.toLowerCase()) ?? roleId) : null,
        line: lineOf(t),
        actions,
        scripts: collectScripts(t, (elem) => {
          if (CONTAINERS.has(elem.nodeName)) return null;
          if (elem.nodeName === 'Action') return `Action "${attr(elem, 'Name')}"`;
          if (elem.nodeName === 'Route') return `Route → ${targetName(attr(elem, 'Target')) || '?'}`;

          return elem.nodeName;
        }),
      };
    });

    const scripts: Script[] = [
      ...POOL_WORKS.flatMap((name) => {
        const elem = child(h, name);

        return elem ? collectScripts(elem, (c) => c.nodeName, name) : [];
      }),
      ...roleElements.flatMap((r) => collectScripts(r, (c) => c.nodeName, `Role "${attr(r, 'Name')}"`)),
      ...formElements.flatMap((f) => {
        const script = child(f, 'Script');

        return script ? collectScripts(script, (c) => c.nodeName, `Form "${attr(f, 'Name')}" / Script`) : [];
      }),
    ];

    return {
      id: attr(h, 'Id'),
      name: poolName,
      rootElement: attr(h, 'RootElement'),
      line: lineOf(h),
      roles: roleElements.map((r) => ({ id: attr(r, 'Id'), name: attr(r, 'Name'), line: lineOf(r) })),
      steps,
      forms: formElements.map((f) => ({ id: attr(f, 'Id'), name: attr(f, 'Name'), line: lineOf(f) })),
      scripts,
    };
  });

  const libraries: Outline['libraries'] = [];

  for (const service of children(child(root, 'WebServices') ?? root, 'WebService')) {
    for (const contract of children(child(service, 'Contracts') ?? service, 'Contract')) {
      for (const operation of children(child(contract, 'Operations') ?? contract, 'Operation')) {
        const code = child(operation, 'Code', 'Content');
        const text = (code?.textContent ?? '').trim();

        libraries.push({
          name: `${attr(contract, 'Name')}.${attr(operation, 'Name')}`,
          line: lineOf(code && text ? code : operation),
          lineCount: text ? countLines(text) : 0,
        });
      }
    }
  }

  return {
    versionAttribute: root.getAttribute('Version'),
    lineCount: xml.split('\n').length,
    pools,
    screens: children(child(root, 'Screens') ?? root, 'Screen').map((e) => {
      const script = child(e, 'Script', 'Content');

      return { id: attr(e, 'Id'), name: attr(e, 'Name'), line: lineOf(e), scriptLine: script && (script.textContent ?? '').trim() ? lineOf(script) : null };
    }),
    schemas: children(child(root, 'Schemas') ?? root, 'Schema').map((s) => ({
      name: attr(s, 'Name'),
      tableCount: children(child(s, 'Tables') ?? s, 'Table').length,
      line: lineOf(s),
    })),
    libraries,
    scheduled,
    events,
    warnings,
  };
}

/**
 * Whether the server treats this <Evaluation> as enabled (same rule as TaskEvaluator.DeserializeCore; "enabled" when in doubt):
 * the value of Enabled2 when present; otherwise enabled unless Enabled="False", and only when the script is not empty.
 */
function scheduleEnabled(ev: XElement): boolean {
  const newText = attr(ev, 'Enabled2').trim().toLowerCase();

  if (newText !== '') return newText !== 'false';

  return attr(ev, 'Enabled') !== 'False' && (ev.textContent ?? '').trim() !== '';
}

/** Counts of element names in the document; to find element types the server dropped. */
export function tagCounts(xml: string): Map<string, number> {
  const counts = new Map<string, number>();

  const walk = (elem: XElement): void => {
    counts.set(elem.nodeName, (counts.get(elem.nodeName) ?? 0) + 1);
    for (const c of children(elem)) walk(c);
  };

  walk(parseXml(xml));

  return counts;
}

/**
 * All non-empty script/content texts in the document (<Content> without child elements), line endings converted to \n and trimmed.
 * Used to compare the pushed XML with what the server stored: the server rewrites the XML, but script text must stay the same.
 */
export function scriptTexts(xml: string): string[] {
  const result: string[] = [];

  const walk = (elem: XElement): void => {
    for (const c of children(elem)) {
      if (c.nodeName === 'Content' && children(c).length === 0) {
        const text = (c.textContent ?? '').replace(/\r\n?/g, '\n').trim();

        if (text) result.push(text);
      } else {
        walk(c);
      }
    }
  };

  walk(parseXml(xml));

  return result;
}

const scriptLine = (b: Script, indent: string): string => `${indent}script ${b.type} @${b.line} (${b.lineCount} lines)`;

function poolText(h: Pool): string[] {
  const lines = [`Pool "${h.name}" (root: ${h.rootElement || '—'}) @${h.line}`];

  if (h.roles.length) lines.push(`  Roles: ${h.roles.map((r) => `${r.name} @${r.line}`).join(', ')}`);
  if (h.forms.length) lines.push(`  Forms: ${h.forms.map((f) => `${f.name} @${f.line}`).join(', ')}`);

  for (const b of h.scripts) lines.push(scriptLine(b, '  '));

  for (const a of h.steps) {
    const traits = [a.kind, a.initiator ? 'initiator' : '', a.role ? `role: ${a.role}` : ''].filter(Boolean).join(', ');
    const caption = a.caption && a.caption !== a.name ? ` "${a.caption}"` : '';

    lines.push(`  Step ${a.name}${caption} [${traits}] @${a.line}`);

    for (const x of a.actions) {
      lines.push(`    action "${x.caption}"${x.order === null ? '' : ` (order ${x.order})`} → ${x.targets.join(', ') || '(no route)'} @${x.line}`);
    }

    for (const b of a.scripts) lines.push(scriptLine(b, '    '));
  }

  return lines;
}

function truncateLines(lines: string[], note: string): string {
  const result: string[] = [];
  let length = note.length + 1;

  for (const s of lines) {
    if (length + s.length + 1 > LIMIT) return [...result, note].join('\n');

    result.push(s);
    length += s.length + 1;
  }

  return result.join('\n');
}

/** Readable text of the outline. Contains no script bodies; at most 20,000 characters. `@N` is the line number in the file. */
export function outlineText(i: Outline, options: { pool?: string } = {}): string {
  const caption = [`ProcessDefinition Version=${i.versionAttribute ?? '?'} · ${i.lineCount} lines · @N = line number`];

  if (i.warnings.length) caption.push('Warnings:', ...i.warnings.map((u) => `  ! ${u}`));

  const others: string[] = [];

  if (i.screens.length) others.push(`Screens: ${i.screens.map((e) => `${e.name} @${e.line}`).join(', ')}`);
  if (i.schemas.length) others.push(`Schemas: ${i.schemas.map((s) => `${s.name} (${s.tableCount} tables) @${s.line}`).join(', ')}`);

  if (i.libraries.length) {
    others.push('Libraries:', ...i.libraries.map((k) => `  ${k.name} @${k.line} (${k.lineCount} lines)`));
  }

  if (options.pool) {
    const wanted = options.pool.trim().toLowerCase();
    const pool = i.pools.find((h) => h.name.toLowerCase() === wanted) ?? i.pools.find((h) => h.name.toLowerCase().includes(wanted));

    if (!pool) return `No pool named "${options.pool}" was found. Pools: ${i.pools.map((h) => h.name).join(', ') || '(none)'}`;

    return truncateLines([...caption, ...poolText(pool)], '… (output truncated; see the relevant line in the file for details)');
  }

  const full = [...caption, ...i.pools.flatMap(poolText), ...others].join('\n');

  if (full.length <= LIMIT) return full;

  const hashOf = i.pools.map(
    (h) =>
      `Pool "${h.name}" @${h.line}: ${h.steps.length} steps, ${h.steps.reduce((n, a) => n + a.actions.length, 0)} actions, ` +
      `${h.scripts.length + h.steps.reduce((n, a) => n + a.scripts.length, 0)} scripts`,
  );

  return truncateLines(
    [...caption, 'The process is large; only a summary is shown. Call again with a pool name for details.', ...hashOf, ...others],
    '… (output truncated)',
  );
}
