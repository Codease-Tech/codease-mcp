import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { getContext } from './context.ts';
import { languageOf } from './codease/culture.ts';
import { AppError } from './errors.ts';
import { languageProblems, localizationXml } from './localization.ts';
import { children, extractOutline, outlineText, parseXml } from './outline.ts';
import { preflight } from './preflight.ts';
import { tool, type ToolRegistrar } from './tool-registry.ts';
import { readProvenance } from './workspace.ts';

/** `{{id:any name}}` → a valid Id, the same one for the same name in the same version. */
export function fillIds(xml: string, seed: string): string {
  return xml.replace(/\{\{id:([^{}]+)\}\}/g, (_, name: string) => {
    const h = createHash('sha1').update(`${seed}|named|${name.trim()}`).digest('hex');

    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
  });
}

/** The file's own translations as language → source → target. */
export function translationsOf(xml: string): Record<string, Record<string, string>> {
  const all: Record<string, Record<string, string>> = {};

  for (const language of [...parseXml(xml).getElementsByTagName('Language')]) {
    const code = (language.getAttribute('Name') ?? '').split('-')[0].toLowerCase();

    if (!code || !language.getElementsByTagName('Entry').length) continue;

    for (const entry of [...language.getElementsByTagName('Entry')]) (all[code] ??= {})[children(entry, 'Source')[0]?.textContent ?? ''] = children(entry, 'Target')[0]?.textContent ?? '';
  }

  return all;
}

/** A new file only lists Source / Target pairs; the platform's type list and each entry's type are added here. A complete <Localization> stays as it is. */
export function completeLocalization(xml: string, seed: string): string {
  const own = /[ \t]*<Localization>(?:(?!<Translations>)[\s\S])*?<\/Localization>/.exec(xml)?.[0];

  return own ? xml.replace(own, () => localizationXml(xml, translationsOf(xml), seed)) : xml;
}

export function registerCheckTool(target: ToolRegistrar, resolveFile: (file: string) => string): void {
  target.registerTool(
    'check_process',
    {
      description: 'Checks a process file of the work folder before it is sent: XML shape, Ids, required and allowed values, references, scripts, names, translations. Replaces every {{id:some name}} in the file with a valid Id (the same name always gives the same Id) and completes a <Localization> that only lists <Source> / <Target> pairs. Returns ALL problems at once; nothing is sent to the server.',
      inputSchema: { file: z.string().describe('Path of the version file (the "File:" line of create_process / open_version / pull_process)') },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    tool<{ file: string }>(({ file }) => {
      const path = resolveFile(file);

      if (!existsSync(path)) throw new AppError(`File not found: ${path}`, 404);

      const provenance = readProvenance(path);

      if (!provenance) throw new AppError('This file has no provenance record: only files produced by create_process, open_version or pull_process can be checked.', 403);

      const before = readFileSync(path, 'utf8');
      const xml = completeLocalization(fillIds(before, provenance.versionId), provenance.versionId);

      if (xml !== before) writeFileSync(path, xml);

      const { culture } = getContext() ?? {};
      const problems = [...new Set([...preflight(xml), ...languageProblems(xml, translationsOf(xml), culture ? languageOf(culture) : null)])];

      if (problems.length > 0) throw new AppError(`${problems.length} problem(s). Correct ALL of them in the file, then check again:\n${problems.map((x) => `- ${x}`).join('\n')}`, 400);

      return ['No problems found.', '', outlineText(extractOutline(xml)), '', 'Next step: push_process.'].join('\n');
    }),
  );
}
