import { createHash } from 'node:crypto';
import { AppError } from './errors.ts';
import { localizationXml, type Translations } from './localization.ts';

/**
 * Deterministic generator of a complete CodEase process definition (Version 4) from a compact spec: pools, steps, actions with
 * routes, roles, forms (sections, fields, tables), the data model (XmlSchemas) and the settings load/save scripts. The XML it writes
 * follows the shape the platform itself exports, so the server keeps every part of it. A model only has to produce the spec.
 */

export type FieldType = 'text' | 'longtext' | 'number' | 'date' | 'datetime' | 'checkbox' | 'select' | 'person' | 'file' | 'table' | 'label' | 'custom';

export interface FieldSpec {
  /** XML element name: letters, digits, `_`, `.`, `-`; starts with a letter; no spaces or Turkish letters. */
  name: string;
  /** Caption shown to the user, in English; other languages come from `translations`. */
  label?: string;
  type?: FieldType;
  /** Mandatory when the action has `validate: true`. */
  required?: boolean;
  /** `select`: fixed choices; plain strings or `{ value, text }`. The stored value is `value`. */
  options?: Array<string | { value: string; text?: string }>;
  /** `select`: choices read from a settings pool's saved data (the "Ayarlar" pool): the list is loaded in the step's PreWork. */
  optionsFrom?: { pool: string; path: string; text: string };
  /** `table`: the columns (any type except `table`). */
  columns?: FieldSpec[];
  /** `table`: element name of one row (default `Item`). */
  row?: string;
  /** Width in the 12-column grid (default 6; tables and long texts 12). */
  width?: number;
  /** Help text shown under the field. */
  hint?: string;
  /** `number`: decimals (default 0). */
  decimals?: number;
  /** `label`: only displays `label` text, stores nothing. */
  text?: string;
  /** XPath condition (relative to the pool root; for table columns relative to the row): the field is shown only when true, e.g. `Offer/Accepted = 'true'`. */
  showIf?: string;
  /** `text`: maximum length (default 255). */
  maxLength?: number;
  /** `text`: `email` or `phone` input validation/keyboard. */
  inputType?: 'email' | 'phone';
  /** Extra validation: the action groups listed in `validate: true` actions block when `condition` (ES5, `$Xml` = the field) returns true; `message` is shown to the user. */
  invalidIf?: { condition: string; message: string };
  /** `custom`: the control(s) as real platform XML, for what the other types cannot do. */
  xml?: string;
  /** `custom`: the data-model element(s) as xs:element XML. Default: one text element called `name`; '' = none. */
  schema?: string;
  /** Internal: unique name of this select's list under Lookups (set by the builder). */
  lookupKey?: string;
  /** `table`: caption of the add-row button (default "+ Add"). */
  addLabel?: string;
  /** Internal (`table`): fields the child pool of a `forEach` step adds to every row (set by the builder). */
  rowExtras?: FieldSpec[];
}

export interface SectionSpec {
  /** Section title; also the name used by a step's `hidden` / `readOnly`. */
  title: string;
  fields: FieldSpec[];
}

export interface ActionSpec {
  /** Code name (`$WorkItem.SelectedAction == name`); letters/digits only is safest. */
  name: string;
  /** Button text (default: name). */
  caption?: string;
  /** Name of the step this action leads to; omit to end the flow (or stay for a settings save). */
  goto?: string;
  /** Several steps at once (parallel branches). */
  gotoAll?: string[];
  /** true = fields marked `required` must be filled before this action. */
  validate?: boolean;
  /** `approve` green, `reject` red, `neutral` grey, `info` blue. */
  style?: 'approve' | 'reject' | 'neutral' | 'info';
  requireComment?: boolean;
  /** Confirmation question asked before the action runs (destructive actions: cancel, terminate). */
  confirm?: string;
  /** JS (ES5) condition for the route; omit for "always". The last expression is the result, e.g. `$Xml.Evaluate('Decision') == 'Evet';`. */
  condition?: string;
  /** Branching: each route with its own condition (instead of `goto` + `condition`). Every route whose condition is true is taken; if none is, the flow ends. */
  routes?: Array<{ goto: string; condition?: string }>;
}

/** An automatic step that opens one parallel child flow per table row (e.g. one evaluation per interviewer) and goes on when all of them are finished. */
export interface ForEachSpec {
  /** Name of a `table` field of this pool. */
  table: string;
  /** The pool each row runs through. Its data root IS the row: its fields are written straight into the row of this pool's table. */
  pool: string;
  /** false = go on at once without waiting for the child flows (default: wait for all). */
  wait?: boolean;
  /** XPath condition on a row; default: the person of the child's first step is chosen. */
  condition?: string;
  /** Values copied from this pool into every row before the child flows start: child field name → XPath in this pool. */
  copy?: Record<string, string>;
}

export interface StepSpec {
  name: string;
  caption?: string;
  /** The pool's starting step (exactly one per pool; the first step when none is marked). */
  initiator?: boolean;
  /** Name of one of the pool's roles; the initiator role when omitted. */
  role?: string;
  /** Text shown in the work list for the step. */
  instructions?: string;
  /** Form sections the user cannot edit in this step. */
  readOnly?: string[];
  /** Form sections hidden in this step. */
  hidden?: string[];
  /** Makes this an automatic step that starts a child flow per table row; it has exactly one action, chosen by the platform. */
  forEach?: ForEachSpec;
  actions: ActionSpec[];
  /** Server script (ES5) run when the step is created / when it is completed. */
  preWork?: string;
  postWork?: string;
}

export interface RoleSpec {
  name: string;
  caption?: string;
  /** XPath of a `person` field (`forms:Identity`) of THIS pool whose user receives the step: `Manager` gives `$Xml.Evaluate('Manager')`. */
  personField?: string;
  /** The user is read from a `person` field of a settings pool's saved data (e.g. the HR manager chosen in "Ayarlar"); falls back to the platform administrator while nothing is saved. */
  fromSetting?: { pool: string; field: string };
  /** XPath of a repeating `person` field or a table column of person (e.g. `Interviewers/Interviewer/Owner`): all listed people receive the step (a group). */
  peopleField?: string;
  /** With `peopleField`/`personField`: when nobody is chosen yet, fall back to the people listed in a settings pool (e.g. the HR team table), else the platform administrator. */
  fallbackFromSetting?: { pool: string; path: string };
  /** Full role script (ES5, last expression = user / group Id list). Overrides the other two. */
  script?: string;
}

export interface PoolSpec {
  name: string;
  /** Root element of the pool's data (XML name). Default: the pool name without spaces / Turkish letters. */
  rootElement?: string;
  /** true = visible to administrators only. Use for settings pools. */
  administrative?: boolean;
  /** true = a settings pool: the form data is loaded from / saved to the platform's XML settings store, so values persist between openings. The action named `Save` (else the first action of the starting step) saves. */
  settings?: boolean;
  roles?: RoleSpec[];
  /** Fields are laid out in sections (use `sections`) or, for simple forms, directly in `fields`. */
  sections?: SectionSpec[];
  fields?: FieldSpec[];
  /** Client script of the form (ES5). */
  formScript?: string;
  steps: StepSpec[];
  /** Internal: this pool runs once per row of a table; the row's full field list (set by the builder). */
  rowFields?: FieldSpec[];
}

export interface ReportColumn {
  name: string;
  label: string;
  /** XPath relative to the source pool's data root, e.g. `Position` or `Candidate/Name`. */
  xpath: string;
  type?: 'text' | 'date' | 'number';
}

/** A report screen over the instances of one pool of this process (no database tables needed): filter by start date, list, summary lines. */
export interface ReportSpec {
  name: string;
  /** Root element of the screen's data (XML name). Default: derived from the report name. */
  rootElement?: string;
  /** Pool whose flows are listed. */
  source: string;
  /** Your columns; Number, Start, State and Days (duration of completed flows) are added automatically. */
  columns: ReportColumn[];
  /** Extra XQuery condition on a flow's data `$d`, e.g. `$d/Reason != ''`. */
  where?: string;
  /** Lines under the filter, templates over the result rows: `Total: {{count(Result/Row)}}`, `Average duration: {{format(sum(Result/Row/Days) div count(Result/Row[Days != '']), 'n1')}} days`. */
  summaries?: Array<{ label: string; template: string }>;
}

export interface ProcessSpec {
  pools: PoolSpec[];
  reports?: ReportSpec[];
  /** Server functions shared by scripts: `$Services.Libraries.<contract>.<name>({ param: value })`; in the code a parameter is `$param`, the last expression is the result. */
  libraries?: Array<{ contract: string; name: string; params?: string[]; code: string }>;
  /** Whole screens as real platform XML, each with the xs:element of its data. */
  screens?: Array<{ name: string; xml: string; schema?: string }>;
  /** Last step, for everything else: replaces text of the generated XML; `find` must occur exactly once. Kept in the spec, so it survives every rebuild. */
  patches?: Array<{ name: string; find: string; replace: string }>;
  /** language → English text → translation, for every visible text of the spec. */
  translations?: Translations;
}

const TR: Record<string, string> = { ç: 'c', Ç: 'C', ğ: 'g', Ğ: 'G', ı: 'i', İ: 'I', ö: 'o', Ö: 'O', ş: 's', Ş: 'S', ü: 'u', Ü: 'U' };

/** An XML element name made from a caption: "İşe Alım Ayarları" gives "IseAlimAyarlari". */
function slug(text: string, suffix = ''): string {
  const words = text.replace(/[çÇğĞıİöÖşŞüÜ]/g, (c) => TR[c]).split(/[^A-Za-z0-9]+/).filter(Boolean);
  const name = words.map((w) => w[0].toUpperCase() + w.slice(1)).join('');

  return `${/^[A-Za-z]/.test(name) ? name : `X${name}`}${suffix}`;
}

const NAME = /^[A-Za-z][A-Za-z0-9_.-]*$/;

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const cdata = (s: string): string => `<![CDATA[${s.replace(/]]>/g, ']]]]><![CDATA[>')}]]>`;
const pad = (n: number): string => '  '.repeat(n);

function guid(seed: string, key: string): string {
  const h = createHash('sha1').update(`${seed}|${key}`).digest('hex');

  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const STYLE: Record<NonNullable<ActionSpec['style']>, { icon: string; color: string; background: string }> = {
  approve: { icon: 'fa fa-check', color: '#FFFFFF', background: '#2E7D32' },
  reject: { icon: 'fa fa-times', color: '#FFFFFF', background: '#C62828' },
  neutral: { icon: '', color: '#FFFFFF', background: '#546E7A' },
  info: { icon: 'fa fa-paper-plane', color: '#FFFFFF', background: '#1E88E5' },
};

function fail(message: string): never {
  throw new AppError(`Invalid process spec: ${message}`, 400);
}

/** Every mistake of a spec at once. `xml` = the file as far as it could be built, for the checks that need it. */
export class SpecError extends AppError {
  constructor(readonly problems: string[], readonly xml: string | null) {
    super(`Invalid process spec: ${problems.join('\n- ')}`, 400);
  }
}

/** Mistakes found by the running validation (buildProcessXml is synchronous, so one list is enough). */
let found: string[] = [];

/** Notes a mistake and goes on: one call reports all of them. */
function note(message: string): void {
  found.push(message);
}

/** Runs a check that cannot go on after its first mistake; what it throws is noted. */
function attempt(check: () => void): void {
  try {
    check();
  } catch (e) {
    if (e instanceof AppError) note(e.message.replace(/^Invalid process spec: /, ''));
    else if (found.length === 0) throw e; // a consequence of a mistake already noted is not worth a message
  }
}

function checkName(what: string, name: unknown): asserts name is string {
  if (typeof name !== 'string' || !NAME.test(name) || /^xml/i.test(name)) note(`${what} "${String(name)}" is not a valid XML name (letters, digits, "_", ".", "-"; starts with a letter; no spaces or Turkish letters; not starting with "xml")`);
}

/** The pool's field list in sections (a plain `fields` list becomes one untitled-looking section named after the pool). */
function sectionsOf(pool: PoolSpec): SectionSpec[] {
  if (pool.sections && pool.sections.length > 0) return pool.sections;

  return pool.fields && pool.fields.length > 0 ? [{ title: pool.name, fields: pool.fields }] : [];
}

/** The routes of an action, whichever way they were written. */
function routesOf(a: ActionSpec): Array<{ goto: string; condition?: string }> {
  return a.routes ?? [...(a.goto ? [a.goto] : []), ...(a.gotoAll ?? [])].map((goto) => ({ goto, condition: a.condition }));
}

/** Fields of the same storage hold the same data even when they are shown with different controls. */
function storageOf(f: FieldSpec): string {
  const type = typeOf(f);

  return ['text', 'longtext', 'select', 'file'].includes(type) ? 'string' : type === 'datetime' ? 'date' : type;
}

/** Gives a table's row element a new name, also in every path of the pool (and of the reports over it) that goes through the table. */
function renameRow(pool: PoolSpec, spec: ProcessSpec, table: FieldSpec, row: string): void {
  const old = table.row ?? 'Item';

  table.row = row;

  if (old === row) return;

  const quoted = (text: string): string => text.replace(/[.\-]/g, '\\$&');
  const path = new RegExp(`(?<![\\w.-])${quoted(table.name)}/${quoted(old)}(?![\\w.-])`, 'g');
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;

    for (const [key, value] of Object.entries(node)) {
      if (typeof value === 'string') (node as Record<string, unknown>)[key] = value.replace(path, `${table.name}/${row}`);
      else walk(value);
    }
  };

  walk(pool);

  for (const report of spec.reports ?? []) if (report.source === pool.name) walk(report);
}

const firstStepOf = (pool: PoolSpec): StepSpec => (pool.steps ?? []).find((s) => s.initiator) ?? (pool.steps ?? [])[0];

/**
 * Connects `forEach` steps with their child pools. The platform runs a child flow on the row itself when the child pool's root element has
 * the row's name, so both share one data model: the row gets the child's fields and the child's schema gets the row's columns.
 */
function linkChildPools(spec: ProcessSpec): void {
  const linked = new Set<string>();

  for (const p of spec.pools) {
    delete p.rowFields;

    for (const s of sectionsOf(p)) for (const f of s.fields ?? []) delete f.rowExtras;
  }

  for (const p of spec.pools) {
    for (const st of p.steps ?? []) {
      const each = st.forEach;

      if (!each) continue;

      attempt(() => {
      const where = `pool "${p.name}" step "${st.name}" forEach`;
      const table = sectionsOf(p).flatMap((s) => s.fields ?? []).find((f) => f.name === each.table);
      const child = spec.pools.find((q) => q.name === each.pool);

      if (!table || typeOf(table) !== 'table') fail(`${where}: "${each.table}" is not a table field of this pool`);
      if (!child || child === p) fail(`${where}: "${each.pool}" is not another pool of this spec (pools: ${spec.pools.map((q) => q.name).join(', ')})`);
      if (linked.has(child.name)) fail(`${where}: pool "${child.name}" already runs for another table; give each table its own child pool`);
      if (st === firstStepOf(p)) fail(`${where}: this cannot be the pool's starting step; put a step before it where the rows are filled in`);
      if (st.actions?.length !== 1) fail(`${where}: the step needs exactly one action (e.g. { name: "Completed", goto: "Next step" }); the platform chooses it, use \`routes\` with conditions to branch`);
      if (st.role) fail(`${where}: the step is automatic, it has no role; the person of each row comes from the role of the first step of pool "${child.name}"`);
      if (child.settings) fail(`${where}: pool "${child.name}" is a settings pool`);
      if ((child.steps ?? []).some((x) => x.forEach)) fail(`${where}: pool "${child.name}" runs per row and cannot have a forEach step itself`);

      // The row and the child's root are one element, and a root name must be unique in the process: the builder picks the name.
      const wanted = child.rootElement ?? table.row ?? 'Item';

      checkName(`${where}: row element`, wanted);

      const taken = new Set([...spec.pools.filter((q) => q !== child).map((q) => q.rootElement ?? slug(q.name)), ...(spec.reports ?? []).map((x) => x.rootElement ?? slug(x.name, 'Report'))]);
      let row = wanted;

      for (let n = 1; taken.has(row); n++) row = `${table.name}Row${n > 1 ? n : ''}`;

      renameRow(p, spec, table, row);
      child.rootElement = row;

      const start = firstStepOf(child);
      const role = (child.roles ?? []).find((r) => r.name === start?.role);

      if (!role) fail(`${where}: the first step of pool "${child.name}" needs a role, for example roles: [{ name: "Assignee", personField: "<person column of the table>" }]`);
      if (role.personField && !(table.columns ?? []).some((c) => c.name === role.personField && typeOf(c) === 'person')) fail(`${where}: role "${role.name}" of pool "${child.name}" uses personField "${role.personField}", which is not a \`person\` column of table "${table.name}"`);

      const columns = table.columns ?? [];
      const extras: FieldSpec[] = [];

      for (const f of sectionsOf(child).flatMap((s) => s.fields ?? [])) {
        if (typeOf(f) === 'label') continue;
        if (f.name === 'Id') fail(`${where}: pool "${child.name}" cannot have a field "Id" (it is the row's Id)`);
        if (f.optionsFrom || (f.columns ?? []).some((c) => c.optionsFrom)) fail(`${where}: field "${f.name}" of pool "${child.name}" cannot use optionsFrom (the child flow only sees its row); use fixed \`options\``);

        const column = columns.find((c) => c.name === f.name);

        if (!column) extras.push(f);
        else if (storageOf(column) !== storageOf(f)) fail(`${where}: "${f.name}" is ${typeOf(column)} in table "${table.name}" but ${typeOf(f)} in pool "${child.name}"; both are the same data, use one type`);
      }

      for (const name of Object.keys(each.copy ?? {})) {
        if (![...columns, ...extras].some((f) => f.name === name)) fail(`${where}: copy target "${name}" is neither a column of the table nor a field of pool "${child.name}"`);
      }

      linked.add(child.name);
      table.rowExtras = extras;
      child.rowFields = [{ name: 'Id' }, ...columns, ...extras];
      });
    }
  }

  for (const r of spec.reports ?? []) if (linked.has(r.source)) note(`report "${r.name}": pool "${r.source}" runs once per table row; make the report over the pool that holds the table`);
}

/** Before the child flows start: make sure every row has the child's fields, then copy the asked values. */
function forEachPreWork(pool: PoolSpec, each: ForEachSpec): string {
  const table = sectionsOf(pool).flatMap((s) => s.fields).find((f) => f.name === each.table) as FieldSpec;
  const copies = Object.entries(each.copy ?? {});
  const q = (text: string): string => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  const lines = copies.map(([, from], n) => `var value${n} = $Xml.Evaluate(${q(from)});`);
  const inner = [
    ...(table.rowExtras ?? []).map((f) => `    if (this.Count('${f.name}') == 0) this.AppendChild('${f.name}');`),
    ...copies.map(([to], n) => `    this.SetValue('${to}', value${n});`),
  ];

  if (inner.length === 0) return '';

  return [...lines, ...(lines.length > 0 ? [''] : []), `$Xml.SelectAll('${table.name}/${table.row ?? 'Item'}', function () {`, '', ...inner, '});'].join('\n');
}

function typeOf(f: FieldSpec): FieldType {
  return f.type ?? 'text';
}

/** What each part of a spec may contain. Anything else would be ignored without a word, so it is reported. */
const KEYS: Record<string, string[]> = {
  spec: ['pools', 'reports', 'translations', 'libraries', 'screens', 'patches'],
  pool: ['name', 'rootElement', 'administrative', 'settings', 'roles', 'sections', 'fields', 'steps', 'rowFields', 'formScript'],
  role: ['name', 'caption', 'personField', 'fromSetting', 'peopleField', 'fallbackFromSetting', 'script'],
  section: ['title', 'fields'],
  field: ['name', 'label', 'type', 'required', 'options', 'optionsFrom', 'columns', 'row', 'width', 'hint', 'decimals', 'text', 'showIf', 'maxLength', 'inputType', 'invalidIf', 'lookupKey', 'addLabel', 'rowExtras', 'xml', 'schema'],
  step: ['name', 'initiator', 'role', 'instructions', 'readOnly', 'hidden', 'preWork', 'postWork', 'actions', 'forEach'],
  action: ['name', 'caption', 'goto', 'gotoAll', 'validate', 'style', 'requireComment', 'confirm', 'condition', 'routes'],
  report: ['name', 'rootElement', 'source', 'columns', 'where', 'summaries'],
};
const KEY_ADVICE: Record<string, string> = { 'field.readOnly': 'put the field into its own section and name that section in `readOnly` of the steps' };

function checkKeys(kind: string, where: string, value: object): void {
  for (const key of Object.keys(value)) {
    if (KEYS[kind].includes(key)) continue;

    const advice = KEY_ADVICE[`${kind}.${key}`];

    note(`${where}: a ${kind} has no \`${key}\`; it would be ignored${advice ? `: ${advice}` : `. Known: ${KEYS[kind].filter((k) => !['rowFields', 'lookupKey', 'rowExtras'].includes(k)).join(', ')}`}`);
  }
}

function validatePool(pool: PoolSpec, allPools: PoolSpec[]): void {
  if (!pool.name || typeof pool.name !== 'string') note('a pool has no name');
  checkName(`pool "${pool.name}" rootElement`, pool.rootElement);

  const where = `pool "${pool.name}"`;
  const roles = new Set<string>();

  checkKeys('pool', where, pool);

  for (const r of pool.roles ?? []) {
    checkKeys('role', `${where} role "${r.name}"`, r);
    if (!r.name) note(`${where}: a role has no name`);
    if (roles.has(r.name)) note(`${where}: role "${r.name}" is defined twice`);

    roles.add(r.name);
  }

  const seenSections = new Set<string>();

  for (const s of sectionsOf(pool)) {
    checkKeys('section', `${where} section "${s.title}"`, s);
    if (!s.title) note(`${where}: a section has no title`);
    if (seenSections.has(s.title)) note(`${where}: section "${s.title}" is defined twice`);

    seenSections.add(s.title);

    const names = new Set<string>();

    for (const f of s.fields ?? []) {
      checkField(`${where} section "${s.title}"`, f, false);

      if (names.has(f.name)) note(`${where}: field "${f.name}" appears twice (sections share one data root; names must be unique)`);

      names.add(f.name);
    }
  }

  const all = new Set<string>();

  for (const s of sectionsOf(pool)) for (const f of s.fields ?? []) all.add(f.name);

  if (all.size === 0) note(`${where} has no fields: give it \`sections\` (or \`fields\`) so the steps have a form`);
  if (all.has('Lookups')) note(`${where}: "Lookups" is reserved`);
  if (!pool.steps || pool.steps.length === 0) {
    note(`${where} has no steps`);

    return;
  }

  const stepNames = new Set<string>();

  for (const st of pool.steps) {
    if (!st.name) note(`${where}: a step has no name`);
    if (stepNames.has(st.name)) note(`${where}: step "${st.name}" is defined twice`);

    stepNames.add(st.name);
  }

  if (pool.steps.filter((s) => s.initiator).length > 1) note(`${where}: more than one step is marked initiator`);

  for (const st of pool.steps) {
    checkKeys('step', `${where} step "${st.name}"`, st);
    if (st.role && !roles.has(st.role)) note(`${where} step "${st.name}": role "${st.role}" is not defined in the pool's roles (${[...roles].join(', ') || 'none'})`);
    if (!st.actions || st.actions.length === 0) note(`${where} step "${st.name}" has no actions (a step needs at least one button)`);

    for (const sec of [...(st.readOnly ?? []), ...(st.hidden ?? [])]) if (!seenSections.has(sec)) note(`${where} step "${st.name}": section "${sec}" does not exist (sections: ${[...seenSections].join(', ')})`);

    const actionNames = new Set<string>();

    for (const a of st.actions ?? []) {
      checkKeys('action', `${where} step "${st.name}" action "${a.name}"`, a);
      if (!a.name) note(`${where} step "${st.name}": an action has no name`);
      if (actionNames.has(a.name)) note(`${where} step "${st.name}": action "${a.name}" appears twice`);

      actionNames.add(a.name);

      if (a.routes && (a.goto || a.gotoAll || a.condition)) note(`${where} step "${st.name}" action "${a.name}": use either \`routes\` or \`goto\` / \`gotoAll\` / \`condition\`, not both`);

      for (const { goto: target } of routesOf(a)) {
        if (!stepNames.has(target)) note(`${where} step "${st.name}" action "${a.name}": goto "${target}" is not a step of this pool (steps: ${[...stepNames].join(', ')})`);
      }
    }
  }

  for (const r of pool.roles ?? []) {
    if (r.personField && !all.has(r.personField.split('/')[0]) && !pool.rowFields?.some((f) => f.name === r.personField)) note(`${where} role "${r.name}": personField "${r.personField}" is not a field`);
  }


  void allPools;
}

function checkField(where: string, f: FieldSpec, inTable: boolean): void {
  checkName(`${where}: field name`, f.name);
  checkKeys('field', `${where} field "${f.name}"`, f);

  const type = typeOf(f);

  if (!['text', 'longtext', 'number', 'date', 'datetime', 'checkbox', 'select', 'person', 'file', 'table', 'label', 'custom'].includes(type)) note(`${where}: field "${f.name}" has unknown type "${type}" (text, longtext, number, date, datetime, checkbox, select, person, file, table, label, custom)`);
  if (type === 'custom' && !f.xml?.trim()) note(`${where}: custom field "${f.name}" needs \`xml\``);
  if (type === 'select' && !(f.options && f.options.length > 0) && !f.optionsFrom) note(`${where}: select field "${f.name}" needs \`options\` (or \`optionsFrom\`)`);
  if (type === 'table') {
    if (inTable) note(`${where}: table "${f.name}" cannot be nested in a table (use a separate field or a second pool)`);
    if (!f.columns || f.columns.length === 0) note(`${where}: table "${f.name}" needs \`columns\``);

    checkName(`${where}: table "${f.name}" row`, f.row ?? 'Item');

    const seen = new Set<string>(['Id']);

    for (const c of f.columns ?? []) {
      checkField(`${where} table "${f.name}"`, c, true);

      if (seen.has(c.name)) note(`${where}: table "${f.name}" has the column "${c.name}" twice (or uses the reserved name "Id")`);

      seen.add(c.name);
    }
  }
}

/** Schema element for one field. */
function schemaOf(f: FieldSpec, depth: number): string {
  const type = typeOf(f);
  const i = pad(depth);

  switch (type) {
    case 'label':
      return '';
    case 'custom':
      return f.schema ?? `${i}<xs:element name="${f.name}" type="xs:string" />`;
    case 'table': {
      const row = f.row ?? 'Item';
      const columns = [{ name: 'Id' } as FieldSpec, ...(f.columns ?? []), ...(f.rowExtras ?? [])];

      return [
        `${i}<xs:element name="${f.name}">`,
        `${i}  <xs:complexType>`,
        `${i}    <xs:sequence>`,
        `${i}      <xs:element minOccurs="0" maxOccurs="unbounded" name="${row}">`,
        `${i}        <xs:complexType>`,
        `${i}          <xs:sequence>`,
        ...columns.map((c) => schemaOf(c, depth + 6)).filter(Boolean),
        `${i}          </xs:sequence>`,
        `${i}        </xs:complexType>`,
        `${i}      </xs:element>`,
        `${i}    </xs:sequence>`,
        `${i}  </xs:complexType>`,
        `${i}</xs:element>`,
      ].join('\n');
    }
    case 'person':
      return `${i}<xs:element name="${f.name}" type="forms:Identity" />`;
    case 'number':
      return `${i}<xs:element name="${f.name}" type="xs:decimal" />`;
    case 'checkbox':
      return `${i}<xs:element name="${f.name}" type="xs:boolean" />`;
    case 'datetime':
    case 'date':
      return `${i}<xs:element name="${f.name}" type="xs:dateTime" />`;
    default:
      return `${i}<xs:element name="${f.name}" type="xs:string" />`;
  }
}

function lookupFields(pool: PoolSpec): FieldSpec[] {
  const found: FieldSpec[] = [];
  const used = new Set<string>();

  for (const s of sectionsOf(pool)) {
    for (const f of s.fields) {
      for (const c of [f, ...(f.columns ?? [])]) {
        if (typeOf(c) !== 'select' || !c.optionsFrom) continue;

        // A column name like "Type" is usual in several tables: every list gets its own unique name under Lookups.
        let key = c === f ? c.name : `${f.name}${c.name}`;

        for (let n = 2; used.has(key); n++) key = `${c === f ? c.name : f.name + c.name}${n}`;

        used.add(key);
        c.lookupKey = key;
        found.push(c);
      }
    }
  }

  return found;
}

function poolSchema(pool: PoolSpec): string {
  const i = pad(3);
  const fields = pool.rowFields ?? sectionsOf(pool).flatMap((s) => s.fields);
  const lookups = lookupFields(pool);
  const lookupBlock =
    lookups.length === 0
      ? []
      : [
          `${i}<xs:element name="Lookups">`,
          `${i}  <xs:complexType>`,
          `${i}    <xs:sequence>`,
          ...lookups.map((f) =>
            [
              `${i}      <xs:element name="${f.lookupKey ?? f.name}">`,
              `${i}        <xs:complexType>`,
              `${i}          <xs:sequence>`,
              `${i}            <xs:element minOccurs="0" maxOccurs="unbounded" name="Item">`,
              `${i}              <xs:complexType>`,
              `${i}                <xs:sequence>`,
              `${i}                  <xs:element name="Value" type="xs:string" />`,
              `${i}                  <xs:element name="Text" type="xs:string" />`,
              `${i}                </xs:sequence>`,
              `${i}              </xs:complexType>`,
              `${i}            </xs:element>`,
              `${i}          </xs:sequence>`,
              `${i}        </xs:complexType>`,
              `${i}      </xs:element>`,
            ].join('\n'),
          ),
          `${i}    </xs:sequence>`,
          `${i}  </xs:complexType>`,
          `${i}</xs:element>`,
        ];

  return [
    `    <xs:element name="${pool.rootElement}">`,
    '      <xs:complexType>',
    '        <xs:sequence>',
    ...fields.map((f) => schemaOf(f, 5)).filter(Boolean),
    ...lookupBlock,
    '        </xs:sequence>',
    '      </xs:complexType>',
    '    </xs:element>',
  ].join('\n');
}

interface Ids {
  seed: string;
}

/** The input control of one field (without its label row). */
function control(f: FieldSpec, depth: number, group: string, inTable: boolean, pool: PoolSpec): string {
  const i = pad(depth);
  const required = f.required ? group : '';
  const rules = f.invalidIf
    ? `${i}  <Rules>\n${i}    <ValidationRule Group="${group}">\n${i}      <Condition>\n${i}        <Content>${cdata(f.invalidIf.condition)}</Content>\n${i}      </Condition>\n${i}      <Label>\n${i}        <Content>${cdata(f.invalidIf.message)}</Content>\n${i}      </Label>\n${i}    </ValidationRule>\n${i}  </Rules>`
    : `${i}  <Rules />`;
  const base = `${i}  <Hints><![CDATA[${f.hint ?? ''}]]></Hints>\n${rules}`;

  switch (typeOf(f)) {
    case 'custom':
      return f.xml ?? '';
    case 'longtext':
      return `${i}<HtmlBox RichEditor="False" TrackChanges="False" Size="Small" RequiredForGroup="${required}" XPath="${f.name}">\n${base}\n${i}  <PlaceHolder><![CDATA[]]></PlaceHolder>\n${i}  <AllowCommitChangesXPath><![CDATA[]]></AllowCommitChangesXPath>\n${i}</HtmlBox>`;
    case 'number':
      return `${i}<NumericBox Decimals="${f.decimals ?? 0}" ShowDigits="True" Size="Large" RequiredForGroup="${required}" XPath="${f.name}">\n${base}\n${i}  <PlaceHolder><![CDATA[]]></PlaceHolder>\n${i}</NumericBox>`;
    case 'date':
    case 'datetime':
      return `${i}<DateTimeBox Format="${typeOf(f) === 'date' ? 'Date' : 'DateTime'}" IsLiteral="False" Size="Large" RequiredForGroup="${required}" XPath="${f.name}">\n${base}\n${i}  <PlaceHolder><![CDATA[]]></PlaceHolder>\n${i}</DateTimeBox>`;
    case 'checkbox':
      return `${i}<CheckBox RequiredForGroup="${required}" CheckedValue="true" UncheckedValue="false" XPath="${f.name}">\n${base}\n${i}  <Label>\n${i}    <Content>${cdata(inTable ? '' : f.label ?? f.name)}</Content>\n${i}  </Label>\n${i}</CheckBox>`;
    case 'person':
      return `${i}<IdentityPicker EnabledTypes="User" ShowInternals="False" Size="Large" RequiredForGroup="${required}" XPath="${f.name}">\n${base}\n${i}  <PlaceHolder><![CDATA[]]></PlaceHolder>\n${i}  <Mappings />\n${i}</IdentityPicker>`;
    case 'file':
      return `${i}<File NameXPath="" RequiredForGroup="${required}" XPath="${f.name}">\n${base}\n${i}</File>`;
    case 'select': {
      const items = (f.options ?? []).map((o) => (typeof o === 'string' ? { value: o, text: o } : { value: o.value, text: o.text ?? o.value }));
      const listItems = items
        .map((o) => `${i}        <Item>\n${i}          <Text Type="System.String, mscorlib">${cdata(o.text)}</Text>\n${i}          <Value Type="System.String, mscorlib">${cdata(o.value)}</Value>\n${i}        </Item>`)
        .join('\n');
      const list = f.optionsFrom
        ? `${i}      <XmlDataSource TextFormat="{{Text}}" ValueFormat="{{Value}}">\n${i}        <Mappings />\n${i}        <SourceXPath><![CDATA[${inTable ? '../../' : ''}Lookups/${f.lookupKey ?? f.name}]]></SourceXPath>\n${i}        <HierarchyXPath><![CDATA[]]></HierarchyXPath>\n${i}        <ItemXPath><![CDATA[Item]]></ItemXPath>\n${i}      </XmlDataSource>`
        : `${i}      <ListItemDataSource TextFormat="{{Text}}" ValueFormat="{{Value}}">\n${i}        <Mappings />\n${i}        <Items>\n${listItems}\n${i}        </Items>\n${i}      </ListItemDataSource>`;

      void pool;

      return `${i}<DropDown Size="Large" AutoSelectValue="False" RequiredForGroup="${required}" XPath="${f.name}">\n${base}\n${i}  <ValueXPath><![CDATA[]]></ValueXPath>\n${i}  <CaptionXPath><![CDATA[]]></CaptionXPath>\n${i}  <DataSources>\n${list}\n${i}  </DataSources>\n${i}  <MonitoredXPaths />\n${i}</DropDown>`;
    }
    default:
      return `${i}<TextBox MaxLength="${f.maxLength ?? 255}" InputMask="" Type="${f.inputType === 'email' ? 'EMail' : f.inputType === 'phone' ? 'Tel' : 'Text'}" Size="Large" RequiredForGroup="${required}" XPath="${f.name}">\n${base}\n${i}  <PlaceHolder><![CDATA[]]></PlaceHolder>\n${i}</TextBox>`;
  }
}

const label = (text: string, depth: number): string => `${pad(depth)}<Label>\n${pad(depth)}  <Content>${cdata(text)}</Content>\n${pad(depth)}</Label>`;

function tableControl(f: FieldSpec, depth: number, group: string, pool: PoolSpec): string {
  const i = pad(depth);
  const row = f.row ?? 'Item';
  const columns = (f.columns ?? [])
    .map(
      (c) =>
        `${i}    <Column Width="0" Align="Left" RepeatingCount="" XPath="" SectionName="">\n${i}      <Rules />\n${label(c.label ?? c.name, depth + 3)}\n${i}      <Controls>\n${control(c, depth + 4, group, true, pool)}\n${i}      </Controls>\n${i}      <Footer>\n${i}        <Content><![CDATA[]]></Content>\n${i}      </Footer>\n${i}    </Column>`,
    )
    .join('\n');

  return [
    `${i}<TableContent RequiredForGroup="${f.required ? group : ''}" ShowBlankSlate="True" MaxHeight="0" XPath="${f.name}" SectionName="">`,
    `${i}  <Rules />`,
    `${i}  <ItemXPath><![CDATA[${row}]]></ItemXPath>`,
    `${i}  <RowIdXPath><![CDATA[Id]]></RowIdXPath>`,
    `${i}  <HierarchyXPath><![CDATA[]]></HierarchyXPath>`,
    `${i}  <FilterXPath><![CDATA[]]></FilterXPath>`,
    `${i}  <SortXPath><![CDATA[]]></SortXPath>`,
    `${i}  <ItemsRootXPath><![CDATA[]]></ItemsRootXPath>`,
    `${i}  <AllowMovingXPath><![CDATA[0]]></AllowMovingXPath>`,
    `${i}  <AllowMoveUpDownXPath><![CDATA[]]></AllowMoveUpDownXPath>`,
    `${i}  <AllowNewXPath><![CDATA[]]></AllowNewXPath>`,
    `${i}  <AllowDeleteXPath><![CDATA[]]></AllowDeleteXPath>`,
    `${i}  <AllowDeleteAllXPath><![CDATA[0]]></AllowDeleteAllXPath>`,
    `${i}  <AddNewLabel>\n${i}    <Content>${cdata(f.addLabel ?? '+ Add')}</Content>\n${i}  </AddNewLabel>`,
    `${i}  <MonitoredXPaths />`,
    `${i}  <BlankSlate />`,
    `${i}  <RowScript>\n${i}    <Content>${cdata("$NewChild.SetValue('Id', Script.NewId());")}</Content>\n${i}  </RowScript>`,
    `${i}  <DataExchange AllowImport="False" AllowExport="True">\n${i}    <Columns />\n${i}  </DataExchange>`,
    `${i}  <RowRules />`,
    `${i}  <Columns>`,
    columns,
    `${i}  </Columns>`,
    `${i}</TableContent>`,
  ].join('\n');
}

function fieldRow(f: FieldSpec, depth: number, group: string, pool: PoolSpec): string {
  const i = pad(depth);
  const type = typeOf(f);
  const wide = type === 'table' || type === 'longtext' || type === 'custom';
  const width = f.width ?? (wide ? 12 : 6);

  let inner: string;

  if (type === 'label') {
    inner = `${i}    <Message Type="Info" XPath="" SectionName="">\n${i}      <Rules />\n${label(f.text ?? f.label ?? f.name, depth + 3)}\n${i}    </Message>`;
  } else if (type === 'custom' && !f.label) {
    inner = f.xml ?? '';
  } else if (type === 'table') {
    inner = `${i}    <RowContent Type="Field" Collapsing="None" XPath="" SectionName="">\n${i}      <Rules />\n${label(f.label ?? f.name, depth + 3)}\n${i}      <Columns>\n${i}        <Column XPath="" HtmlClass="" WidthXS="0" WidthSM="0" WidthMD="0" WidthLG="0" Align="Left">\n${i}          <Controls>\n${tableControl(f, depth + 6, group, pool)}\n${i}          </Controls>\n${i}        </Column>\n${i}      </Columns>\n${i}    </RowContent>`;
  } else {
    inner = `${i}    <RowContent Type="Field" Collapsing="None" XPath="" SectionName="">\n${i}      <Rules />\n${label(type === 'checkbox' ? '' : f.label ?? f.name, depth + 3)}\n${i}      <Columns>\n${i}        <Column XPath="" HtmlClass="" WidthXS="0" WidthSM="0" WidthMD="0" WidthLG="0" Align="Left">\n${i}          <Controls>\n${control(f, depth + 6, group, false, pool)}\n${i}          </Controls>\n${i}        </Column>\n${i}      </Columns>\n${i}    </RowContent>`;
  }

  const shown = f.showIf ? `${i}    <ConditionalContent XPath="" SectionName="">\n${i}      <Condition>${cdata(f.showIf)}</Condition>\n${i}      <Controls>\n${inner}\n${i}      </Controls>\n${i}    </ConditionalContent>` : inner;

  return `${i}<Column XPath="" HtmlClass="" WidthXS="0" WidthSM="0" WidthMD="${width}" WidthLG="0" Align="Left">\n${i}  <Controls>\n${shown}\n${i}  </Controls>\n${i}</Column>`;
}

function formXml(pool: PoolSpec, formId: string): string {
  const sections = sectionsOf(pool)
    .map(
      (s) =>
        `            <RowContent Type="Section" Collapsing="None" XPath="" SectionName="${esc(s.title)}">\n              <Rules />\n${label(s.title, 7)}\n              <Columns>\n${s.fields.map((f) => fieldRow(f, 8, 'submit', pool)).join('\n')}\n              </Columns>\n            </RowContent>`,
    )
    .join('\n');

  return [
    `        <Form Id="${formId}" Name="${esc(pool.name)}" Caption="${esc(pool.name)}" MaxWidth="0" SectionName="">`,
    '          <Contents>',
    sections,
    '          </Contents>',
    '          <Script>',
    `            <Content>${cdata(pool.formScript ?? '')}</Content>`,
    '          </Script>',
    '        </Form>',
  ].join('\n');
}

function preWorkOf(pool: PoolSpec, step: StepSpec, initiator: boolean): string {
  const parts: string[] = [];

  if (pool.settings && initiator) parts.push(`$Xml.Load('${pool.rootElement}/*');`);

  if (initiator) {
    for (const f of lookupFields(pool)) {
      const from = f.optionsFrom as NonNullable<FieldSpec['optionsFrom']>;
      parts.push(
        [
          `$XmlRepository.QueryXml('/${rootOfPool(from.pool)}/${from.path}').forEach(function (node) {`,
          '',
          `    var text = node.Evaluate('${from.text}');`,
          '',
          '    if (text) {',
          '',
          `        $Xml.AppendChild('Lookups/${f.lookupKey ?? f.name}/Item', function () {`,
          `            this.SetValue('Value', text);`,
          `            this.SetValue('Text', text);`,
          '        });',
          '    }',
          '});',
        ].join('\n'),
      );
    }
  }

  if (step.forEach) parts.push(forEachPreWork(pool, step.forEach));
  if (step.preWork) parts.push(step.preWork);

  return parts.filter(Boolean).join('\n\n');
}

let poolRoots: Record<string, string> = {};

const rootOfPool = (name: string): string => poolRoots[name] ?? name;

function settingRole(from: { pool: string; field: string }): string {
  return [
    'var identity = null;',
    '',
    `$XmlRepository.QueryXml('/${rootOfPool(from.pool)}/${from.field}').forEach(function (node) {`,
    '',
    '    if (!identity && node.Evaluate()) {',
    '',
    '        identity = node.Evaluate();',
    '    }',
    '});',
    '',
    'identity || $Membership.Administrator;',
  ].join('\n');
}

/** Role script: everybody chosen in a (repeating) person field; falls back to a settings table of people, then the administrator. */
function peopleRole(r: RoleSpec, path: string): string {
  const lines = ['var ids = [];', '', `$Xml.SelectAll('${path}', function () {`, '', '    if (this.Evaluate()) {', '        ids.push(this.Evaluate());', '    }', '});', ''];

  if (r.fallbackFromSetting) {
    lines.push(
      'if (ids.length === 0) {',
      `    $XmlRepository.QueryXml('/${rootOfPool(r.fallbackFromSetting.pool)}/${r.fallbackFromSetting.path}').forEach(function (node) {`,
      '',
      '        if (node.Evaluate()) {',
      '            ids.push(node.Evaluate());',
      '        }',
      '    });',
      '}',
      '',
    );
  }

  lines.push('ids.length > 0 ? $Membership.Join(ids) : $Membership.Administrator;');

  return lines.join('\n');
}

/** The action that saves a settings pool: the one named `Save`, else the first action of the starting step. */
function saveActionOf(pool: PoolSpec): string {
  const named = pool.steps.flatMap((s) => s.actions).find((a) => a.name === 'Save');

  return named ? named.name : (pool.steps.find((s) => s.initiator) ?? pool.steps[0]).actions[0].name;
}

function postWorkOf(pool: PoolSpec, step: StepSpec): string {
  const parts: string[] = [];
  const save = pool.settings ? saveActionOf(pool) : '';

  if (pool.settings && step.actions.some((a) => a.name === save)) {
    parts.push(`$Xml.CommitDeletes();\n\nif ($WorkItem.SelectedAction == '${save.replace(/'/g, "\\'")}') {\n\n    $Xml.Save('<${pool.rootElement}>{*}</${pool.rootElement}>', 'Settings/${pool.rootElement}');\n}`);
  }

  if (step.postWork) parts.push(step.postWork);

  return parts.join('\n\n');
}

function taskXml(pool: PoolSpec, step: StepSpec, ids: Ids, taskIds: Map<string, string>, roleIds: Map<string, string>, initiatorName: string, allPools: PoolSpec[]): string {
  const seed = ids.seed;
  const key = `${pool.name}/${step.name}`;
  const initiator = step.name === initiatorName;
  const sections = sectionsOf(pool);
  const actions = step.actions
    .map((a, order) => {
      const style = STYLE[a.style ?? (a.name === 'Save' ? 'info' : 'neutral')];
      const routes = routesOf(a)
        .map(
          ({ goto: t, condition }) =>
            `                <Route Id="${guid(seed, `${key}/${a.name}->${t}`)}" Name="" Target="${taskIds.get(t)}">\n                  <Instructions><![CDATA[]]></Instructions>\n                  <ValidationScript>\n                    <Content>${cdata(condition ?? '')}</Content>\n                  </ValidationScript>\n                </Route>`,
        )
        .join('\n');

      return [
        `            <Action Id="${guid(seed, `${key}/${a.name}`)}" Name="${esc(a.name)}" Caption="${esc(a.caption ?? a.name)}" Hidden="False" Follow="False" Order="${order}" ShowCommentBox="${a.requireComment ? 'True' : 'False'}" RequireComment="${a.requireComment ? 'True' : 'False'}" ValidationGroup="${a.validate ? 'submit' : ''}" Icon="${style.icon}" Color="${style.color}" BackgroundColor="${style.background}">`,
        `              <ConfirmationMessage>${cdata(a.confirm ?? '')}</ConfirmationMessage>`,
        '              <AutoSelectRuleScript>',
        '                <Content><![CDATA[]]></Content>',
        '              </AutoSelectRuleScript>',
        '              <SelectScript>',
        '                <Content><![CDATA[]]></Content>',
        '              </SelectScript>',
        routes ? `              <Routes>\n${routes}\n              </Routes>` : '              <Routes />',
        '            </Action>',
      ].join('\n');
    })
    .join('\n');

  const sectionStates = sections
    .map((s) => `                <FormSection Name="${esc(s.title)}" State="${(step.hidden ?? []).includes(s.title) ? 'Hidden' : (step.readOnly ?? []).includes(s.title) ? 'Disabled' : 'Default'}" />`)
    .join('\n');
  const role = step.role ? roleIds.get(step.role) ?? '' : roleIds.get('Initiator') ?? '';
  const pre = preWorkOf(pool, step, initiator);
  const post = postWorkOf(pool, step);
  const each = step.forEach;
  const child = each && allPools.find((p) => p.name === each.pool);
  const childStart = child && firstStepOf(child);
  const person = child && (child.roles ?? []).find((r) => r.name === childStart?.role)?.personField;
  const table = each && sections.flatMap((s) => s.fields).find((f) => f.name === each.table);
  const subWorkflow = each && child && childStart && table
    ? [
        `            <SubWorkflow Pool="${guid(seed, `pool/${child.name}`)}" Task="${guid(seed, `${child.name}/${childStart.name}`)}" Mode="${each.wait === false ? 'CreateInstancesAndContinue' : 'WaitForAllChildsToComplete'}">`,
        `              <XPath>${cdata(`${table.name}/${table.row ?? 'Item'}`)}</XPath>`,
        `              <ConditionXPath>${cdata(each.condition ?? (person ? `${person} != ''` : ''))}</ConditionXPath>`,
      ]
    : [
        '            <SubWorkflow Pool="" Task="" Mode="CreateInstancesAndContinue">',
        '              <XPath><![CDATA[]]></XPath>',
        '              <ConditionXPath><![CDATA[]]></ConditionXPath>',
      ];

  return [
    `        <Task Id="${taskIds.get(step.name)}" Name="${esc(step.name)}" Caption="${esc(step.caption ?? step.name)}" IsInitiator="${initiator ? 'True' : 'False'}" ExecuteDelayed="False" Type="${each ? 'Module' : 'Normal'}" Module="${each ? 'SubWorkflow' : 'None'}" Duration="00:00:00" DeadlineAction="" LockXPath="" MaxIdleTime="00:00:00">`,
    '          <Actions>',
    actions,
    '          </Actions>',
    `          <PreWork>\n            <Content>${cdata(pre)}</Content>\n          </PreWork>`,
    `          <PostWork>\n            <Content>${cdata(post)}</Content>\n          </PostWork>`,
    '          <Variables />',
    '          <Configurations>',
    `            <User Role="${each || (initiator && !step.role) ? '' : role}" WatcherRole="" Form="" DeadlineNotify="True" AllowDefaultPrint="True" IsHidden="${initiator && pool.rowFields ? 'True' : 'False'}">`,
    `              <Instructions>${cdata(step.instructions ?? '')}</Instructions>`,
    sectionStates ? `              <FormSections>\n${sectionStates.replace(/^ {16}/gm, '                ')}\n              </FormSections>` : '              <FormSections />',
    '              <FirstNotification Duration="00:00:00" Template="" />',
    '              <FirstReminder Duration="00:00:00" Template="" />',
    '              <RepeatingReminder Duration="00:00:00" Template="" />',
    '              <Deadline Template="" />',
    '              <WatcherNotification Duration="00:00:00" Template="" />',
    '              <PrintTemplates />',
    '            </User>',
    ...subWorkflow,
    '              <RowIdXPath><![CDATA[]]></RowIdXPath>',
    '              <SyncXPath><![CDATA[]]></SyncXPath>',
    '            </SubWorkflow>',
    '            <WebServiceProducer />',
    '            <Automation>',
    '              <Script>',
    '                <Content><![CDATA[]]></Content>',
    '              </Script>',
    '            </Automation>',
    '            <Event>',
    '              <EventName><![CDATA[]]></EventName>',
    '              <XPath><![CDATA[]]></XPath>',
    '              <HandleScript>',
    '                <Content><![CDATA[]]></Content>',
    '              </HandleScript>',
    '            </Event>',
    '          </Configurations>',
    '          <Evaluation Enabled2="False" RunImmediately="True">',
    '            <Schedule Name="" />',
    '            <Operation>',
    '              <Content><![CDATA[]]></Content>',
    '            </Operation>',
    '          </Evaluation>',
    '        </Task>',
  ].join('\n');
}

function poolXml(pool: PoolSpec, seed: string, allPools: PoolSpec[]): string {
  const ids: Ids = { seed };
  const taskIds = new Map(pool.steps.map((s) => [s.name, guid(seed, `${pool.name}/${s.name}`)]));
  const roleList: RoleSpec[] = [{ name: 'Initiator', caption: 'Initiator' }, ...(pool.roles ?? []).filter((r) => r.name !== 'Initiator')];
  const roleIds = new Map(roleList.map((r) => [r.name, guid(seed, `${pool.name}/role/${r.name}`)]));
  const initiatorName = (pool.steps.find((s) => s.initiator) ?? pool.steps[0]).name;
  const formId = guid(seed, `${pool.name}/form`);
  const roles = roleList
    .map((r) => {
      const script = r.script ?? (r.peopleField ? peopleRole(r, r.peopleField) : r.personField ? (r.fallbackFromSetting ? peopleRole(r, r.personField) : `$Xml.Evaluate('${r.personField}');`) : r.fromSetting ? settingRole(r.fromSetting) : '');

      return `        <Role Id="${roleIds.get(r.name)}" Name="${esc(r.name)}" Caption="${esc(r.caption ?? r.name)}">\n          <Identity>\n            <Content>${cdata(script)}</Content>\n          </Identity>\n        </Role>`;
    })
    .join('\n');
  const empty = (tag: string): string => `      <${tag}>\n        <Content><![CDATA[]]></Content>\n      </${tag}>`;

  return [
    `    <Pool Id="${guid(seed, `pool/${pool.name}`)}" Name="${esc(pool.name)}" RootElement="${pool.rootElement}" DefaultForm="${formId}" IsAdministrative="${pool.administrative ? 'True' : 'False'}" IsAnonymouslyAccessible="False">`,
    '      <DocumentationUrl />',
    '      <SupportUrl />',
    '      <Tasks>',
    pool.steps.map((s) => taskXml(pool, s, ids, taskIds, roleIds, initiatorName, allPools)).join('\n'),
    '      </Tasks>',
    `      <Roles>\n${roles}\n      </Roles>`,
    empty('OpeningWork'),
    empty('ClosingWork'),
    empty('TerminationWork'),
    empty('ExecutionWork'),
    '      <Forms>',
    formXml(pool, formId),
    '      </Forms>',
    '      <Variables />',
    '      <Templates />',
    '    </Pool>',
  ].join('\n');
}


/** Screen (dashboard) with date filter, XQuery over the process's instances and a list. */
function reportXml(r: ReportSpec, sourceRoot: string, seed: string): string {
  const columns: ReportColumn[] = [
    { name: 'Number', label: 'Request no', xpath: '', type: 'text' },
    { name: 'Start', label: 'Started', xpath: '', type: 'date' },
    { name: 'State', label: 'Status', xpath: '', type: 'text' },
    { name: 'Days', label: 'Duration (days)', xpath: '', type: 'text' },
    ...r.columns,
  ];
  const builtIn: Record<string, string> = {
    Number: '{ $i/Number/data() }',
    Start: '{ $i/Start/data() }',
    State: '{ $i/State/data() }',
    Days: '{ $days }',
  };
  const returns = columns.map((c) => `    <${c.name}>${builtIn[c.name] ?? `{ $d/${c.xpath}/data() }`}</${c.name}>`).join('\n');
  const query = [
    'for $i in unordered(Instance)',
    `let $d := $i/Data/form/${sourceRoot}`,
    "let $ends := $i/WorkItems/WorkItem/End[. != '']",
    "let $days := if ($i/State = 'Completed' and exists($ends)) then round(((max(for $e in $ends return xs:dateTime($e)) - xs:dateTime($i/Start)) div xs:dayTimeDuration('P1D')) * 10) div 10 else ''",
    `where exists($d) and $i/State != 'Terminated'${r.where ? ` and (${r.where})` : ''}`,
    "  and ($start = '' or xs:dateTime($i/Start) >= xs:dateTime($start))",
    "  and ($end = '' or xs:dateTime($end) >= xs:dateTime($i/Start))",
    'order by xs:dateTime($i/Start) descending',
    'return',
    '  <Row>',
    returns,
    '  </Row>',
  ].join('\n');
  const dateField = (name: string, caption: string): string =>
    `                <Column XPath="" HtmlClass="" WidthXS="0" WidthSM="0" WidthMD="4" WidthLG="0" Align="Left">\n                  <Controls>\n                    <RowContent Type="Field" Collapsing="None" XPath="" SectionName="">\n                      <Rules />\n${label(caption, 11)}\n                      <Columns>\n                        <Column XPath="" HtmlClass="" WidthXS="0" WidthSM="0" WidthMD="0" WidthLG="0" Align="Left">\n                          <Controls>\n                            <DateTimeBox Format="Date" IsLiteral="False" Size="Large" RequiredForGroup="" XPath="Filter/${name}">\n                              <Hints><![CDATA[]]></Hints>\n                              <Rules />\n                              <PlaceHolder><![CDATA[]]></PlaceHolder>\n                            </DateTimeBox>\n                          </Controls>\n                        </Column>\n                      </Columns>\n                    </RowContent>\n                  </Controls>\n                </Column>`;
  const summaries = (r.summaries ?? [])
    .map((x) => `                <Column XPath="" HtmlClass="" WidthXS="0" WidthSM="0" WidthMD="12" WidthLG="0" Align="Left">\n                  <Controls>\n                    <Message Type="Info" XPath="" SectionName="">\n                      <Rules />\n${label(`${x.label}: ${x.template}`, 11)}\n                    </Message>\n                  </Controls>\n                </Column>`)
    .join('\n');
  const tableColumns = columns
    .map((c) => `                    <Column Align="Left" Type="${c.type === 'date' ? 'Date' : c.type === 'number' ? 'Number' : 'Text'}" XPath="${c.name}">\n                      <Label>\n                        <Content>${cdata(c.label)}</Content>\n                      </Label>\n                      <Template><![CDATA[]]></Template>\n                      <Footer>\n                        <Content><![CDATA[]]></Content>\n                      </Footer>\n                    </Column>`)
    .join('\n');

  return [
    `    <Screen Id="${guid(seed, `screen/${r.name}`)}" Name="${esc(r.name)}" Caption="" RootElement="${r.rootElement}" Order="0" IsAnonymouslyAccessible="False" IsDashboard="True" IsAdministrativeDashboard="False" SectionName="">`,
    '      <Contents>',
    `        <XmlQueryContent Id="${guid(seed, `screen/${r.name}/query`)}" AutoSearch="True" Collection="$Process" ClearFirst="True" ValidationGroup="" XPath="" SectionName="">`,
    '          <Rules />',
    '          <Filter />',
    '          <Parameters>',
    '            <Parameter Name="start"><![CDATA[Filter/Start]]></Parameter>',
    '            <Parameter Name="end"><![CDATA[Filter/End]]></Parameter>',
    '          </Parameters>',
    '          <TargetXPath><![CDATA[Result]]></TargetXPath>',
    '          <ItemXPath><![CDATA[Row]]></ItemXPath>',
    `          <Query>${cdata(query)}</Query>`,
    '        </XmlQueryContent>',
    '        <RowContent Type="Section" Collapsing="None" XPath="" SectionName="Filter">',
    '          <Rules />',
    label('Filter', 5),
    '          <Columns>',
    dateField('Start', 'Started from'),
    dateField('End', 'Started until'),
    summaries,
    '          </Columns>',
    '        </RowContent>',
    '        <RowContent Type="Section" Collapsing="None" XPath="" SectionName="List">',
    '          <Rules />',
    label(r.name, 5),
    '          <Columns>',
    '            <Column XPath="" HtmlClass="" WidthXS="0" WidthSM="0" WidthMD="12" WidthLG="0" Align="Left">',
    '              <Controls>',
    '                <DataTable DataType="Xml" DataEvent="" RequiredForGroup="" ShowBlankSlate="True" MaxHeight="0" XPath="Result" SectionName="">',
    '                  <Rules />',
    '                  <ItemXPath><![CDATA[Row]]></ItemXPath>',
    '                  <RowIdXPath><![CDATA[]]></RowIdXPath>',
    '                  <FilterXPath><![CDATA[]]></FilterXPath>',
    '                  <SortXPath><![CDATA[]]></SortXPath>',
    '                  <ItemsRootXPath><![CDATA[]]></ItemsRootXPath>',
    '                  <AllowNewXPath><![CDATA[0]]></AllowNewXPath>',
    '                  <AllowDeleteXPath><![CDATA[0]]></AllowDeleteXPath>',
    '                  <AllowDeleteAllXPath><![CDATA[0]]></AllowDeleteAllXPath>',
    '                  <AddNewLabel>',
    '                    <Content><![CDATA[]]></Content>',
    '                  </AddNewLabel>',
    '                  <MonitoredXPaths />',
    '                  <BlankSlate />',
    '                  <RowScript>',
    '                    <Content><![CDATA[]]></Content>',
    '                  </RowScript>',
    '                  <DataExchange AllowImport="False" AllowExport="True">',
    '                    <Columns />',
    '                  </DataExchange>',
    '                  <RowRules />',
    '                  <Columns>',
    tableColumns,
    '                  </Columns>',
    '                  <Editor />',
    '                </DataTable>',
    '              </Controls>',
    '            </Column>',
    '          </Columns>',
    '        </RowContent>',
    '      </Contents>',
    '      <Script>',
    '        <Content><![CDATA[]]></Content>',
    '      </Script>',
    '      <FormSections>',
    '        <FormSection Name="Filter" State="Default" />',
    '        <FormSection Name="List" State="Default" />',
    '      </FormSections>',
    '    </Screen>',
  ].join('\n');
}

function reportSchema(r: ReportSpec): string {
  const columns = ['Number', 'Start', 'State', 'Days', ...r.columns.map((c) => c.name)];

  return [
    `    <xs:element name="${r.rootElement}">`,
    '      <xs:complexType>',
    '        <xs:sequence>',
    '          <xs:element name="Filter">',
    '            <xs:complexType>',
    '              <xs:sequence>',
    '                <xs:element name="Start" type="xs:string" />',
    '                <xs:element name="End" type="xs:string" />',
    '              </xs:sequence>',
    '            </xs:complexType>',
    '          </xs:element>',
    '          <xs:element name="Result">',
    '            <xs:complexType>',
    '              <xs:sequence>',
    '                <xs:element minOccurs="0" maxOccurs="unbounded" name="Row">',
    '                  <xs:complexType>',
    '                    <xs:sequence>',
    ...columns.map((c) => `                      <xs:element name="${c}" type="xs:string" />`),
    '                    </xs:sequence>',
    '                  </xs:complexType>',
    '                </xs:element>',
    '              </xs:sequence>',
    '            </xs:complexType>',
    '          </xs:element>',
    '        </xs:sequence>',
    '      </xs:complexType>',
    '    </xs:element>',
  ].join('\n');
}

function validateReports(spec: ProcessSpec): void {
  const poolNames = new Map(spec.pools.map((p) => [p.name, p]));
  const taken = new Set(spec.pools.map((p) => p.rootElement));
  const seen = new Set<string>();

  for (const r of spec.reports ?? []) {
    checkKeys('report', `report "${r.name}"`, r);
    if (!r.name) note('a report has no name');
    if (seen.has(r.name)) note(`report "${r.name}" is defined twice`);

    seen.add(r.name);
    checkName(`report "${r.name}" rootElement`, r.rootElement);

    if (taken.has(r.rootElement)) note(`report "${r.name}": root element "${r.rootElement}" is already used by a pool or another report`);

    taken.add(r.rootElement);

    if (!poolNames.has(r.source)) note(`report "${r.name}": source "${r.source}" is not a pool of this spec (pools: ${[...poolNames.keys()].join(', ')})`);
    if (!r.columns || r.columns.length === 0) note(`report "${r.name}" needs \`columns\``);

    const names = new Set(['Number', 'Start', 'State', 'Days']);

    const source = poolNames.get(r.source);
    const data = new Set(source ? (source.rowFields ?? sectionsOf(source).flatMap((x) => x.fields ?? [])).map((f) => f.name) : []);

    for (const c of r.columns ?? []) {
      if (source && c.xpath && /^[A-Za-z_][\w.-]*(\/|$)/.test(c.xpath) && !data.has(c.xpath.split('/')[0])) note(`report "${r.name}" column "${c.name}": "${c.xpath}" is not data of pool "${r.source}" (fields: ${[...data].join(', ')}); the column would stay empty`);

      checkName(`report "${r.name}" column name`, c.name);

      if (names.has(c.name)) note(`report "${r.name}": column "${c.name}" appears twice (Number, Start, State, Days are added automatically)`);
      if (!c.xpath || /[\s{}"'<>]/.test(c.xpath)) note(`report "${r.name}" column "${c.name}": xpath must be a plain path under the source pool's root, e.g. "Candidate/Name"`);

      names.add(c.name);
    }
  }
}

/** Builds the full ProcessDefinition XML. `seed` (the version Id) makes the generated Ids stable between runs. */
export function buildProcessXml(spec: ProcessSpec, seed: string): string {
  if (!spec || !Array.isArray(spec.pools) || spec.pools.length === 0) fail('`pools` must be a non-empty list');

  const names = new Set<string>();
  const roots = new Set<string>();

  found = [];
  poolRoots = {};

  // A settings pool only opens its form and saves it: without steps it gets exactly that.
  for (const p of spec.pools) if (p.settings && p.name && !p.steps?.length) p.steps = [{ name: p.name, actions: [{ name: 'Save' }] }];

  linkChildPools(spec);

  for (const p of spec.pools) p.rootElement ??= typeof p.name === 'string' ? slug(p.name) : undefined;
  for (const r of spec.reports ?? []) r.rootElement ??= typeof r.name === 'string' ? slug(r.name, 'Report') : undefined;

  for (const p of spec.pools) {
    if (names.has(p.name)) note(`pool "${p.name}" is defined twice`);
    if (roots.has(p.rootElement as string)) note(`pools "${spec.pools.find((q) => q !== p && q.rootElement === p.rootElement)?.name}" and "${p.name}" use the same root element "${p.rootElement}"; leave rootElement out of one of them (it is then made from the pool's name)`);

    names.add(p.name);
    roots.add(p.rootElement as string);
    poolRoots[p.name] = p.rootElement as string;
  }

  for (const p of spec.pools) validatePool(p, spec.pools);

  // Users and tools start a flow by the name of its first step: two pools with the same first-step name cannot be told apart.
  const starters = new Map<string, string>();

  for (const p of spec.pools) {
    const first = firstStepOf(p)?.name;

    if (!first) continue;

    const other = starters.get(first);

    if (other) note(`pools "${other}" and "${p.name}" both start with a step named "${first}": a flow is started by that name, so give every pool's starting step its own name (for example "${p.name} Entry")`);

    starters.set(first, p.name);
  }

  for (const p of spec.pools) {
    for (const f of lookupFields(p)) {
      const from = f.optionsFrom as NonNullable<FieldSpec['optionsFrom']>;
      const target = spec.pools.find((q) => q.name === from.pool);

      if (!target) note(`pool "${p.name}" field "${f.name}": optionsFrom.pool "${from.pool}" is not a pool of this spec (pools: ${[...names].join(', ')})`);
      else if (!target.settings) note(`pool "${p.name}" field "${f.name}": optionsFrom.pool "${from.pool}" must be a settings pool (settings: true) so its data is saved`);
    }
  }

  for (const p of spec.pools) {
    for (const r of p.roles ?? []) {
      if (!r.fromSetting) continue;

      const target = spec.pools.find((q) => q.name === r.fromSetting?.pool);
      const field = target && sectionsOf(target).flatMap((x) => x.fields).find((f) => f.name === r.fromSetting?.field);

      if (!target?.settings) note(`pool "${p.name}" role "${r.name}": fromSetting.pool "${r.fromSetting.pool}" must be a settings pool of this spec`);
      else if (!field || typeOf(field) !== 'person') note(`pool "${p.name}" role "${r.name}": fromSetting.field "${r.fromSetting.field}" must be a \`person\` field of pool "${r.fromSetting.pool}"`);
    }
  }

  checkKeys('spec', 'spec', spec);
  attempt(() => validateReports(spec));

  for (const x of spec.libraries ?? []) {
    checkName('library contract', x.contract);
    checkName(`library "${x.contract}" function`, x.name);
    if (!x.code?.trim()) note(`library "${x.contract}.${x.name}" has no code`);
  }

  for (const x of spec.screens ?? []) if (!x.xml?.trim().startsWith('<Screen')) note(`screen "${x.name}": \`xml\` must be one <Screen> element`);

  if (found.length > 0) {
    const problems = [...new Set(found)];
    let partial: string | null = null;

    try {
      partial = generate(spec, seed);
    } catch {
      // too broken to build; the spec mistakes are enough
    }

    throw new SpecError(problems, partial);
  }

  return generate(spec, seed);
}

function libraryXml(spec: ProcessSpec): string[] {
  const all = spec.libraries ?? [];

  if (all.length === 0) return ['      <Contracts />'];

  const message = (tag: string, wrapper: string, params: string[]): string[] => [
    `              <${tag} Action="">`,
    '                <Headers />',
    `                <Body WrapperName="${wrapper}" WrapperNamespaceURI="">`,
    ...(params.length ? ['                  <Parts>', ...params.map((x) => `                    <Part Name="${esc(x)}" NamespaceURI="" />`), '                  </Parts>'] : ['                  <Parts />']),
    '                </Body>',
    `              </${tag}>`,
  ];

  return [
    '      <Contracts>',
    ...[...new Set(all.map((x) => x.contract))].flatMap((contract) => [
      `        <Contract Name="${esc(contract)}" NamespaceURI="">`,
      '          <Operations>',
      ...all.filter((x) => x.contract === contract).flatMap((x) => [
        `            <Operation Name="${esc(x.name)}">`,
        ...message('Input', x.name, x.params ?? []),
        ...message('Output', `${x.name}Response`, []),
        `              <Code>\n                <Content>${cdata(x.code)}</Content>\n              </Code>`,
        '            </Operation>',
      ]),
      '          </Operations>',
      '        </Contract>',
    ]),
    '      </Contracts>',
  ];
}

function patch(xml: string, spec: ProcessSpec): string {
  const wrong: string[] = [];

  for (const [n, p] of (spec.patches ?? []).entries()) {
    const count = p.find ? xml.split(p.find).length - 1 : 0;

    if (count === 1) xml = xml.replace(p.find, () => p.replace);
    else wrong.push(`patch "${p.name ?? n}": \`find\` occurs ${count} times in the generated XML, it must occur exactly once (look at the file with search_file)`);
  }

  if (wrong.length > 0) throw new SpecError(wrong, null);

  return xml;
}

function generate(spec: ProcessSpec, seed: string): string {
  const usesPerson = spec.pools.some((p) => sectionsOf(p).some((x) => x.fields.some((f) => typeOf(f) === 'person' || (f.columns ?? []).some((c) => typeOf(c) === 'person'))));
  const schemas = [...spec.pools.map(poolSchema), ...(spec.reports ?? []).map(reportSchema), ...(spec.screens ?? []).map((x) => x.schema ?? '')].filter(Boolean).join('\n');
  const screens = [...(spec.reports ?? []).map((r) => reportXml(r, poolRoots[r.source], seed)), ...(spec.screens ?? []).map((x) => x.xml)];

  const xml = [
    '<ProcessDefinition Version="4" xmlns:xs="http://www.w3.org/2001/XMLSchema">',
    ...(usesPerson ? ['  <Namespaces>', '    <Namespace Prefix="forms" NamespaceURI="http://schemas.codease.io/forms" SchemaLocation="http://schemas.codease.io/forms" />', '  </Namespaces>'] : ['  <Namespaces />']),
    '  <Pools>',
    spec.pools.map((p) => poolXml(p, seed, spec.pools)).join('\n'),
    '  </Pools>',
    ...(screens.length > 0 ? ['  <Screens>', ...screens, '  </Screens>'] : ['  <Screens />']),
    '  <FormTemplates />',
    '  <Schemas />',
    '  <WebServices>',
    '    <WebService Type="JS" Url="" TestUrl="" Name="Libraries">',
    ...libraryXml(spec),
    '      <Endpoints />',
    '      <Configuration><![CDATA[]]></Configuration>',
    '    </WebService>',
    '  </WebServices>',
    '  <ContentTypes />',
    '  <XmlSchemas>',
    '    <xs:schema xmlns="" xmlns:forms="http://schemas.codease.io/forms" elementFormDefault="qualified">',
    schemas,
    '    </xs:schema>',
    '  </XmlSchemas>',
    ...(usesPerson
      ? [
          '  <ExternalXmlSchemas>',
          '    <xs:schema xmlns="http://schemas.codease.io/forms" elementFormDefault="qualified" targetNamespace="http://schemas.codease.io/forms">',
          '      <xs:complexType name="Identity">',
          '        <xs:all />',
          '        <xs:attribute name="Caption" />',
          '        <xs:attribute name="Type" />',
          '        <xs:attribute name="Domain" />',
          '      </xs:complexType>',
          '    </xs:schema>',
          '  </ExternalXmlSchemas>',
        ]
      : ['  <ExternalXmlSchemas />']),
    '</ProcessDefinition>',
    '',
  ].join('\n');

  const patched = patch(xml.replace(/\{\{id:([^{}]+)\}\}/g, (_, name: string) => guid(seed, `named/${name.trim()}`)), spec);

  return patched.replace(/<\/ProcessDefinition>\n$/, () => `${localizationXml(patched, spec.translations ?? {}, seed)}\n</ProcessDefinition>\n`);
}
