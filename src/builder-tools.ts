import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { tool, type ToolRegistrar } from './tool-registry.ts';
import { AppError } from './errors.ts';
import { readProvenance } from './workspace.ts';
import { buildProcessXml, type ProcessSpec } from './process-builder.ts';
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

/** Registers `design_process`: builds a complete process definition file from a compact spec (see process-builder.ts). */
export function registerBuilderTools(target: ToolRegistrar, resolveFile: (file: string) => string): void {
  target.registerTool(
    'design_process',
    {
      description:
        'Builds the COMPLETE process definition (pools, steps, actions with routes, roles, forms with sections / fields / tables, the data model and settings load/save scripts) from a compact JSON spec and writes it into the version file from create_process / open_version / pull_process, replacing its content. ' +
        'A shortcut for the ordinary parts of a new process: the XML has the shape the platform exports, with valid Ids. The design itself comes from the platform knowledge; what the spec cannot express is added to the written file with edit_file afterwards (calling design_process again replaces the whole file, edits included). ' +
        'Spec errors come back with the exact problem; fix and call again (same file, same spec shape). One call may contain all pools. After it: push_process, then pull_process or describe_form to verify what the server kept. ' +
        `Format: ${SPEC_HELP}`,
      inputSchema: {
        file: z.string().describe('Path of the version file (the "File:" line of create_process / open_version / pull_process)'),
        spec: z.record(z.string(), z.unknown()).describe('The process spec object (see the tool description); give the whole spec as one JSON object'),
        replaceExisting: z.boolean().optional().describe('true = overwrite a file that already holds pools made by someone else (everything in it is replaced). Default false.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    tool<{ file: string; spec: Record<string, unknown>; replaceExisting?: boolean }>(({ file, spec, replaceExisting }) => {
      const path = resolveFile(file);

      if (!existsSync(path)) throw new AppError(`File not found: ${path}`, 404);

      const provenance = readProvenance(path);

      if (!provenance) throw new AppError('This file has no provenance record: only files produced by create_process, open_version or pull_process can be written.', 403);

      const xml = buildProcessXml(spec as unknown as ProcessSpec, provenance.versionId);
      const { culture } = getContext() ?? {};
      const problems = [...new Set([...languageProblems(xml, (spec as unknown as ProcessSpec).translations ?? {}, culture ? languageOf(culture) : null), ...preflight(xml)])];

      if (problems.length > 0) throw new AppError(`The spec has ${problems.length} problem(s); nothing was written. Fix ALL of them, then call design_process again:\n${problems.map((x) => `- ${x}`).join('\n')}`, 400);

      const before = readFileSync(path, 'utf8');
      const foreign = [...before.matchAll(/<Pool\s+Id="([^"]+)"/g)].map((m) => m[1]).filter((id) => !xml.includes(`Id="${id}"`));

      if (foreign.length > 0 && !replaceExisting) {
        throw new AppError(`The file already holds ${foreign.length} pool(s) that this spec would remove. To change an existing process edit the file (edit_file) instead; to replace everything call design_process again with replaceExisting: true.`, 409);
      }

      writeFileSync(path, xml);

      return [`Process file written: ${path}`, '', outlineText(extractOutline(xml)), '', 'Next step: push_process this file (then pull_process / describe_form to verify what the server kept).'].join('\n');
    }),
  );
}
