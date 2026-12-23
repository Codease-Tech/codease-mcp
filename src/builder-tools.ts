import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { tool, type ToolRegistrar } from './tool-registry.ts';
import { AppError } from './errors.ts';
import { readProvenance } from './workspace.ts';
import { buildProcessXml, SpecError, type ProcessSpec } from './process-builder.ts';
import { extractOutline, outlineText } from './outline.ts';
import { preflight } from './preflight.ts';
import { getContext } from './context.ts';
import { languageOf } from './codease/culture.ts';
import { languageProblems } from './localization.ts';

/** The spec format, kept next to the tool so the model sees it on every call. */
export const SPEC_HELP = `LANGUAGE: every name and every visible text in the spec is ENGLISH (pools, steps, actions, roles, sections, labels, hints, reports). The user's language goes ONLY into translations; for a Turkish user every visible text needs its translations.tr entry.
spec = { pools: [ {
  name: "Pool name", rootElement: "XmlName", administrative?: true (settings pools), settings?: true (values persist; the action named "Save", else the first action of the starting step, saves them),
  roles?: [ { name, caption?, personField?: "Manager" (a person field of this pool whose user gets the step), fromSetting?: { pool: "Settings pool", field: "HrManager" } (a person field saved in a settings pool), peopleField?: "Tasks/Task/Owner" (all people chosen in that repeating person field get the step; give personField the same way for one person), fallbackFromSetting?: { pool: "Settings pool", path: "HRUsers/HRUser/Owner" } (who gets it while nobody is chosen; else administrator), script?: "ES5 role script" } ],   // the role "Initiator" always exists (= whoever started the flow)
  sections: [ { title: "Section", fields: [ { name: "XmlName", label: "Caption", type: "text|longtext|number|date|datetime|checkbox|select|person|file|table|label", required?: true,
      options?: ["A","B"] | [{value,text}], optionsFrom?: { pool: "Settings pool name", path: "Criteria/Criterion", text: "Name" },
      columns?: [ same fields, no table ] , row?: "Item" (table row element), width?: 1-12, hint?, decimals?, text? (label), showIf?: "XPath condition, e.g. Offer/Accepted = 'true'" (field shown only then), maxLength?, inputType?: "email|phone", invalidIf?: { condition: "ES5, true = invalid", message }, addLabel?: "table add-button text" } ] } ],
  steps: [ { name: "Step", initiator?: true, role?: "RoleName", instructions?: "work list text", readOnly?: ["Section"], hidden?: ["Section"], preWork?: "ES5", postWork?: "ES5",
      actions: [ { name: "Send", caption: "Send", goto?: "Next step name", gotoAll?: [..], validate?: true (required fields enforced), style?: "approve|reject|neutral|info", requireComment?: true, confirm?: "are-you-sure text", condition?: "ES5 route condition", routes?: [ { goto: "Step", condition?: "ES5" } ] (branching: every route whose condition is true is taken, so cover all cases) } ],
      forEach?: { table: "Interviewers", pool: "Interview evaluation", wait?: false, condition?: "XPath on the row", copy?: { "Position": "Position" } } } ]   // forEach = automatic step: one parallel child flow per table row, goes on when all are finished. Exactly one action, no role. The child pool runs ON the row: leave its rootElement out, give its first step a role with personField = a person column of the table, and its fields (notes, score, decision…) are stored in the row, so later steps read e.g. $Xml.Count("Interviewers/Interviewer[Decision = 'Negative']"). copy = context values (child field: XPath in this pool) the child form shows
} ],
  reports?: [ { name: "Report screen", rootElement: "XmlName", source: "Pool name whose flows are listed", columns: [ { name: "Position", label: "Position", xpath: "Position" } ], where?: "XQuery condition on $d", summaries?: [ { label: "Total", template: "{{count(Result/Row)}}" } ] } ],
  translations: { tr: { "Send": "Gönder", "Position": "Pozisyon", "Total: {{count(Result/Row)}}": "Toplam: {{count(Result/Row)}}" } } }   // key = the exact English text (a caption; the name where there is no caption; select option texts too), once per text. A missing one is reported with its text   // report = screen with start-date filter, list of the pool's flows (Number, Start, State, Days are automatic) and summary lines`;

/** What the ordinary spec cannot say is written by the model as real platform XML or script, inside the spec, so a rebuild keeps it. */
export const CUSTOM_HELP = `CUSTOM PARTS, for what the ordinary fields cannot do (real platform XML and ES5 in the form the references and find_examples show; {{id:any name}} gives a valid Id):
  field { name, type: "custom", label?, width?, xml: "<…control XML, XPath relative to the pool root…>", schema?: "<xs:element …/>" (default one text element \`name\`; "" = none) }: any control or layout: QueryContent, DataTable, Chart, Button with HandleScript, Html, calculated Expression, FormattingRule on a control…
  pool.formScript: "client script of the form"
  libraries: [ { contract: "Name", name: "Function", params?: ["a"], code: "server ES5; $a = parameter; last expression = result" } ]
  screens: [ { name, xml: "<Screen …>…</Screen>", schema?: "<xs:element …>" } ]
  patches: [ { name, find: "text that occurs exactly once in the generated file", replace: "…" } ]: last resort for everything else (attributes, reminders, deadlines, watcher roles, automation steps); look at the generated file with search_file first.`;

/** Rules the check enforces, told up front so that the first spec is already right. */
export const SPEC_RULES = `RULES (all are checked): every pool has fields and steps, every step at least one action; the STARTING step's name is unique across all pools (never two pools starting with "Settings" or "Execute Task": write "Recruitment Settings", "Offboarding Task"); section titles, field, step and action names are unique in their pool; goto / role / readOnly / hidden / optionsFrom name things that exist; optionsFrom and fromSetting point to a pool with settings: true; a forEach step is not the first step, has exactly one action and no role, and its child pool's first step has a role; a field shared by table and child pool has one type; the source of a report is not a forEach child pool; EVERY visible text has its translation: pool, step, action, role, section, field, table column, option, hint, addLabel, instructions, message, report texts. Give labels real words ("Offboarding types"), never a raw field name.`;

export interface SpecChange { at: Array<string | number>; set?: unknown; remove?: boolean }

const keyOf = (x: unknown): unknown => (x && typeof x === 'object' ? ((x as Record<string, unknown>).name ?? (x as Record<string, unknown>).title) : x);

/** Applies small changes to a kept spec. List members are addressed by name (or title) or index; a new name is appended. */
export function changeSpec(spec: Record<string, unknown>, changes: SpecChange[]): Record<string, unknown> {
  const copy = structuredClone(spec);

  for (const { at, set, remove } of changes) {
    const place = JSON.stringify(at);
    let node: unknown = copy;

    if (at.length === 0) throw new AppError('A change needs a path in `at`.', 400);

    for (const [i, part] of at.entries()) {
      const last = i === at.length - 1;

      if (Array.isArray(node)) {
        const index = typeof part === 'number' ? part : node.findIndex((x) => keyOf(x) === part);

        if (last) {
          if (remove) {
            if (index < 0 || index >= node.length) throw new AppError(`Change ${place}: "${part}" is not in the list.`, 400);

            node.splice(index, 1);
          } else if (index < 0) node.push(set);
          else node[index] = set;
        } else if (index < 0 || index >= node.length) throw new AppError(`Change ${place}: "${part}" is not in the list (${node.map(keyOf).join(', ')}).`, 400);
        else node = node[index];
      } else if (node && typeof node === 'object') {
        const object = node as Record<string, unknown>;

        if (last) {
          if (remove) delete object[part];
          else object[part] = set;
        } else {
          object[part] ??= typeof at[i + 1] === 'number' || LISTS.has(String(part)) ? [] : {};
          node = object[part];
        }
      } else throw new AppError(`Change ${place}: "${part}" cannot be reached.`, 400);
    }
  }

  return copy;
}

const LISTS = new Set(['pools', 'roles', 'sections', 'fields', 'columns', 'options', 'steps', 'actions', 'routes', 'reports', 'summaries', 'readOnly', 'hidden', 'gotoAll', 'libraries', 'screens', 'patches', 'params']);

const specFile = (path: string): string => `${path}.spec.json`;

/** Registers `design_process`: builds a complete process definition file from a compact spec (see process-builder.ts). */
export function registerBuilderTools(target: ToolRegistrar, resolveFile: (file: string) => string): void {
  target.registerTool(
    'design_process',
    {
      description:
        'Builds the COMPLETE process definition (pools, steps, actions with routes, roles, forms with sections / fields / tables, the data model and settings load/save scripts) from a compact JSON spec and writes it into the version file from create_process / open_version / pull_process, replacing its content. ' +
        'The way to write a new process: the ordinary parts come from the spec and get the shape the platform exports, with valid Ids; everything special is written by you as custom parts inside the same spec. The design itself comes from the platform knowledge. ' +
        'All mistakes come back in one list. The spec is kept: correct it (or extend it later) with `changes` only, never send the whole spec a second time. The first call contains all pools. After it: push_process. ' +
        `${SPEC_RULES}\n${CUSTOM_HELP}\nFormat: ${SPEC_HELP}`,
      inputSchema: {
        file: z.string().describe('Path of the version file (the "File:" line of create_process / open_version / pull_process)'),
        spec: z.record(z.string(), z.unknown()).optional().describe('First call only: the whole process spec as one JSON object (see the tool description)'),
        changes: z.array(z.object({ at: z.array(z.union([z.string(), z.number()])), set: z.unknown().optional(), remove: z.boolean().optional() })).optional()
          .describe('Later calls: corrections to the kept spec. `at` = path, list members by name or title, e.g. { at: ["pools","Leave Request","steps","Approval","role"], set: "Manager" }, { at: ["translations","tr","HR Manager"], set: "İK Müdürü" }, { at: ["pools","X","steps","Y"], remove: true }'),
        replaceExisting: z.boolean().optional().describe('true = overwrite a file that already holds pools made by someone else (everything in it is replaced). Default false.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    tool<{ file: string; spec?: Record<string, unknown>; changes?: SpecChange[]; replaceExisting?: boolean }>(({ file, spec: given, changes, replaceExisting }) => {
      const path = resolveFile(file);

      if (!existsSync(path)) throw new AppError(`File not found: ${path}`, 404);

      const provenance = readProvenance(path);

      if (!provenance) throw new AppError('This file has no provenance record: only files produced by create_process, open_version or pull_process can be written.', 403);

      const kept = specFile(path);

      if (!given && !changes?.length) throw new AppError('Give `spec` (first call) or `changes` (corrections to the kept spec).', 400);
      if (!given && !existsSync(kept)) throw new AppError('No spec is kept for this file yet: give the whole `spec` once.', 400);

      const base = given ?? (JSON.parse(readFileSync(kept, 'utf8')) as Record<string, unknown>);
      const spec = changes?.length ? changeSpec(base, changes) : base;

      // Kept also when it has mistakes: the correction is then a few `changes`, not the whole spec again.
      writeFileSync(kept, JSON.stringify(spec), { mode: 0o600 });

      const { culture } = getContext() ?? {};
      const problems: string[] = [];
      let xml: string | null;

      try {
        xml = buildProcessXml(structuredClone(spec) as unknown as ProcessSpec, provenance.versionId);
      } catch (e) {
        if (!(e instanceof SpecError)) throw e;

        problems.push(...e.problems);
        xml = e.xml;
      }

      if (xml) problems.push(...languageProblems(xml, (spec as unknown as ProcessSpec).translations ?? {}, culture ? languageOf(culture) : null), ...(problems.length === 0 ? preflight(xml) : []));

      if (problems.length > 0 || !xml) throw new AppError(`The spec has ${new Set(problems).size} problem(s); no process file was written, the spec is kept. Correct ALL of them in one design_process call with \`changes\`:\n${[...new Set(problems)].map((x) => `- ${x}`).join('\n')}`, 400);

      const before = readFileSync(path, 'utf8');
      const foreign = [...before.matchAll(/<Pool\s+Id="([^"]+)"/g)].map((m) => m[1]).filter((id) => !xml.includes(`Id="${id}"`));

      if (foreign.length > 0 && !replaceExisting) {
        throw new AppError(`The file already holds ${foreign.length} pool(s) that this spec would remove. To change an existing process edit the file (edit_file) instead; to replace everything call design_process again with replaceExisting: true.`, 409);
      }

      writeFileSync(path, xml);

      return [`Process file written: ${path}`, '', outlineText(extractOutline(xml)), '', 'Next step: push_process this file.'].join('\n');
    }),
  );
}
