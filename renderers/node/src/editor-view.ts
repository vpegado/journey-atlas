// The journey editor's forms for a state's view and its copy: the component and its props, from the
// component schemas the engine gives, its children, and the text behind each copy key. Each form names
// an operation of draft.ts, or `view.text`, which editor.ts applies with the copy it adds.
import { baseName } from './draft.ts';
import type { ComponentShape, DraftCopy, JsonObject, ShapeOf } from './draft.ts';
import type { ComponentSchema, PropSchema, SourceFile } from './engine.ts';
import type { MessageKey } from './messages.ts';
import { escapeHtml as h } from './render.ts';
import type { Json } from './render.ts';

const isObject = (v: Json | undefined): v is { [key: string]: Json } => typeof v === 'object' && v !== null && !Array.isArray(v);
const majorOf = (version: string) => Number(version.split('.')[0]);

/** The component schemas by name and major version, such as `Form@3`, with the latest of each name. */
export class Components {
  private readonly byMajor = new Map<string, ComponentSchema>();
  private readonly latest = new Map<string, ComponentSchema>();

  constructor(schemas: ComponentSchema[]) {
    for (const c of schemas) {
      this.byMajor.set(`${c.component}@${majorOf(c.version)}`, c);
      const now = this.latest.get(c.component);
      if (!now || majorOf(c.version) > majorOf(now.version)) this.latest.set(c.component, c);
    }
  }

  /** The schema a view's component names: `Form@3` is version 3; `Form`, the latest. */
  schemaOf(component: string): ComponentSchema | null {
    return this.byMajor.get(component) ?? (component.includes('@') ? null : this.latest.get(component) ?? null);
  }

  /** Every name and major version there is, such as `Form@3`, by name, newest first; only those of `names` when given. */
  choices(names?: string[] | null): string[] {
    return [...this.byMajor.keys()]
      .filter((k) => !names || names.includes(baseName(k)))
      .sort((a, b) => baseName(a).localeCompare(baseName(b)) || Number(b.split('@')[1]) - Number(a.split('@')[1]));
  }

  /** The latest major version of a component's name, such as 4 for `Form`. */
  latestMajor(name: string): number | null {
    const c = this.latest.get(name);
    return c ? majorOf(c.version) : null;
  }

  readonly shapeOf: ShapeOf = (component) => {
    const c = this.schemaOf(component);
    return c ? ({ props: Object.keys(c.props ?? {}), children: Boolean(c.children) } satisfies ComponentShape) : null;
  };
}

/** A copy key's entry in the catalog, and the file it is in. */
export interface CatalogEntry {
  file: string;
  entry: JsonObject;
}

/** The copy the engine read, merged in order as the engine merges it, with the draft's own on top. */
export function catalogOf(files: SourceFile[], copy: DraftCopy): Map<string, CatalogEntry> {
  const catalog = new Map<string, CatalogEntry>();
  for (const file of files) {
    let parsed: Json;
    try {
      parsed = JSON.parse(file.text) as Json;
    } catch {
      continue;
    }
    if (!isObject(parsed)) continue;
    for (const [key, entry] of Object.entries(parsed)) if (isObject(entry)) catalog.set(key, { file: file.path, entry });
  }
  for (const [key, c] of Object.entries(copy)) catalog.set(key, c);
  return catalog;
}

/** The copy keys a journey's views use, with the states that use each. */
export function keysIn(journey: JsonObject): Map<string, string[]> {
  const keys = new Map<string, string[]>();
  const walk = (v: Json | undefined, state: string): void => {
    if (Array.isArray(v)) v.forEach((x) => walk(x, state));
    else if (isObject(v)) {
      if (typeof v.key === 'string' && v.component === undefined) {
        const states = keys.get(v.key) ?? [];
        if (!states.includes(state)) states.push(state);
        keys.set(v.key, states);
      }
      Object.values(v).forEach((x) => walk(x, state));
    }
  };
  const states = isObject(journey.machine) && isObject(journey.machine.states) ? journey.machine.states : {};
  for (const [name, s] of Object.entries(states)) if (isObject(s)) walk(s.view, name);
  return keys;
}

export interface ViewFormsOptions {
  journeyId: string;
  state: string;
  view: Json | undefined;
  components: Components;
  /** The state's events, which an action prop picks from. */
  events: string[];
  catalog: Map<string, CatalogEntry>;
  /** The copy files, in merge order; a new key goes into the one chosen, the first by default. */
  files: string[];
  locales: string[];
  /** Where else each copy key is used, such as `J-016 about`, for a note when it is edited. */
  usedElsewhere: (key: string) => string[];
  t: (key: MessageKey) => string;
  form: (op: string, fields: Record<string, string>, inner: string, button: string, cls?: string) => string;
}

/** The view's forms: its component, or a choice of one when it has none, then its props and children. */
export function viewForms(o: ViewFormsOptions): string {
  const { t, form, state } = o;
  const choose = (path: string, names: string[] | null, current: string | undefined, button: string) =>
    form('view.component', { state, path }, componentSelect(o, names, current), button);
  if (!isObject(o.view) || typeof o.view.component !== 'string') {
    return `<p>${h(t('editor.noView'))}</p>\n${choose('', null, undefined, t('editor.add'))}`;
  }
  return `${nodeForm(o, o.view, '', null, null)}
${form('view.component', { state, path: '', component: '' }, '', t('editor.removeView'), 'editor-danger')}`;
}

function componentSelect(o: ViewFormsOptions, names: string[] | null, current: string | undefined): string {
  const choices = o.components.choices(names);
  if (current && !choices.includes(current)) choices.unshift(current);
  const options = choices.map((c) => `<option value="${h(c)}"${c === current ? ' selected' : ''}>${h(c)}</option>`).join('');
  return `<label>${h(o.t('editor.component'))} <select name="component" required>${current ? '' : '<option value=""></option>'}${options}</select></label>`;
}

/** A node's form: its component, its props by its schema, and its children; nested components in their own. */
function nodeForm(o: ViewFormsOptions, node: { [key: string]: Json }, path: string, names: string[] | null, label: string | null): string {
  const { t, form, state } = o;
  const component = String(node.component);
  const schema = o.components.schemaOf(component);
  const latest = o.components.latestMajor(baseName(component));
  const major = component.includes('@') ? Number(component.split('@')[1]) : latest;
  const newer = latest !== null && major !== null && latest > major ? ` <span class="inspector-tag">${h(t('editor.newer').replace('{component}', `${baseName(component)}@${latest}`))}</span>` : '';
  const head = `<summary>${label ? `${h(label)}: ` : ''}<code>${h(component)}</code>${newer}</summary>
${form('view.component', { state, path }, componentSelect(o, names, component), t('editor.change'))}`;
  if (!schema) return `<details class="editor-node" open>${head}\n<p class="inspector-muted">${h(t('editor.unknownComponent'))}</p></details>`;
  const props = isObject(node.props) ? node.props : {};
  const order = Object.keys(schema.props ?? {}).join(',');
  const rows = Object.entries(schema.props ?? {}).map(([prop, p]) => propForm(o, path, prop, p, props[prop], order));
  // Props the schema does not have, kept as they are; the engine's validation says what is wrong with them.
  const extra = Object.keys(props).filter((p) => !(schema.props ?? {})[p]);
  if (extra.length) rows.push(`<p class="inspector-muted">${h(t('editor.extraProps').replace('{props}', extra.join(', ')))}</p>`);
  let children = '';
  if (schema.children) {
    const allowed = Array.isArray(schema.children.allowed) ? (schema.children.allowed as string[]) : null;
    const list = Array.isArray(node.children) ? node.children : [];
    const items = list.map((child, i) => {
      const childPath = `${path ? `${path}/` : ''}children/${i}`;
      const body = isObject(child) && typeof child.component === 'string' ? nodeForm(o, child, childPath, allowed, `${i + 1}`) : '';
      return `<li>${body}
<div class="editor-row">${form('view.child.move', { state, path: childPath, direction: 'up' }, '', t('editor.up'))}
${form('view.child.move', { state, path: childPath, direction: 'down' }, '', t('editor.down'))}
${form('view.child.delete', { state, path: childPath }, '', t('editor.delete'), 'editor-danger')}</div></li>`;
    });
    children = `<h4>${h(t('editor.children'))}</h4>
<ol class="editor-list">${items.join('\n')}</ol>
${form('view.child.add', { state, path }, componentSelect(o, allowed, undefined), t('editor.addChild'))}`;
  }
  return `<details class="editor-node" open>${head}
<div class="editor-forms">${rows.join('\n')}</div>
${children}
</details>`;
}

function propForm(o: ViewFormsOptions, path: string, prop: string, p: PropSchema, value: Json | undefined, order: string): string {
  const { t, form, state } = o;
  const label = `${prop}${p.required ? ' *' : ''}`;
  const fields = { state, path, prop, order };
  if (p.component) {
    if (isObject(value) && typeof value.component === 'string') {
      return `${nodeForm(o, value, `${path ? `${path}/` : ''}props/${prop}`, [p.component], prop)}
${form('view.nest', { state, path, prop, component: '' }, '', t('editor.removeProp').replace('{prop}', prop), 'editor-danger')}`;
    }
    return form('view.nest', { state, path, prop, component: p.component }, `<span>${h(label)}</span>`, t('editor.addProp').replace('{component}', p.component));
  }
  if (p.type === 'text') return textForm(o, path, prop, label, value, order);
  const current = value === undefined || value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  const options = (values: string[]) =>
    `<select name="value"><option value=""></option>${values.map((v) => `<option value="${h(v)}"${v === current ? ' selected' : ''}>${h(v)}</option>`).join('')}</select>`;
  let control: string;
  let kind = p.type ?? 'string';
  if (p.enum) control = options(p.enum);
  else if (p.type === 'action') control = options(o.events.includes(current) || !current ? o.events : [current, ...o.events]);
  else if (p.type === 'boolean') control = options(['true', 'false']);
  else if (p.type === 'number') control = `<input name="value" type="number" step="any" value="${h(current)}">`;
  else {
    kind = 'string';
    control = `<input name="value" value="${h(current)}">`;
  }
  return form('view.prop', { ...fields, kind }, `<label>${h(label)} ${control}</label>`, t('editor.save'));
}

/** A text prop: its copy key, new or existing, and the key's text in each of the journey's languages. */
function textForm(o: ViewFormsOptions, path: string, prop: string, label: string, value: Json | undefined, order: string): string {
  const { t, form, state } = o;
  const key = isObject(value) && typeof value.key === 'string' ? value.key : '';
  const known = key ? o.catalog.get(key) : undefined;
  const suggestion = `${o.journeyId.toLowerCase().replace(/-/g, '')}.${state}.${prop}`;
  const texts = o.locales
    .map((locale) => {
      const text = known && typeof known.entry[locale] === 'string' ? String(known.entry[locale]) : '';
      return `<label>${h(locale)} <input name="text.${h(locale)}" value="${h(text)}" lang="${h(locale)}" size="40"></label>`;
    })
    .join('');
  const file =
    o.files.length > 1
      ? `<label>${h(t('editor.copyFile'))} <select name="file">${o.files.map((f) => `<option value="${h(f)}"${f === (known?.file ?? o.files[0]) ? ' selected' : ''}>${h(f)}</option>`).join('')}</select></label>`
      : `<input type="hidden" name="file" value="${h(known?.file ?? o.files[0] ?? '')}">`;
  const elsewhere = key ? o.usedElsewhere(key) : [];
  const note = elsewhere.length ? `<p class="inspector-muted">${h(t('editor.usedElsewhere').replace('{places}', elsewhere.join(', ')))}</p>` : '';
  const fields = `${form('view.text', { state, path, prop, order }, `<label>${h(t('editor.copyKey'))} <input name="key" value="${h(key)}" placeholder="${h(suggestion)}" list="atlas-copy-keys" size="32"></label>${texts}${file}`, t('editor.save'))}
${note}`;
  // An optional text the view does not use yet is folded away, to keep the view's form short.
  if (!key && !label.endsWith('*')) return `<details class="editor-text"><summary>${h(label)}</summary>\n${fields}</details>`;
  return `<fieldset class="editor-text"><legend>${h(label)}</legend>\n${fields}</fieldset>`;
}

/** The copy keys to offer in a text prop's key field. */
export function keyList(catalog: Map<string, CatalogEntry>): string {
  return `<datalist id="atlas-copy-keys">${[...catalog.keys()].sort().map((k) => `<option value="${h(k)}"></option>`).join('')}</datalist>`;
}
