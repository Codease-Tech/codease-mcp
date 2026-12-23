import { readFileSync } from 'node:fs';
import type { Element as XElement } from '@xmldom/xmldom';
import { children } from './outline.ts';

/**
 * The checks the platform's own XML reader makes, done here before anything is sent. The server stops at the first mistake; this reports all of them.
 * The rules (src/platform-rules.json) are derived from the platform source by scripts/extract-rules.py.
 */

interface AttributeRule { kind: string; required?: true; enum?: string }
type Kid = { type?: string; list?: string | null; coll?: string } | null;
interface TypeRule { attrs: Record<string, AttributeRule>; kids: Record<string, Kid>; items?: string | Record<string, string>; open?: true }
interface Rules { root: string; types: Record<string, TypeRule>; controls: Record<string, string>; enums: Record<string, string[]> }

const rules = JSON.parse(readFileSync(new URL('./platform-rules.json', import.meta.url), 'utf8')) as Rules;
const GUID = /^[{(]?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[)}]?$|^[0-9a-f]{32}$/i;

/** What is wrong with the value, or null. An empty value counts as absent on the platform. */
function valueProblem(rule: AttributeRule, value: string): string | null {
  if (value === '') return rule.required ? 'is required' : null;

  switch (rule.kind) {
    case 'guid': return GUID.test(value) ? null : `is not a valid Id (32 hexadecimal digits, 8-4-4-4-12): "${value}"`;
    case 'boolean': return /^\s*(true|false)\s*$/i.test(value) ? null : `must be true or false, not "${value}"`;
    case 'int32': return /^\s*[-+]?\d+\s*$/.test(value) ? null : `must be a whole number, not "${value}"`;
    case 'float': return Number.isNaN(Number(value)) ? `must be a number, not "${value}"` : null;
    case 'enum': {
      const allowed = rules.enums[rule.enum ?? ''] ?? [];
      const given = value.split(',').map((x) => x.trim());

      return given.every((x) => allowed.includes(x) || /^\d+$/.test(x)) ? null : `must be one of ${allowed.join(', ')}, not "${value}"`;
    }
    default: return null;
  }
}

const label = (e: XElement): string => {
  const name = e.getAttribute('Name') || e.getAttribute('XPath') || e.getAttribute('Title');

  return name ? `${e.nodeName} "${name}"` : e.nodeName;
};

export function platformProblems(root: XElement): string[] {
  const problems: string[] = [];

  const items = (parent: XElement, of: string | Record<string, string> | null | undefined, path: string): void => {
    for (const child of children(parent)) {
      const name = child.localName ?? child.nodeName;
      const type = typeof of === 'object' && of ? of[name] : of === 'controls' || of === 'Control' || of === 'Content' ? rules.controls[name] : of;

      if (type) visit(child, type, path);
      else if (of) problems.push(`${path} › ${parent.nodeName}: <${name}> is unknown here; the platform refuses the file.${typeof of === 'object' ? ` Allowed: ${Object.keys(of).join(', ')}.` : ''}`);
    }
  };

  const visit = (e: XElement, typeName: string, path: string): void => {
    const type = rules.types[typeName];

    if (!type) return;

    const here = path ? `${path} › ${label(e)}` : label(e);

    for (const [name, rule] of Object.entries(type.attrs)) {
      const problem = valueProblem(rule, e.getAttribute(name) ?? '');

      if (problem) problems.push(`${here}: attribute ${name} ${problem}.`);
    }

    if (type.items) {
      items(e, type.items, here);

      return;
    }

    for (const child of children(e)) {
      const name = child.localName ?? child.nodeName;

      if (!(name in type.kids)) {
        if (!type.open) problems.push(`${here}: <${name}> is not a child of <${e.nodeName}>; the platform drops it silently. Known: ${Object.keys(type.kids).join(', ') || 'none'}.`);
        continue;
      }

      const kid = type.kids[name];

      if (!kid) continue;
      if (kid.type) visit(child, kid.type, here);
      else if (kid.coll) visit(child, kid.coll, here);
      else items(child, kid.list, here);
    }
  };

  visit(root, rules.root, '');

  return problems;
}
