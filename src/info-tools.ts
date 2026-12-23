import { z } from 'zod';
import { getContext } from './context.ts';
import { readEnvironments, readToken } from './config.ts';
import { AppError } from './errors.ts';
import { DEFAULT_KNOWLEDGE_PATH, knowledgeSections, resolveKnowledgePath } from './platform-knowledge.ts';
import { knowledgeEnv } from './knowledge/env.ts';
import { searchExamples } from './knowledge/search.ts';
import { listKnowledgeFiles, readKnowledgeFile } from './knowledge/store.ts';
import { tool, type ToolRegistrar } from './tool-registry.ts';

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true } as const;
const SECTION_LIMIT = 20_000;
/** The generic rule files under referans/ (up to ~80 KB) may be read whole; examples and environment notes stay cut at SECTION_LIMIT (they can hold customer names the alias list does not cover). */
const REFERENCE_LIMIT = 100_000;

/** Read-only information tools shared by stdio and the web chat. */
export function registerInfoTools(target: ToolRegistrar): void {
  target.registerTool(
    'environment_capabilities',
    {
      description:
        'Shows what you may do in each CodEase environment: address, login state and the folders open for writing. Reading is always allowed; write tools work only on processes in the listed write folders (and their subfolders). With no write folder the environment is read-only.',
      inputSchema: { environment: z.string().optional().describe('Environment name (all environments when omitted)') },
      annotations: READ_ONLY,
    },
    tool<{ environment?: string }>(({ environment }) => {
      const all = readEnvironments();
      const wanted = environment?.trim().toLowerCase();
      const list = wanted ? all.filter((o) => o.name.toLowerCase() === wanted) : all;

      if (list.length === 0) {
        throw new AppError(wanted ? `There is no environment named "${environment}". Defined environments: ${all.map((o) => o.name).join(', ') || 'none'}` : 'No environments are defined.', 404);
      }

      return list
        .map((o) =>
          [
            `${o.name} · ${o.address}`,
            `  login: ${readToken(o.name) ? 'logged in' : 'not logged in'}`,
            o.writeAll
              ? '  writing: on in every folder (each change is confirmed with the user first)'
              : o.writeFolders.length > 0
              ? `  writing: on, only in these folders (and their subfolders): ${o.writeFolders.join(', ')}`
              : '  writing: off (read-only: listing, pulling and outlining only)',
          ].join('\n'),
        )
        .join('\n');
    }),
  );

  target.registerTool(
    'platform_knowledge',
    {
      description:
        'Reads the CodEase platform knowledge (process XML format, scripts, forms, rules, example code, environment notes). Without arguments: lists the section headings (SKILL.md headings plain, other files as "<file> › <heading>"). With section: returns that section (heading text, matched case-insensitively; the first heading containing it, SKILL.md first). With file: restricts to that file (a knowledge file path such as ornekler/x.md); file alone returns the whole file.',
      inputSchema: {
        section: z.string().optional().describe('Section heading or part of it'),
        file: z.string().optional().describe('Knowledge file path, e.g. ornekler/fatura-yonetimi.md'),
      },
      annotations: READ_ONLY,
    },
    tool<{ section?: string; file?: string }>(({ section, file }) =>
      guarded(({ root, anonymizer }) => {
        const out = (s: string): string => cut(anonymizer.text(s));
        const wanted = section?.trim().toLowerCase();
        const files = listKnowledgeFiles(root);

        if (files.length === 0) throw new AppError(`The platform knowledge file was not found (${anonymizer.text(resolveKnowledgePath(getContext()?.knowledgePath ?? DEFAULT_KNOWLEDGE_PATH))}).`, 404);

        if (file?.trim()) {
          const real = anonymizer.resolvePath(file.trim());
          const text = readKnowledgeFile(root, real);

          if (!wanted) return out(text);

          const sections = knowledgeSections(text);
          const found = sections.find((s) => s.title.toLowerCase() === wanted) ?? sections.find((s) => s.title.toLowerCase().includes(wanted));

          if (!found) throw new AppError(anonymizer.text(`No section matches "${section}" in ${anonymizer.path(real)}. Sections:\n${sections.map((s) => s.title).join('\n')}`), 404);

          return out(found.text);
        }

        const parsed = files.map((rel) => ({ rel, text: readKnowledgeFile(root, rel) })).map((f) => ({ ...f, sections: knowledgeSections(f.text) }));
        const label = (rel: string, title: string): string => (rel === 'SKILL.md' ? title : `${anonymizer.path(rel)} › ${title}`);

        if (!wanted) {
          const lines = parsed.flatMap((f) => f.sections.map((s) => (f.rel === 'SKILL.md' ? `${'  '.repeat(s.level - 1)}${s.title}` : label(f.rel, s.title))));

          if (lines.length > 0) return out(lines.join('\n'));

          return out(parsed.find((f) => f.rel === 'SKILL.md')?.text ?? '');
        }

        // SKILL.md first (exact heading, then first heading containing the text); only then the other files.
        for (const group of [parsed.filter((f) => f.rel === 'SKILL.md'), parsed.filter((f) => f.rel !== 'SKILL.md')]) {
          const exact = group.flatMap((f) => f.sections).find((s) => s.title.toLowerCase() === wanted);
          const part = group.flatMap((f) => f.sections).find((s) => s.title.toLowerCase().includes(wanted));
          const found = exact ?? part;

          if (found) return out(found.text);
        }

        throw new AppError(anonymizer.text(`No section matches "${section}". Sections:\n${parsed.flatMap((f) => f.sections.map((s) => label(f.rel, s.title))).join('\n')}`), 404);
      }),
    ),
  );

  target.registerTool(
    'find_examples',
    {
      description:
        'Searches the example code and notes of the platform knowledge (real process scripts and forms) by keywords. Returns the best matching sections as "<file> › <heading>" with a snippet; read a whole file with read_knowledge_file.',
      inputSchema: {
        query: z.string().describe('Keywords, e.g. "fatura kdv hesabı"'),
        limit: z.number().int().min(1).max(10).optional().describe('Maximum hits (default 5)'),
      },
      annotations: READ_ONLY,
    },
    tool<{ query: string; limit?: number }>(({ query, limit }) =>
      guarded(({ root, anonymizer }) => {
        const hits = searchExamples(root, query, limit);

        if (hits.length === 0) return 'No examples found.';

        // Anonymise the full chunk first and cut afterwards, so a name straddling the cut cannot leave a recognisable prefix.
        return cut(hits.map((h) => `${anonymizer.text(`${anonymizer.path(h.file)} › ${h.heading}`)}\n${anonymizer.text(h.text).slice(0, 400)}`).join('\n\n'));
      }),
    ),
  );

  target.registerTool(
    'read_knowledge_file',
    {
      description: 'Reads one platform knowledge file (an example or environment note) by its path inside the knowledge folder, e.g. ornekler/fatura-yonetimi.md. Long files are cut; use platform_knowledge with file and section for a narrower part.',
      inputSchema: { file: z.string().describe('Knowledge file path as shown by platform_knowledge or find_examples') },
      annotations: READ_ONLY,
    },
    tool<{ file: string }>(({ file }) => guarded(({ root, anonymizer }) => {
      const resolved = anonymizer.resolvePath(file.trim());

      return cut(anonymizer.text(readKnowledgeFile(root, resolved)), resolved.startsWith('referans/') ? REFERENCE_LIMIT : SECTION_LIMIT);
    })),
  );
}

const cut = (text: string, limit = SECTION_LIMIT): string => (text.length > limit ? `${text.slice(0, limit)}\n… (truncated; ask for a narrower subsection)` : text);

/** Runs a knowledge tool body; error messages are anonymised too, so a real file name never leaks through them. */
function guarded(body: (env: ReturnType<typeof knowledgeEnv>) => string): string {
  const env = knowledgeEnv();

  try {
    return body(env);
  } catch (e) {
    if (e instanceof AppError) throw new AppError(env.anonymizer.text(e.message), e.status);

    throw new Error(env.anonymizer.text(String((e as Error)?.message ?? e)));
  }
}
