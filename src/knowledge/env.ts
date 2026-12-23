import { join } from 'node:path';
import { rootDir } from '../config.ts';
import { getContext } from '../context.ts';
import { DEFAULT_KNOWLEDGE_PATH } from '../platform-knowledge.ts';
import { Anonymizer } from './anonymize.ts';
import { knowledgeRoot } from './store.ts';

const anonymizers = new Map<string, Anonymizer>();

/** The knowledge folder for the current call and the anonymizer for it (one cached per folder and alias file). */
export function knowledgeEnv(): { root: string; anonymizer: Anonymizer } {
  const root = knowledgeRoot(getContext()?.knowledgePath ?? DEFAULT_KNOWLEDGE_PATH);
  const aliasFile = join(getContext()?.persistent ?? rootDir(), 'anonim.json');
  const key = `${root}\0${aliasFile}`;
  let anonymizer = anonymizers.get(key);

  if (!anonymizer) {
    anonymizer = new Anonymizer(root, aliasFile, (m) => process.stderr.write(`[knowledge] ${m}\n`));
    anonymizers.set(key, anonymizer);
  }

  return { root, anonymizer };
}
