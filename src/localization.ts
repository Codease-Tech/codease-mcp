import { createHash } from 'node:crypto';
import type { Element as XElement } from '@xmldom/xmldom';
import { children, parseXml } from './outline.ts';

/**
 * The platform's language rule (codease-platform SKILL.md and referans/05-lokalizasyon.md): a process is written in English and the
 * user's language comes from `<Localization>`. An entry applies only when its type and its source text match exactly, so the entries
 * are made from the finished XML instead of being written by the model.
 */

/** language ("tr") → English text → translated text. */
export type Translations = Record<string, Record<string, string>>;

interface VisibleText {
  type: string;
  source: string;
}

/** The platform's own list of translatable places, as it exports it: name, entity, locations. */
const TYPES: ReadonlyArray<readonly [string, boolean, readonly string[]]> = [
  ['Instructions', true, ["//Task/Configurations/User/Instructions", "//Route/Instructions"]],
  ['TaskName', true, ["//Task/@Caption"]],
  ['ActionName', true, ["//Action/@Caption"]],
  ['DashboardName', false, ["//Screen[@IsDashboard = 'True']/@Name"]],
  ['FormCaption', false, ["//Form/@Caption"]],
  ['Label', true, ["//Label/Content"]],
  ['Literal', false, ["//Footer/Content", "//Literal/Content", "//AddNewLabel/Content", "//LineChart/Title/Content", "//LineChart/XAxisLabel/Content", "//LineChart/YAxisLabel/Content", "//PieChart/Title/Content", "//Column/Properties/@Caption", "//Column/@Caption", "//DataExchange/Columns/Column/Caption", "//DataTable/Columns/Column/Template", "//Hyperlink/Text/Content"]],
  ['Html', false, ["//Html/Content"]],
  ['XPath', false, ["//PieChart/Pies/Pie/LabelXPath", "//PieChart/Pies/Pie/ValueUnitXPath", "//LineChart/Lines/Line/LabelXPath"]],
  ['FieldHint', false, ["//Hints"]],
  ['PlaceHolder', false, ["//PlaceHolder"]],
  ['DropDownItem', false, ["//DropDown/Items/Item/Text"]],
  ['ListItem', true, ["//Items/Item/Text"]],
  ['Variable', true, ["//Pool/Variables/Variable"]],
  ['RoleName', false, ["//Pool/Roles/Role/@Caption"]],
  ['ActionConfirmation', false, ["//Action/ConfirmationMessage"]],
  ['Template', false, ["//Templates/Template/Content"]],
  ['TemplateSubject', false, ["//Templates/Template/Subject"]],
  ['Xsl', false, ["//XslTransform/Xsl"]],
  ['Custom', false, ["//Languages/Language/Entries/Entry[@Translation = 'Custom']/Source"]],
];

/** Texts the generator itself writes; the spec does not have to translate them. */
const BUILT_IN: Translations = {
  tr: {
    '+ Add': '+ Ekle', Filter: 'Filtre', 'Started from': 'Başlangıç (en erken)', 'Started until': 'Başlangıç (en geç)',
    'Request no': 'Talep No', Started: 'Başlangıç', Status: 'Durum', 'Duration (days)': 'Süre (gün)', Initiator: 'Başlatan',
  },
};

const text = (e: XElement): string => (children(e).length === 0 ? (e.textContent ?? '') : '');

/** Every text of the process a user can see, with the translation type(s) the platform looks it up by. */
export function visibleTexts(xml: string): VisibleText[] {
  const found = new Map<string, VisibleText>();
  const add = (type: string, source: string): void => {
    if (/\p{L}/u.test(source.replace(/\{\{[\s\S]*?\}\}/g, ''))) found.set(`${type}|${source}`, { type, source });
  };

  const walk = (e: XElement, parents: string[]): void => {
    const name = e.nodeName;
    const parent = parents.at(-1) ?? '';

    if (['Localization', 'XmlSchemas', 'ExternalXmlSchemas', 'Schemas'].includes(name)) return;

    const caption = e.getAttribute('Caption') ?? '';

    if (name === 'Task') add('TaskName', caption);
    else if (name === 'Action') add('ActionName', caption);
    else if (name === 'Form') add('FormCaption', caption);
    else if (name === 'Role') add('RoleName', caption);
    else if (name === 'Column') add('Literal', caption);
    else if (name === 'Screen' && e.getAttribute('IsDashboard') === 'True') add('DashboardName', e.getAttribute('Name') ?? '');
    else if (name === 'Content') {
      if (parent === 'Label') add('Label', text(e));
      else if (parent === 'Footer' || parent === 'AddNewLabel') add('Literal', text(e));
      else if (parent === 'Html') add('Html', text(e));
    } else if (name === 'Hints') add('FieldHint', text(e));
    else if (name === 'PlaceHolder') add('PlaceHolder', text(e));
    else if (name === 'Instructions') add('Instructions', text(e));
    else if (name === 'ConfirmationMessage') add('ActionConfirmation', text(e));
    else if (name === 'Text' && parent === 'Item') {
      add('ListItem', text(e));
      if (parents.includes('DropDown')) add('DropDownItem', text(e));
    }

    for (const c of children(e)) walk(c, [...parents, name]);
  };

  walk(parseXml(xml), []);

  return [...found.values()];
}

const cdata = (s: string): string => `<![CDATA[${s.replace(/]]>/g, ']]]]><![CDATA[>')}]]>`;

function languageId(seed: string, language: string): string {
  const h = createHash('sha1').update(`${seed}/language/${language}`).digest('hex');

  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const lookup = (translations: Translations, language: string, source: string): string | undefined => {
  const own = translations[language] ?? {};

  return Object.hasOwn(own, source) ? own[source] : BUILT_IN[language]?.[source];
};

/** The `<Localization>` element for a finished process. */
export function localizationXml(xml: string, translations: Translations, seed: string): string {
  const texts = visibleTexts(xml);
  const languages = Object.keys(translations).map((language) =>
    [
      `      <Language Id="${languageId(seed, language)}" Name="${language}">`,
      '        <Entries>',
      ...texts.flatMap(({ type, source }) => {
        const target = lookup(translations, language, source);

        return target ? [`          <Entry Translation="${type}" Key="">\n            <Source>${cdata(source)}</Source>\n            <Target>${cdata(target)}</Target>\n          </Entry>`] : [];
      }),
      '        </Entries>',
      '      </Language>',
    ].join('\n'));

  return [
    '  <Localization>',
    '    <Translations>',
    ...TYPES.map(([name, entity, locations]) =>
      [`      <Translation Name="${name}" Entity="${entity ? 'True' : 'False'}">`, '        <Locations>', ...locations.map((l) => `          <Location><![CDATA[${l}]]></Location>`), '        </Locations>', '      </Translation>'].join('\n')),
    '    </Translations>',
    ...(languages.length ? ['    <Languages>', ...languages, '    </Languages>'] : ['    <Languages />']),
    '  </Localization>',
  ].join('\n');
}

const TURKISH_LETTER = /[çğıöşüÇĞİÖŞÜ]/;
/** Common process words written without Turkish letters ("Talep Girisi"); none of them is an English word. */
const TURKISH_WORD = /\b(?:ayar(?:lari?)?|tale[bp](?:i|ler)?|onay(?:la|i)?|reddet|kaydet|gonder|iptal|incele(?:me)?(?:si)?|giris(?:i)?|cikis(?:i)?|surec(?:i)?|mulakat(?:i|lar)?|aday(?:lar|i)?|degerlendirme(?:si)?|departman(?:lar)?|yonetici(?:si)?|personel(?:i)?|calisan(?:lar)?|izin|evrak|rapor(?:u|lar)?|liste(?:si)?|tarih(?:i)?|aciklama|belge(?:ler)?|gorev(?:i|ler)?|sonuc(?:u|lar)?|hedef(?:ler)?|islem(?:i|ler)?|kayit|bildirim(?:i)?|evet|hayir|ekle)\b/i;

export const looksTurkish = (s: string): boolean => TURKISH_LETTER.test(s) || TURKISH_WORD.test(s);

/** Names of pools, steps, actions, roles and screens that break the "names are English" rule. */
export function turkishNames(xml: string, test: (s: string) => boolean = looksTurkish): string[] {
  const problems: string[] = [];

  const walk = (e: XElement): void => {
    if (['Localization', 'XmlSchemas', 'ExternalXmlSchemas', 'Schemas', 'Forms'].includes(e.nodeName)) return;

    const name = ['Pool', 'Task', 'Action', 'Role', 'Screen'].includes(e.nodeName) ? (e.getAttribute('Name') ?? '') : '';

    if (test(name)) problems.push(`${e.nodeName} name "${name}" is Turkish: names are English on this platform; the Turkish text belongs in the translations.`);
    for (const c of children(e)) walk(c);
  };

  walk(parseXml(xml));

  return problems;
}

const expressions = (s: string): string => (s.match(/\{\{[\s\S]*?\}\}/g) ?? []).sort().join('|');

/**
 * What still breaks the language rule in a generated process. `language` is the user's language: unless it is English, every
 * visible text needs a translation into it.
 */
export function languageProblems(xml: string, translations: Translations, language: string | null): string[] {
  const problems = turkishNames(xml);
  const texts = visibleTexts(xml);
  // A choice can be a proper noun (a city, a form number), so list items are not checked for being English.
  const turkish = [...new Set(texts.filter((t) => !['ListItem', 'DropDownItem'].includes(t.type) && looksTurkish(t.source)).map((t) => t.source))].filter((s) => !problems.some((p) => p.includes(`"${s}"`)));

  if (turkish.length) problems.push(`These visible texts are Turkish; write them in English in the spec and put the Turkish text in translations.tr: ${turkish.map((s) => JSON.stringify(s)).join(', ')}`);

  const needed = new Set(Object.keys(translations));

  if (language && language !== 'en') needed.add(language);

  for (const lang of needed) {
    const sources = [...new Set(texts.map((t) => t.source))];
    const missing = sources.filter((s) => !lookup(translations, lang, s)?.trim() && !turkish.includes(s));
    const broken = sources.filter((s) => {
      const target = lookup(translations, lang, s);

      return target && expressions(target) !== expressions(s);
    });

    if (missing.length) problems.push(`translations.${lang} has no entry for ${missing.length} visible text(s) (the key must be exactly this text): ${missing.map((s) => JSON.stringify(s)).join(', ')}`);
    if (broken.length) problems.push(`translations.${lang}: the {{…}} expressions must be the same as in the English text: ${broken.map((s) => JSON.stringify(s)).join(', ')}`);
  }

  return problems;
}
