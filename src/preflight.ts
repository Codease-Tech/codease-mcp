import { Script as VmScript } from 'node:vm';
import type { Element as XElement } from '@xmldom/xmldom';
import { turkishNames } from './localization.ts';
import { children, parseXml } from './outline.ts';
import { platformProblems } from './platform-check.ts';

/**
 * Static check of a process definition before it is sent to the server. The platform's publish validation does not look at scripts or at
 * references between parts, so such mistakes otherwise show up only when a flow runs. Every message names the place and the problem.
 */

/** Elements whose <Content> child is JavaScript (labels, hints and HTML also use <Content>). */
const SCRIPT_PARENTS = new Set([
  'PreWork', 'PostWork', 'Identity', 'AutoSelectRuleScript', 'SelectScript', 'ValidationScript', 'HandleScript',
  'OpeningWork', 'ClosingWork', 'TerminationWork', 'ExecutionWork', 'Operation', 'RowScript',
]);

/** Parse only, never run. A script may also use a top-level `return`, so a function body is accepted too. */
function syntaxError(code: string): string | null {
  try {
    new VmScript(code);

    return null;
  } catch (e) {
    try {
      new VmScript(`(function () {\n${code}\n})`);

      return null;
    } catch {
      return (e as Error).message;
    }
  }
}

/** The code with comments, strings and regular expressions blanked out. */
function bare(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\[\s\S]|[^'\\\n])*'|"(?:\\[\s\S]|[^"\\\n])*"|`(?:\\[\s\S]|[^`\\])*`|([=(,:;!&|?]\s*)\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n])+\/[a-z]*/g, (m, before: string | undefined) =>
    before !== undefined ? `${before}0` : m.startsWith('/') ? ' ' : '0');
}

/** A `throw` that runs every time: outside any block and not the body of an `if` / `else` / loop. The step could never finish. */
export function hasUnconditionalThrow(code: string): boolean {
  const text = bare(code);
  const open: number[] = [];
  let depth = 0;
  let lastGroup = '';

  for (let i = 0; i < text.length; i++) {
    const c = text[i];

    if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') depth--;
    else if (c === '(') {
      open.push(i);
      depth++;
    } else if (c === ')') {
      const start = open.pop() ?? 0;

      depth--;
      lastGroup = text.slice(0, start);
    } else if (depth === 0 && /^throw\b/.test(text.slice(i, i + 6)) && !/[\w$.]/.test(text[i - 1] ?? ' ')) {
      const before = text.slice(0, i).trimEnd();
      const guarded = /\belse$/.test(before) || (before.endsWith(')') && /\b(?:if|for|while)\s*$/.test(lastGroup));

      if (!guarded) return true;
    }
  }

  return false;
}

const attr = (e: XElement, name: string): string => e.getAttribute(name) ?? '';
const first = (e: XElement | undefined, name: string): XElement | undefined => (e ? children(e, name)[0] : undefined);
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

function checkScripts(elem: XElement, where: string, problems: string[]): void {
  for (const c of children(elem)) {
    const name = attr(c, 'Name');
    const here = name && ['Pool', 'Task', 'Action', 'Role', 'Form', 'Screen', 'Operation'].includes(c.nodeName) ? `${where}${where ? ' › ' : ''}${c.nodeName} "${name}"` : where;

    if (SCRIPT_PARENTS.has(c.nodeName)) {
      const content = first(c, 'Content');
      const code = content && children(content).length === 0 ? (content.textContent ?? '') : '';

      if (code.trim()) {
        const error = syntaxError(code);

        if (error) problems.push(`${here} › ${c.nodeName}: script syntax error: ${error}`);
        else if (hasUnconditionalThrow(code)) problems.push(`${here} › ${c.nodeName}: a "throw" that always runs, so this step can never finish. Remove it (debugging code does not belong in a process; look at the data with get_work_item).`);
      }
    }

    checkScripts(c, here, problems);
  }
}

export function preflight(xml: string): string[] {
  const root = parseXml(xml);
  const problems: string[] = [];

  problems.push(...platformProblems(root));
  checkScripts(root, '', problems);
  problems.push(...turkishNames(xml, (name) => /[çğıöşüÇĞİÖŞÜ]/.test(name)));

  const pools = children(first(root, 'Pools') ?? root, 'Pool');
  const tasksOf = (p: XElement): XElement[] => children(first(p, 'Tasks') ?? p, 'Task');
  const schemaRoots = new Set<string>();

  for (const holder of ['XmlSchemas', 'ExternalXmlSchemas', 'Schemas']) {
    for (const schema of children(first(root, holder) ?? root)) {
      for (const e of children(schema)) if (e.localName === 'element') schemaRoots.add(attr(e, 'name'));
    }
  }

  for (const pool of pools) {
    const where = `Pool "${attr(pool, 'Name')}"`;
    const rootElement = attr(pool, 'RootElement').replace(/^.*:/, '');
    const tasks = tasksOf(pool);
    const taskIds = new Set(tasks.map((t) => attr(t, 'Id').toLowerCase()));
    const roleIds = new Set(children(first(pool, 'Roles') ?? pool, 'Role').map((r) => attr(r, 'Id').toLowerCase()));

    if (rootElement && schemaRoots.size > 0 && !schemaRoots.has(rootElement)) problems.push(`${where}: root element "${rootElement}" is not a top-level element of XmlSchemas (the step fails with "Root element not found").`);

    for (const task of tasks) {
      const at = `${where} › Task "${attr(task, 'Name')}"`;
      const config = first(task, 'Configurations');

      for (const action of children(first(task, 'Actions') ?? task, 'Action')) {
        for (const route of children(first(action, 'Routes') ?? action, 'Route')) {
          if (!taskIds.has(attr(route, 'Target').toLowerCase())) problems.push(`${at} › Action "${attr(action, 'Name')}": a route leads to a step that does not exist in this pool.`);
        }
      }

      const role = attr(first(config, 'User') ?? task, 'Role');

      if (role && !roleIds.has(role.toLowerCase())) problems.push(`${at}: its role does not exist in this pool.`);

      if (attr(task, 'Module') !== 'SubWorkflow') continue;

      const sub = first(config, 'SubWorkflow');
      const target = pools.find((p) => same(attr(p, 'Id'), sub ? attr(sub, 'Pool') : ''));

      if (!target) problems.push(`${at}: the sub-workflow's pool does not exist in this process.`);
      else if (!tasksOf(target).some((t) => same(attr(t, 'Id'), attr(sub as XElement, 'Task')))) problems.push(`${at}: the sub-workflow's starting step does not exist in pool "${attr(target, 'Name')}".`);

      if (children(first(task, 'Actions') ?? task, 'Action').length === 0) problems.push(`${at}: a sub-workflow step needs one action (it is chosen automatically).`);
    }
  }

  return problems;
}
