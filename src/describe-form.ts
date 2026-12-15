import { DOMParser, type Element as XElement, type Node as XNode } from '@xmldom/xmldom';
import { AppError } from './errors.ts';

/** Lossless, ordered JSON image of an XML element: tag, attributes, own text (verbatim, CDATA included) and child elements in document order. */
export interface JNode {
  t: string;
  a?: Record<string, string>;
  x?: string;
  c?: JNode[];
}

const local = (name: string): string => name.slice(name.indexOf(':') + 1);

export function toJson(e: XElement): JNode {
  const out: JNode = { t: e.nodeName };

  if (e.attributes.length > 0) {
    out.a = {};

    for (let i = 0; i < e.attributes.length; i++) out.a[e.attributes[i].name] = e.attributes[i].value;
  }

  const children: JNode[] = [];
  let text = '';

  for (let n: XNode | null = e.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 1) children.push(toJson(n as XElement));
    else if (n.nodeType === 3 || n.nodeType === 4) text += n.nodeValue ?? '';
  }

  if (children.length > 0) out.c = children;
  if (children.length === 0 ? text !== '' : text.trim() !== '') out.x = text;

  return out;
}

const kids = (e: XElement, name: string): XElement[] => {
  const out: XElement[] = [];

  for (let n = e.firstChild; n; n = n.nextSibling) if (n.nodeType === 1 && local((n as XElement).nodeName) === name) out.push(n as XElement);

  return out;
};
const descendants = (e: XElement, name: string, out: XElement[] = []): XElement[] => {
  for (let n = e.firstChild; n; n = n.nextSibling) {
    if (n.nodeType !== 1) continue;

    if (local((n as XElement).nodeName) === name) out.push(n as XElement);

    descendants(n as XElement, name, out);
  }

  return out;
};
const attr = (e: XElement, name: string): string => e.getAttribute(name) ?? '';
const fold = (v: string): string => v.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ı/g, 'i').toLowerCase().trim();

/** Localization entries of the definition: translated text (folded) → the original texts (folded) it stands for, for task and form names. */
function translations(root: XElement): Map<string, string[]> {
  const out = new Map<string, string[]>();

  for (const entry of descendants(root, 'Entry')) {
    if (!['TaskName', 'FormCaption', 'PoolName'].includes(attr(entry, 'Translation'))) continue;

    const source = textOf(kids(entry, 'Source')[0] ?? entry).trim();
    const target = textOf(kids(entry, 'Target')[0] ?? entry).trim();

    if (!source || !target) continue;

    const k = fold(target);

    out.set(k, [...(out.get(k) ?? []), fold(source)]);
  }

  return out;
}

/** The text of an element's own text/CDATA (scripts live there). */
const textOf = (e: XElement): string => {
  let s = '';

  for (let n = e.firstChild; n; n = n.nextSibling) if (n.nodeType === 3 || n.nodeType === 4) s += n.nodeValue ?? '';

  return s;
};
/** A work element's script: its own text, else the text of its Content / Script children (the usual `<PreWork><Content>…</Content></PreWork>` shape). */
const scriptOf = (e: XElement): string => {
  const own = textOf(e);

  if (own.trim() !== '') return own;

  return [...descendants(e, 'Content'), ...descendants(e, 'Script')].map(textOf).filter((t) => t.trim() !== '').join('\n');
};

/** The balanced `{ … }` literal starting at `from` (string- and escape-aware); null when unbalanced. */
function balanced(src: string, from: number): string | null {
  const start = src.indexOf('{', from);

  if (start < 0) return null;

  let depth = 0;
  let quote = '';

  for (let i = start; i < src.length; i++) {
    const ch = src[i];

    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return src.slice(start, i + 1);
  }

  return null;
}

export interface DbCall {
  where: string;
  method: string;
  schema?: string;
  table?: string;
  /** For ImportFromXml: the parsed argument (or the raw text when it is not plain JSON). */
  import?: unknown;
}

/** Every `$Database.<Method>(…)` call in the scripts of a pool, with its target table; `ImportFromXml` arguments are kept whole. */
export function databaseCalls(script: string, where: string): DbCall[] {
  const calls: DbCall[] = [];

  for (const m of script.matchAll(/\$Database\.(\w+)\s*\(/g)) {
    const after = m.index! + m[0].length;
    const literal = balanced(script, after);
    const head = literal && script.slice(after, script.indexOf('{', after)).trim() === '' ? literal : null;
    const call: DbCall = { where, method: m[1] };
    const schema = head ? /"TargetSchema"\s*:\s*"([^"]+)"/.exec(head) : null;
    const table = head ? /"TargetTable"\s*:\s*"([^"]+)"/.exec(head) : null;

    if (schema) call.schema = schema[1];
    if (table) call.table = table[1];

    // Positional form: $Database.GetData('HR', 'LeaveSettings', …)
    const positional = /^\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]/.exec(script.slice(after));

    if (!head && positional) {
      call.schema = positional[1];
      call.table = positional[2];
    }

    if (head && m[1] === 'ImportFromXml') {
      try { call.import = JSON.parse(head); } catch { call.import = head.length > 6000 ? `${head.slice(0, 6000)}…` : head; }
    }

    calls.push(call);
  }

  return calls;
}

interface TypeIndex {
  elements: Map<string, XElement>;
  types: Map<string, XElement>;
}

function indexSchemas(root: XElement): TypeIndex {
  const idx: TypeIndex = { elements: new Map(), types: new Map() };

  for (const schema of descendants(root, 'schema')) {
    for (const e of kids(schema, 'element')) if (attr(e, 'name') && !idx.elements.has(attr(e, 'name'))) idx.elements.set(attr(e, 'name'), e);
    for (const e of kids(schema, 'complexType')) if (attr(e, 'name') && !idx.types.has(attr(e, 'name'))) idx.types.set(attr(e, 'name'), e);
  }

  return idx;
}

export interface ModelNode {
  name: string;
  type?: string;
  repeats?: boolean;
  optional?: boolean;
  attributes?: string[];
  children?: ModelNode[];
  /** Set when expansion stopped (depth or a type that refers to itself). */
  note?: string;
}

/** The data model below an element as a tree: names, simple types, repeating elements (maxOccurs > 1) and attributes. Deterministic. */
function modelOf(el: XElement, idx: TypeIndex, depth: number, seen: string[]): ModelNode {
  const node: ModelNode = { name: attr(el, 'name') };
  const max = attr(el, 'maxOccurs');

  if (max === 'unbounded' || Number(max) > 1) node.repeats = true;
  if (attr(el, 'minOccurs') === '0') node.optional = true;

  const typeName = local(attr(el, 'type'));
  let complex: XElement | undefined = kids(el, 'complexType')[0];

  if (!complex && typeName) {
    complex = idx.types.get(typeName);

    if (!complex) {
      node.type = typeName;

      return node;
    }

    if (seen.includes(typeName)) return { ...node, type: typeName, note: 'recursive type' };

    node.type = typeName;
  }

  if (!complex) {
    if (typeName) node.type = typeName;

    return node;
  }

  if (depth <= 0) return { ...node, note: 'depth limit' };

  const attributes = descendants(complex, 'attribute').map((a) => attr(a, 'name')).filter(Boolean);

  if (attributes.length > 0) node.attributes = attributes;

  const next = typeName ? [...seen, typeName] : seen;
  const children: ModelNode[] = [];

  const collect = (parent: XElement): void => {
    for (let n = parent.firstChild; n; n = n.nextSibling) {
      if (n.nodeType !== 1) continue;

      const e = n as XElement;
      const tag = local(e.nodeName);

      if (tag === 'element') children.push(modelOf(e, idx, depth - 1, next));
      else if (tag === 'sequence' || tag === 'all' || tag === 'choice') collect(e);
    }
  };

  collect(complex);

  if (children.length > 0) node.children = children;

  return node;
}

const nodeAt = (model: ModelNode | null, path: string): ModelNode | null => {
  let node = model;

  for (const part of path.split('/').filter(Boolean)) node = node?.children?.find((c) => c.name === part) ?? null;

  return node;
};

/** Leaf field paths of a row element in schema order (what a complete row must contain, empty containers included). */
function leafPaths(node: ModelNode, prefix = ''): string[] {
  const out: string[] = [];

  for (const c of node.children ?? []) {
    const p = prefix ? `${prefix}/${c.name}` : c.name;

    if (!c.children) out.push(p);
    else if (c.children.some((x) => x.repeats)) out.push(p);
    else out.push(...leafPaths(c, p));
  }

  return out;
}

/** A ready `rows` argument for work_item_action: the parent row, with a child row of each sub-query placed inside it. */
export interface RowRecipe {
  /** `rows[].path`. */
  path: string;
  /** Where the `<parent …>` values come from: `query_data` on this table (schema.table). */
  parentTable: string;
  /** `rows[].values` for ADDING a row, as "field = value": every field in schema order; `<Column>` is to be filled from that column of the table, an empty value is an element that must exist but stays empty. */
  add: string[];
  /** The same for DELETING a child row: the parent's key fields (`<parent Column>`: copy from the parent table) + the child's `@State = Deleted`. Use `path` as rows[].path. */
  deleteChild: Array<{ path: string; values: string[] }>;
  /** DELETING the parent row itself: its key, `@State = Deleted`, and each sub-query container present but empty (the import fails without it). */
  deleteParent: string[];
}

export interface ImportPlan {
  recipe?: RowRecipe;
  where: string;
  table: string;
  /** The XPath the script imports rows from (relative to the data root) and the field paths a row there has, in schema order. */
  rowPath: string;
  rowFields?: string[];
  columns: Array<{ name: string; xpath?: string }>;
  subQueries: Array<{ xpath: string; rowElement?: string; rowFields?: string[]; columns: string[] }>;
}

const columnList = (cols: unknown): Array<{ name: string; xpath?: string }> =>
  (Array.isArray(cols) ? cols : []).map((c) => {
    const col = (c ?? {}) as { Name?: unknown; Properties?: { XPath?: unknown } };

    return { name: String(col.Name ?? ''), ...(col.Properties?.XPath ? { xpath: String(col.Properties.XPath) } : {}) };
  });

/**
 * What an ImportFromXml call reads, tied to the data model: the row element (repeating) to write, the fields it must contain and
 * the child rows of each sub-query. This is the recipe for adding a row to a table whose rows the platform loads client-side.
 */
export function importPlans(calls: DbCall[], model: ModelNode | null): ImportPlan[] {
  const plans: ImportPlan[] = [];

  for (const call of calls) {
    const arg = call.import as { XPath?: unknown; Columns?: unknown; SubQueries?: unknown } | undefined;

    if (call.method !== 'ImportFromXml' || !arg || typeof arg !== 'object') continue;

    const rowPath = String(arg.XPath ?? '');
    const rowNode = nodeAt(model, rowPath);
    const subs = (Array.isArray(arg.SubQueries) ? arg.SubQueries : []).map((q) => {
      const sq = (q ?? {}) as { XPath?: unknown; Columns?: unknown };
      const xpath = String(sq.XPath ?? '');
      const container = rowNode ? nodeAt(rowNode, xpath) : null;
      const rowEl = container?.children?.find((c) => c.repeats) ?? (container?.repeats ? container : undefined);

      return {
        xpath,
        ...(rowEl ? { rowElement: rowEl.name, rowFields: leafPaths(rowEl) } : {}),
        columns: columnList(sq.Columns).map((c) => c.name),
      };
    });

    const columns = columnList(arg.Columns);
    const byXPath = new Map(columns.filter((c) => c.xpath).map((c) => [c.xpath!, c.name]));
    const parentFields = (rowNode ? leafPaths(rowNode) : []).filter((f) => !subs.some((s) => s.xpath === f));
    const source = (field: string): string => {
      const column = byXPath.get(field) ?? columns.find((c) => !c.xpath && c.name === field)?.name;

      return column ? `<${column}>` : '';
    };
    const parentValues = parentFields.map((field) => ({ field, value: source(field) ? `<parent ${source(field).slice(1, -1)}>` : '' }));
    const line = (v: { field: string; value: string }): string => `${v.field} = ${v.value}`;
    const recipe: RowRecipe | undefined = rowNode
      ? {
          path: rowPath,
          parentTable: `${call.schema ?? ''}.${call.table ?? ''}`,
          add: [
            ...parentValues,
            ...subs.flatMap((s) => (s.rowFields ?? []).map((f) => ({ field: `${s.xpath}/${s.rowElement}/${f}`, value: s.columns.includes(f.split('/')[0]) ? `<${f.split('/')[0]}>` : '' }))),
          ].map(line),
          deleteParent: [`${parentFields.includes('Id') ? 'Id' : (parentFields[0] ?? 'Id')} = <parent ${parentFields.includes('Id') ? 'Id' : (parentFields[0] ?? 'Id')}>`, '@State = Deleted', ...subs.map((s) => `${s.xpath} = `)],
          deleteChild: subs
            .filter((s) => s.rowElement)
            .map((s) => ({
              path: rowPath,
              values: [
                ...parentValues.filter((v) => v.value !== ''),
                { field: `${s.xpath}/${s.rowElement}/Id`, value: '<Id of the row to delete>' },
                { field: `${s.xpath}/${s.rowElement}/@State`, value: 'Deleted' },
                ...(s.rowFields ?? []).filter((f) => /^Childs?$/.test(f)).map((f) => ({ field: `${s.xpath}/${s.rowElement}/${f}`, value: '' })),
              ].map(line),
            })),
        }
      : undefined;

    plans.push({
      ...(recipe ? { recipe } : {}),
      where: call.where,
      table: `${call.schema ?? ''}.${call.table ?? ''}`,
      rowPath,
      ...(rowNode ? { rowFields: leafPaths(rowNode) } : {}),
      columns: columnList(arg.Columns),
      subQueries: subs,
    });
  }

  return plans;
}

export interface FormDescription {
  /** Everything about the pool, lossless (tasks with their scripts, forms, roles, variables, works) plus the schema pieces. */
  full: unknown;
  /** The deterministic digest returned to the model. */
  digest: Record<string, unknown>;
}

const SCRIPT_TAGS = new Set(['PreWork', 'PostWork', 'OpeningWork', 'ClosingWork', 'TerminationWork', 'ExecutionWork', 'Script']);

/**
 * Describes one pool of a process definition ("form" = the pool's data root, forms and its tasks' work scripts).
 * `which` = pool name, Id or root element; with several pools and no match the available ones are listed in the error.
 * The `full` image drops nothing; the `digest` is a deterministic summary of it (steps and actions, script sizes, database calls,
 * the form's XPath bindings, the data model).
 */
export function describeForm(xml: string, which?: string): FormDescription {
  const doc = new DOMParser({ errorHandler: () => undefined }).parseFromString(xml, 'text/xml');
  const root = doc.documentElement;

  if (!root || local(root.nodeName) !== 'ProcessDefinition') throw new AppError('The file is not a process definition (no ProcessDefinition root).', 400);

  const pools = descendants(root, 'Pool');

  if (pools.length === 0) throw new AppError('The process has no pools.', 404);

  const names = pools.map((p) => `${attr(p, 'Name')} (${attr(p, 'RootElement')})`);
  const key = which ? fold(which) : '';
  const translated = translations(root);
  let pool: XElement | undefined;

  if (key) {
    const taskNames = (p: XElement): string[] => descendants(p, 'Task').flatMap((t) => [attr(t, 'Name'), attr(t, 'Caption')]);
    const wanted = [key, ...(translated.get(key) ?? [])]; // a step name as users see it ("Ayarlar") also finds its original name ("Settings")

    for (const k of wanted) {
      pool =
        pools.find((p) => [attr(p, 'Name'), attr(p, 'Id'), attr(p, 'RootElement')].some((v) => fold(v) === k)) ??
        pools.find((p) => taskNames(p).some((v) => fold(v) === k)) ??
        pools.find((p) => fold(attr(p, 'Name')).includes(k));

      if (pool) break;
    }

    if (!pool) throw new AppError(`No pool matches "${which}". Pools (name, root element; a step name or its translation also works): ${names.join(', ')}.`, 404);
  } else if (pools.length === 1) pool = pools[0];
  else throw new AppError(`The process has several pools; give pool. Pools: ${names.join(', ')}.`, 400);

  const rootName = attr(pool, 'RootElement');
  const idx = indexSchemas(root);
  const rootElement = idx.elements.get(rootName);
  const dataModel = rootElement ? modelOf(rootElement, idx, 8, []) : null;

  // Schema pieces: the data root element and every named type it uses (lossless JSON).
  const usedTypes = new Set<string>();
  const walk = (m: ModelNode | null): void => {
    if (!m) return;
    if (m.type && idx.types.has(m.type)) usedTypes.add(m.type);
    for (const c of m.children ?? []) walk(c);
  };

  walk(dataModel);

  const schema = {
    element: rootElement ? toJson(rootElement) : null,
    types: [...usedTypes].sort().map((n) => toJson(idx.types.get(n)!)),
  };

  const calls: DbCall[] = [];
  const scripts: Array<{ where: string; chars: number }> = [];
  const tasks = kids(kids(pool, 'Tasks')[0] ?? pool, 'Task').map((task) => {
    const taskName = attr(task, 'Name');
    const works: Record<string, number> = {};

    for (const w of task.childNodes ? Array.from({ length: task.childNodes.length }, (_, i) => task.childNodes[i]) : []) {
      if (w.nodeType !== 1 || !SCRIPT_TAGS.has((w as XElement).nodeName)) continue;

      const text = scriptOf(w as XElement);
      const where = `task "${taskName}" / ${(w as XElement).nodeName}`;

      works[(w as XElement).nodeName] = text.length;
      scripts.push({ where, chars: text.length });
      calls.push(...databaseCalls(text, where));
    }

    const actions = descendants(kids(task, 'Actions')[0] ?? task, 'Action').map((a) => ({ id: attr(a, 'Id'), name: attr(a, 'Name'), caption: attr(a, 'Caption') || undefined }));

    return { id: attr(task, 'Id'), name: taskName, caption: attr(task, 'Caption'), isInitiator: attr(task, 'IsInitiator') === 'True', type: attr(task, 'Type'), actions, scriptChars: works };
  });

  for (const tag of ['OpeningWork', 'ClosingWork', 'TerminationWork', 'ExecutionWork']) {
    for (const w of kids(pool, tag)) {
      const text = scriptOf(w);

      if (text) calls.push(...databaseCalls(text, `pool / ${tag}`));
    }
  }

  const forms = kids(kids(pool, 'Forms')[0] ?? pool, 'Form').map((f) => {
    const xpaths = new Set<string>();
    const kinds: Record<string, number> = {};

    for (const e of descendants(f, 'Content')) {
      const k = attr(e, 'xsi:type') || attr(e, 'Type') || e.nodeName;

      kinds[k] = (kinds[k] ?? 0) + 1;
    }

    const collectX = (e: XElement): void => {
      for (let i = 0; i < e.attributes.length; i++) if (/xpath$/i.test(e.attributes[i].name) && e.attributes[i].value) xpaths.add(e.attributes[i].value);

      for (let n = e.firstChild; n; n = n.nextSibling) if (n.nodeType === 1) collectX(n as XElement);
    };

    collectX(f);

    return { id: attr(f, 'Id'), name: attr(f, 'Name'), xpaths: [...xpaths].sort(), contentKinds: kinds };
  });

  const full = { pool: toJson(pool), schema };

  const digest: Record<string, unknown> = {
    pool: { id: attr(pool, 'Id'), name: attr(pool, 'Name'), rootElement: rootName, defaultForm: attr(pool, 'DefaultForm') },
    pools: names,
    tasks,
    importPlans: importPlans(calls, dataModel),
    databaseCalls: calls,
    forms,
    dataModel,
    scripts,
  };

  return { full, digest };
}
