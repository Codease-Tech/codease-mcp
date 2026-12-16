import { z } from 'zod';
import { getContext } from './context.ts';
import { readEnvironments, readToken } from './config.ts';
import { AppError } from './errors.ts';
import { DEFAULT_KNOWLEDGE_PATH, knowledgeSections, readKnowledge, resolveKnowledgePath } from './platform-knowledge.ts';
import { tool, type ToolRegistrar } from './tool-registry.ts';

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true } as const;
const SECTION_LIMIT = 20_000;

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
        'Reads the CodEase platform knowledge (process XML format, scripts, forms, rules). Without section: lists the section headings. With section: returns that section (heading text, matched case-insensitively; the first heading containing it).',
      inputSchema: { section: z.string().optional().describe('Section heading or part of it') },
      annotations: READ_ONLY,
    },
    tool<{ section?: string }>(({ section }) => {
      const path = getContext()?.knowledgePath ?? (process.env.CODEASE_MCP_KNOWLEDGE || DEFAULT_KNOWLEDGE_PATH);
      const text = readKnowledge(path);

      if (text === null) throw new AppError(`The platform knowledge file was not found (${resolveKnowledgePath(path)}).`, 404);

      const sections = knowledgeSections(text);
      const wanted = section?.trim().toLowerCase();

      if (!wanted) return sections.length > 0 ? sections.map((s) => `${'  '.repeat(s.level - 1)}${s.title}`).join('\n') : text.slice(0, SECTION_LIMIT);

      const found = sections.find((s) => s.title.toLowerCase() === wanted) ?? sections.find((s) => s.title.toLowerCase().includes(wanted));

      if (!found) throw new AppError(`No section matches "${section}". Sections:\n${sections.map((s) => s.title).join('\n')}`, 404);

      return found.text.length > SECTION_LIMIT ? `${found.text.slice(0, SECTION_LIMIT)}\n… (truncated; ask for a narrower subsection)` : found.text;
    }),
  );
}
