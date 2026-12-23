#!/usr/bin/env python3
"""Derives the process-XML rules from the platform's own deserializers (C#) and writes src/platform-rules.json.

Usage: python3 -I scripts/extract-rules.py <platform source>/Src src/platform-rules.json
Run it again when the platform changes. test/platform-check.test.ts proves the result against known-good XML.
"""
import json, os, re, sys

src, out = sys.argv[1], sys.argv[2]
classes, enums = {}, {}
DIRS = ('CodEase', 'CodEase.Workflow')


def body(text, start):
    i = text.find('{', start)
    if i < 0: return ''
    depth = 0
    for j in range(i, len(text)):
        if text[j] == '{': depth += 1
        elif text[j] == '}':
            depth -= 1
            if depth == 0: return text[i + 1:j]
    return text[i + 1:]


def strip(t):
    return re.sub(r'(?m)^\s*//.*$', '', re.sub(r'/\*.*?\*/', '', t, flags=re.S))


for d in DIRS:
    for base, dirs, files in os.walk(os.path.join(src, d)):
        dirs[:] = [x for x in dirs if x not in ('obj', 'bin', 'ScheduledTasks')]
        for f in files:
            if not f.endswith('.cs'): continue
            t = strip(open(os.path.join(base, f), encoding='utf-8-sig', errors='replace').read())
            ns = (re.search(r'namespace\s+([\w.]+)', t) or [None, ''])[1]
            for m in re.finditer(r'\benum\s+(\w+)[^{]*\{([^}]*)\}', t):
                vals = [re.sub(r'\[[^\]]*\]', '', v).split('=')[0].strip() for v in m[2].split(',')]
                enums.setdefault(m[1], [v for v in vals if v])
            for m in re.finditer(r'\bclass\s+(\w+)(?:<[^>{]*>)?\s*(?::\s*([^{\n]+))?', t):
                b = body(t, m.end())
                parents = re.findall(r'(?:[\w.]+\.)?(\w+)(?:<([^>]*)>)?', m[2] or '')
                name = m[1]
                # Two classes with one name in different namespaces: a rule must hold for both, so "required" only survives when both have it.
                twin = name in classes and classes[name]['ns'] != ns
                before = {a for a, r in classes[name]['attrs'].items() if r.get('required')} if twin else set()
                fresh = set()
                c = classes.setdefault(name, dict(ns=ns, base=None, item=None, element=None, attrs={}, kids={}, cases={}, texts=[], open=False))
                if parents and not c['base']:
                    c['base'], c['item'] = parents[0][0], re.split(r'[.,\s]+', parents[0][1] or '')[-1] or None
                ctor = re.search(r'\b%s\s*\([^)]*\)\s*:\s*base\(\s*"(\w+)"' % name, b)
                if ctor: c['element'] = ctor[1]
                # attributes read by Deserialize
                for a in re.finditer(r'(?<!new )context\.Get(\w+?)Attribute(AutoGenerate|AutoEmpty)?(?:<([\w.]+)>)?\(\s*"(\w+)"\s*(,)?\s*([\w.]+)?', b):
                    kind, auto, gen, an, opt, dflt = a.groups()
                    rule = dict(kind=kind.lower())
                    if not opt and not auto: rule['required'] = True
                    if kind == 'Enum':
                        e = (gen or (dflt or '').rsplit('.', 1)[0]).split('.')[-1]
                        rule['enum'] = e
                    if rule.get('required'): fresh.add(an)
                    old = c['attrs'].get(an)
                    if old and not rule.get('required'): old.pop('required', None)
                    c['attrs'].setdefault(an, rule)
                if twin:
                    for a in before ^ fresh: c['attrs'][a].pop('required', None)
                # children: collections, script / object properties
                for k in re.finditer(r'new\s+(?:[\w.]+\.)?(\w+)(?:<(?:[\w.]+\s*,\s*)?(?:[\w.]+\.)?(\w+)>)?\(\s*(?:"(\w+)")?', b):
                    cls, item, el = k.groups()
                    c['kids'].setdefault('new', []).append([cls, item, el])
                for k in re.finditer(r'case\s+"(\w+)":\s*(?:\{\s*)?return new\s+(?:[\w.]+\.)?(\w+)', b): c['cases'][k[1]] = k[2]
                for k in re.finditer(r'\.Add\("(\w+)",\s*\(\)\s*=>\s*new\s+(\w+)', b): c['cases'][k[1]] = k[2]
                c['texts'] += re.findall(r'context\.Get(?:CData|String|Guid|DateTime|Decimal|Enum(?:<[\w.]+>)?|Identity)\(\s*"(\w+)"', b)
                c['texts'] += re.findall(r'LocalName\s*==\s*"(\w+)"', b)
                if re.search(r'context\.Node\.(?!LocalName|Value\b)|SelectChildren|InnerXml|OuterXml|GetChildElements', b): c['open'] = True


def chain(n):
    seen = []
    while n in classes and n not in seen:
        seen.append(n)
        n = classes[n]['base']
    return seen


COLL = ('XmlCollection', 'XmlDictionary')
is_coll = lambda n: any(classes[x]['base'] in COLL for x in chain(n)) or n in COLL
is_xml = lambda n: n in COLL or any(classes[x]['base'] in COLL + ('XmlObject', 'IXmlSerializable') or x == 'XmlObject' for x in chain(n))
controls = {n: n for n, c in classes.items() if c['ns'].endswith(('.Controls', '.Contents')) and is_xml(n)}
controls.update({'Literal': 'Label', 'DateTime': 'DateTimeBox', 'FileUpload': 'File', 'SlideBar': 'Range', 'GuideMessage': 'Message'})
controls = {k: v for k, v in controls.items() if v in classes}

used_enums = set()
types = {}


def item_of(n):
    for x in chain(n):
        if classes[x]['base'] in COLL: return classes[x]['item']


def add(n):
    if n in types or n not in classes: return
    t = types[n] = dict(attrs={}, kids={})
    is_open = False
    for x in reversed(chain(n)):
        c = classes[x]
        for a, r in c['attrs'].items():
            r = dict(r)
            if r.get('enum'):
                if r['enum'] in enums: used_enums.add(r['enum'])
                else: r = dict(kind='string', **({'required': True} if r.get('required') else {}))
            t['attrs'][a] = r
        is_open |= c['open']
        for e in c['texts']: t['kids'].setdefault(e, None)
        for cls, item, el in c['kids'].get('new', []):
            if not is_xml(cls): continue
            name = el or next((classes[y]['element'] for y in chain(cls) if y in classes and classes[y]['element']), None)
            if not name: continue
            if cls in COLL: t['kids'][name] = dict(list=item)
            elif is_coll(cls): t['kids'][name] = dict(coll=cls)
            else: t['kids'][name] = dict(type=cls)
    if is_coll(n):
        cases = {}
        for x in reversed(chain(n)): cases.update(classes[x]['cases'])
        it = item_of(n)
        t['items'] = cases or ('controls' if it in ('Control', 'Content') else it)
    if is_open or any(classes[x]['base'] == 'IXmlSerializable' and x != 'XmlObject' for x in chain(n)): t['open'] = True
    for k in list(t['kids'].values()):
        if k:
            for v in k.values(): add(v)
    if isinstance(t.get('items'), dict):
        for v in t['items'].values(): add(v)
    elif t.get('items') and t['items'] != 'controls': add(t['items'])


add('ProcessDefinition')
for v in controls.values(): add(v)

# Corrections the source cannot tell (several classes share a name, or a child is read by hand). Each one was seen in real, working exports.
OPTIONAL = {'Column': ['Name'], 'DataColumn': ['Name']}
ALSO_CHILDREN = {'Column': ['Properties'], 'DataTable': ['Properties', 'Rows'], 'Query': ['Parameters'], 'ApplyTemplate': ['Parameters'], 'WebServiceContract': ['Configuration'], 'WebServiceDataSource': ['Input']}
for n, attrs in OPTIONAL.items():
    for a in attrs: types[n]['attrs'][a].pop('required', None)
for n, kids in ALSO_CHILDREN.items():
    if n in types:
        for k in kids: types[n]['kids'].setdefault(k, None)
json.dump(dict(root='ProcessDefinition', types={k: types[k] for k in sorted(types)}, controls=dict(sorted(controls.items())), enums={e: enums[e] for e in sorted(used_enums)}), open(out, 'w'), indent=1, sort_keys=True)
print(len(types), 'types', len(controls), 'controls', len(used_enums), 'enums')
