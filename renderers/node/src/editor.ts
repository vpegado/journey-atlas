// The journey editor: a mode of the inspector at <basePath>/inspector/journeys/{id}/edit, where a
// person changes a journey in the browser and downloads the changed files. The draft lives in the
// browser; each change is posted here with the draft, applied by draft.ts, checked by the engine,
// and answered with the redrawn editor and the new draft. Nothing here changes a file or the engine.
// See docs/design/Journey editor.md.
import { apply, forDownload, hashText, journeyText, lineDiff, newJourney, OperationRefused, startDraft } from './draft.ts';
import type { ActionProps, DiffLine, Draft, JsonObject, Operation } from './draft.ts';
import { EngineClient } from './engine.ts';
import type { AuthoringOptions, DefinitionTransition, JourneyDefinition, SourceFile } from './engine.ts';
import { catalogOf, Components, keyList, keysIn, viewForms } from './editor-view.ts';
import type { CatalogEntry } from './editor-view.ts';
import { flowChart, kindOf } from './flow.ts';
import type { WebMapping } from './mapping.ts';
import type { MessageKey, Messages } from './messages.ts';
import type { PageKind } from './pages.ts';
import { escapeHtml, renderNode, renderNotice } from './render.ts';
import type { Json, RenderContext } from './render.ts';

export interface EditorOptions {
  engine: EngineClient;
  base: string;
  messages: Messages;
  mapping: WebMapping;
  page: (title: string, locale: string, body: string, kind?: PageKind) => string;
  warn: (text: string) => void;
  /** The inspector's sidebar, with the journey marked. */
  sidebar: (locale: string, id: string) => Promise<string>;
  /** Today, as YYYY-MM-DD, for the history entry. For tests. */
  today?: () => string;
}

/** What the browser posts: the draft, or none to start from the file, what is shown, and an operation. */
export interface EditRequest {
  draft?: Draft | null;
  select?: string;
  op?: Operation | null;
}

/** What the editor answers a post with: the redrawn editor, and the draft to keep. */
export interface EditAnswer {
  html: string;
  draft: Draft;
  select: string;
}

export const EDIT = /^\/inspector\/journeys\/([^/]+)\/edit$/;

/** An id a new journey may have: letters, a dash and digits, such as `J-018`. */
const NEW_ID = /^[A-Z]+-\d+$/;

/** The next free id after the journeys' own, such as `J-018` after `J-017`, or `J-001` when there are none. */
export function nextJourneyId(ids: string[]): string {
  let best: { prefix: string; n: number; width: number } | null = null;
  for (const id of ids) {
    const m = /^([A-Z]+-)(\d+)$/.exec(id);
    if (m && (!best || Number(m[2]) > best.n)) best = { prefix: m[1]!, n: Number(m[2]), width: m[2]!.length };
  }
  const { prefix, n, width } = best ?? { prefix: 'J-', n: 0, width: 3 };
  return `${prefix}${String(n + 1).padStart(width, '0')}`;
}

const h = escapeHtml;
const isObject = (v: Json | undefined): v is { [key: string]: Json } => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Only an operation that needs no engine to reject it: the host implements guards, services and providers. */
const HOST_WORK = /has no implementation in this engine/;

/** The journey file in the definition's form, every transition as an object, for the flow chart. */
export function toDefinition(journey: JsonObject): JourneyDefinition {
  const def = structuredClone(journey) as unknown as JourneyDefinition;
  const asTransition = (t: unknown) => (typeof t === 'string' ? { target: t } : t) as DefinitionTransition;
  def.machine ??= { initial: '', states: {} } as JourneyDefinition['machine'];
  def.machine.states ??= {};
  def.locales ??= [];
  for (const state of Object.values(def.machine.states)) {
    if (state.on) state.on = Object.fromEntries(Object.entries(state.on).map(([e, t]) => [e, asTransition(t)]));
    if (state.always) state.always = state.always.map(asTransition);
    if (state.call) {
      const on = Object.fromEntries(Object.entries(state.call.on ?? {}).map(([o, t]) => [o, asTransition(t)]));
      state.call = { ...state.call, on };
    }
  }
  if (def.machine.anyState) def.machine.anyState = Object.fromEntries(Object.entries(def.machine.anyState).map(([e, t]) => [e, asTransition(t)]));
  return def;
}

/** The state a validation error is about, from its `states.<name>` path, if it names one. */
export const stateOfError = (error: string): string | null => /\bstates\.([A-Za-z0-9_-]+)/.exec(error)?.[1] ?? null;

export function createEditor({ engine, base, messages, mapping, page, warn, sidebar, today = () => new Date().toISOString().slice(0, 10) }: EditorOptions) {
  const root = `${base}/inspector`;
  const enc = encodeURIComponent;
  const editHref = (id: string) => `${root}/journeys/${enc(id)}/edit`;

  /** The props of each component that name an action, from its schema. */
  function actionPropsOf(authoring: AuthoringOptions | null): ActionProps {
    const byName = new Map<string, string[]>();
    for (const c of authoring?.components ?? []) {
      const major = c.version.split('.')[0];
      const props = Object.entries(c.props ?? {}).filter(([, p]) => p.type === 'action').map(([name]) => name);
      byName.set(`${c.component}@${major}`, props);
      byName.set(c.component, props);
    }
    return (component) => byName.get(component) ?? byName.get(component.split('@')[0]!) ?? ['action'];
  }

  const copyEntries = (draft: Draft) => Object.fromEntries(Object.entries(draft.copy).map(([k, c]) => [k, c.entry]));

  /** The context a state's preview uses: its own first example, else the journey's, else none. */
  function contextFor(journey: JsonObject, state: string): { [key: string]: Json } {
    const s = (journey.machine as JsonObject | undefined)?.states as { [k: string]: JsonObject } | undefined;
    const own = s?.[state]?.examples;
    for (const examples of [own, journey.examples]) {
      if (isObject(examples)) {
        const first = Object.values(examples)[0];
        if (isObject(first)) return first;
      }
    }
    return {};
  }

  /** The preview frame of a state of the draft, as srcdoc, or a notice when it has no view or the draft does not validate. */
  async function previewFrame(draft: Draft, state: string, acceptLanguage: string | undefined, locale: string): Promise<string> {
    const t = (key: MessageKey) => messages.text(key, locale);
    const result = await engine.previewDraft(base, { journey: draft.journey, copy: copyEntries(draft), state, context: contextFor(draft.journey, state) }, acceptLanguage);
    if (!result) return '';
    if ('errors' in result) return `<p class="inspector-muted">${h(t('editor.problemsCount').replace('{count}', String(result.errors.length)))}</p>`;
    const { preview } = result;
    if (!preview.view) return `<p class="inspector-muted">${h(t('editor.noPreview'))}</p>`;
    const ctx: RenderContext = { mapping, messages, locale: result.locale, context: preview.context, actions: new Set(Object.keys(preview.actions)), warn };
    // An action in the preview selects the state it leads to, through the editor page's address.
    const targets = Object.fromEntries(Object.entries(preview.actions).map(([event, a]) => [event, `#state=${enc(a.target)}`]));
    const body = `<section id="journey" lang="${h(result.locale)}" data-journey="${h(draft.id)}" data-state="${h(state)}" data-targets="${h(JSON.stringify(targets))}">${renderNode(preview.view, ctx, undefined, ' data-step')}</section>`;
    const doc = page(state, result.locale, body, 'frame');
    return `<iframe class="inspector-frame editor-frame" srcdoc="${h(doc)}" title="${h(t('inspector.previewOf').replace('{state}', state))}"></iframe>`;
  }

  // Small builders for the panel's forms. Every form names its operation; editor.js posts its fields with the draft.
  const option = (value: string, label: string, selected: boolean) => `<option value="${h(value)}"${selected ? ' selected' : ''}>${h(label)}</option>`;
  const select = (name: string, values: string[], current: string | undefined, label: string, blank: string | null = null) =>
    `<label>${h(label)} <select name="${h(name)}">${blank !== null ? option('', blank, !current) : ''}${values.map((v) => option(v, v, v === current)).join('')}</select></label>`;
  const input = (name: string, value: string, label: string, extra = '') =>
    `<label>${h(label)} <input name="${h(name)}" value="${h(value)}"${extra}></label>`;
  const hidden = (fields: Record<string, string>) => Object.entries(fields).map(([k, v]) => `<input type="hidden" name="${h(k)}" value="${h(v)}">`).join('');
  const form = (op: string, fields: Record<string, string>, inner: string, button: string, cls = '') =>
    `<form class="editor-form${cls ? ` ${cls}` : ''}" data-op="${h(op)}">${hidden(fields)}${inner}<button type="submit">${h(button)}</button></form>`;

  /**
   * Example contexts, the journey's or a state's, each as JSON in a text area, with the context keys the
   * journey declares as a reminder; the engine's validation refuses a key it does not declare.
   */
  function examplesSection(examples: Json | undefined, state: string, declared: string[], t: (k: MessageKey) => string): string {
    const area = (json: string) =>
      `<label class="editor-json">${h(t('editor.exampleJson'))} <textarea name="json" rows="${Math.min(12, json.split('\n').length + 1)}" cols="60" spellcheck="false">${h(json)}</textarea></label>`;
    const items = Object.entries(isObject(examples) ? examples : {}).map(([name, context]) =>
      `<li>${form('examples.set', { state, from: name }, `${input('name', name, t('editor.name'), ' required')} ${area(JSON.stringify(context, null, 2))}`, t('editor.save'))}
${form('examples.delete', { state, name }, '', t('editor.delete'), 'editor-danger')}</li>`).join('\n');
    return `<ul class="editor-list">${items}</ul>
${form('examples.set', { state }, `${input('name', '', t('editor.name'), ' required')} ${area('{}')}`, t('editor.newExample'))}
${declared.length ? `<p class="inspector-muted">${h(t('editor.declaredKeys').replace('{keys}', declared.join(', ')))}</p>` : ''}`;
  }

  const declaredKeys = (draft: Draft) => Object.keys(isObject(draft.journey.context) ? draft.journey.context : {});

  function journeyTab(draft: Draft, def: JourneyDefinition, t: (k: MessageKey) => string): string {
    const j = draft.journey;
    const text = (v: Json | undefined) => (typeof v === 'string' ? v : Array.isArray(v) ? v.join(', ') : '');
    const trio = isObject(j.trio) ? j.trio : {};
    const fields: [string, MessageKey, string][] = [
      ['name', 'editor.name', text(j.name)],
      ['goal', 'inspector.goal', text(j.goal)],
      ['persona', 'inspector.persona', text(j.persona)],
      ['tier', 'inspector.tier', text(j.tier)],
      ['lifecycle', 'inspector.lifecycle', text(j.lifecycle)],
      ['channels', 'inspector.channels', text(j.channels)],
      ['locales', 'inspector.locales', text(j.locales)],
      ['trio.owner', 'editor.trio.owner', text(trio.owner)],
      ['trio.ux', 'editor.trio.ux', text(trio.ux)],
      ['trio.engineering', 'editor.trio.engineering', text(trio.engineering)],
    ];
    const record = fields
      .map(([field, key, value]) => form('record.set', { field }, input('value', value, t(key), field === 'channels' || field === 'locales' ? ` aria-description="${h(t('editor.list'))}"` : ''), t('editor.save')))
      .join('\n');
    const names = Object.keys(def.machine.states);
    const stages = (def.stages ?? []).map((s) =>
      `<li><strong>${h(s.id)}</strong>: ${s.states.map((n) => `<a href="#state=${h(enc(n))}">${h(n)}</a>`).join(', ') || h(t('inspector.none'))}
${form('stage.rename', { stage: s.id }, input('to', s.id, t('editor.newName'), ' required'), t('editor.rename'))}
${form('stage.delete', { stage: s.id }, '', t('editor.delete'), 'editor-danger')}</li>`).join('\n');
    const stageIds = (def.stages ?? []).map((s) => s.id);
    const anyState = Object.entries(def.machine.anyState ?? {}).map(([event, tr]) =>
      `<li>${form('anyState.set', { event }, `<code>${h(event)}</code> ${select('target', names, tr.target, t('inspector.leadsTo'))} ${input('after', tr.after ?? '', t('editor.after'))}`, t('editor.save'))}
${form('anyState.delete', { event }, '', t('editor.delete'), 'editor-danger')}</li>`).join('\n');
    const guards = Object.entries(def.machine.guards ?? {}).map(([g, d]) => `<li><code>${h(g)}</code>: ${h(d)}</li>`).join('');
    return `<h2>${h(t('editor.record'))}</h2>
<div class="editor-forms">${record}</div>
<h2>${h(t('editor.stages'))}</h2>
<ul class="editor-list">${stages}</ul>
${form('stage.add', {}, input('stage', '', t('editor.name'), ' required'), t('editor.newStage'))}
<h2>${h(t('inspector.states'))}</h2>
<ul class="editor-list">${names.map((n) => `<li><a href="#state=${h(enc(n))}">${h(n)}</a></li>`).join('')}</ul>
${form('state.add', {}, `${input('name', '', t('editor.name'), ' required')} ${select('kind', ['step', 'decision', 'final'], 'step', t('inspector.kind'))} ${select('stage', stageIds, undefined, t('inspector.stage'), t('inspector.noStage'))} ${input('outcome', '', t('editor.outcome'))}`, t('editor.newState'))}
<h2>${h(t('inspector.anyState'))}</h2>
<ul class="editor-list">${anyState}</ul>
${form('anyState.set', {}, `${input('event', '', t('inspector.event'), ' required')} ${select('target', names, undefined, t('inspector.leadsTo'))} ${input('after', '', t('editor.after'))}`, t('editor.add'))}
<h2>${h(t('editor.guards'))}</h2>
<ul class="editor-list">${guards}</ul>
${form('guard.declare', {}, `${input('guard', '', t('inspector.guard'), ' required')} ${input('description', '', t('editor.description'), ' required')}`, t('editor.declareGuard'))}
<h2>${h(t('inspector.examples'))}</h2>
${examplesSection(j.examples, '', declaredKeys(draft), t)}`;
  }

  /** What a state's view forms need besides the draft: the schemas, the copy, and where else keys are used. */
  interface ViewContext {
    components: Components;
    catalog: Map<string, CatalogEntry>;
    files: string[];
    usedElsewhere: (key: string) => string[];
    warnings: ReleaseWarning[];
  }

  function stateTab(draft: Draft, def: JourneyDefinition, name: string | null, authoring: AuthoringOptions | null, vc: ViewContext, t: (k: MessageKey) => string): string {
    const s = name ? def.machine.states[name] : undefined;
    if (!name || !s) return `<p>${h(t('editor.pickState'))}</p>`;
    const names = Object.keys(def.machine.states);
    const guards = [...new Set([...Object.keys(def.machine.guards ?? {}), ...(authoring?.guards ?? [])])].sort();
    const services = authoring?.services ?? [];
    const stageIds = (def.stages ?? []).map((st) => st.id);
    const stage = def.stages?.find((st) => st.states.includes(name))?.id;
    const kind = kindOf(s);
    const head = `<h2>${h(name)} <span class="inspector-tag">${h(t(`inspector.${kind}`))}</span>${def.machine.initial === name ? ` <span class="inspector-tag">${h(t('inspector.initial'))}</span>` : ''}</h2>
<div class="editor-forms">
${form('state.rename', { state: name }, input('to', name, t('editor.newName'), ' required'), t('editor.rename'))}
${form('state.stage', { state: name }, select('stage', stageIds, stage, t('inspector.stage'), t('inspector.noStage')), t('editor.save'))}
<div class="editor-row">
${form('state.move', { state: name, direction: 'up' }, '', t('editor.up'))}
${form('state.move', { state: name, direction: 'down' }, '', t('editor.down'))}
${def.machine.initial === name ? '' : form('state.initial', { state: name }, '', t('editor.makeInitial'))}
${form('state.delete', { state: name }, '', t('editor.delete'), 'editor-danger')}
</div>
</div>`;
    const locales = Array.isArray(draft.journey.locales) ? (draft.journey.locales as string[]) : ['en'];
    const warnings = vc.warnings.filter((w) => w.state === name).map((w) => `<li>${h(warningText(w, t))}</li>`).join('');
    const view = `<h3>${h(t('editor.view'))}</h3>
${warnings ? `<ul class="editor-problems">${warnings}</ul>` : ''}
${viewForms({ journeyId: draft.id, state: name, view: s.view as Json | undefined, components: vc.components, events: Object.keys(s.on ?? {}), catalog: vc.catalog, files: vc.files, locales, usedElsewhere: vc.usedElsewhere, t, form })}
${keyList(vc.catalog)}
<h3>${h(t('editor.stateExamples'))}</h3>
${examplesSection((draft.journey.machine as JsonObject & { states: { [k: string]: JsonObject } }).states[name]?.examples, name, declaredKeys(draft), t)}`;
    if (kind === 'final') {
      return `${head}\n${form('state.outcome', { state: name }, input('outcome', s.outcome ?? '', t('editor.outcome'), ' required'), t('editor.save'))}\n${view}`;
    }
    const transitionFields = (tr: Partial<DefinitionTransition>) =>
      `${select('target', names, tr.target, t('inspector.leadsTo'))} ${select('guard', guards, tr.guard ?? undefined, t('inspector.guard'), t('inspector.none'))}`;
    if (kind === 'decision') {
      const branches = (s.always ?? []).map((tr, i) =>
        `<li>${form('branch.set', { state: name, index: String(i) }, transitionFields(tr), t('editor.save'))}
${form('branch.move', { state: name, index: String(i), direction: 'up' }, '', t('editor.up'))}
${form('branch.move', { state: name, index: String(i), direction: 'down' }, '', t('editor.down'))}
${form('branch.delete', { state: name, index: String(i) }, '', t('editor.delete'), 'editor-danger')}</li>`).join('\n');
      return `${head}
<h3>${h(t('editor.branches'))}</h3>
<ol class="editor-list">${branches}</ol>
${form('branch.set', { state: name, index: '' }, transitionFields({}), t('editor.newBranch'))}`;
    }
    // A call is edited in the file: what it may map depends on the journey it calls.
    if (s.call) {
      const outcomes = Object.entries(s.call.on).map(([outcome, tr]) => `<li><code>${h(outcome)}</code>: ${h(tr.target)}</li>`).join('');
      return `${head}
<h3>${h(t('inspector.call'))}</h3>
<p>${h(t('inspector.calls'))} ${h(s.call.journey)}</p>
<ul class="editor-list">${outcomes}<li>${h(t('inspector.onError'))}: ${h(s.call.onError)}</li></ul>`;
    }
    const fields = (event: string, tr: Partial<DefinitionTransition>) =>
      `${input('event', event, t('inspector.event'), ' required')} ${transitionFields(tr)} ${select('invoke', services, tr.invoke ?? undefined, t('inspector.invoke'), t('inspector.none'))} ` +
      `${select('onError', names, tr.onError ?? undefined, t('inspector.onError'), t('inspector.none'))} ` +
      `<label><input type="checkbox" name="checkRequired" value="true"${tr.checkRequired === false ? '' : ' checked'}> ${h(t('inspector.checkRequired'))}</label>`;
    const events = Object.entries(s.on ?? {}).map(([event, tr]) =>
      `<li>${form('transition.set', { state: name, from: event }, fields(event, tr), t('editor.save'))}
${form('transition.delete', { state: name, event }, '', t('editor.delete'), 'editor-danger')}</li>`).join('\n');
    return `${head}
<h3>${h(t('inspector.waysOut'))}</h3>
<ul class="editor-list">${events}</ul>
${form('transition.set', { state: name }, fields('', {}), t('editor.newEvent'))}
${view}`;
  }

  /** A step the oldest supported app on a platform would get as a fallback, and what it lacks. */
  interface ReleaseWarning {
    platform: string;
    state: string;
    components: string[];
  }

  const warningText = (w: ReleaseWarning, t: (k: MessageKey) => string) =>
    t('editor.releaseWarning').replace('{platform}', w.platform).replace('{state}', w.state).replace('{components}', w.components.join(', '));

  /**
   * The release-order warnings for some states of a draft: each step the oldest supported app on a
   * platform the journey is offered on would get as a fallback, unless it is accepted. The engine
   * draws each for that app's components, as the hosts' validation does.
   */
  async function releaseWarnings(draft: Draft, states: string[], authoring: AuthoringOptions | null): Promise<ReleaseWarning[]> {
    const supported = authoring?.supported;
    if (!supported) return [];
    const channels = Array.isArray(draft.journey.channels) ? (draft.journey.channels as string[]) : [];
    const def = toDefinition(draft.journey);
    const checks: Promise<ReleaseWarning | null>[] = [];
    for (const [platform, app] of Object.entries(supported.platforms)) {
      if (!channels.includes(platform)) continue;
      for (const state of states) {
        if (!def.machine.states[state]?.view || supported.accepted?.[`${draft.id}.${state}`]) continue;
        checks.push(
          engine
            .previewDraft(base, { journey: draft.journey, copy: copyEntries(draft), state, context: contextFor(draft.journey, state) }, undefined, app.components.join(', '))
            .then((r) => (r && 'preview' in r && r.preview.fallback ? { platform, state, components: r.preview.fallback.components } : null))
            .catch(() => null),
        );
      }
    }
    return (await Promise.all(checks)).filter((w): w is ReleaseWarning => w !== null);
  }

  /** Where else each copy key is used: other states of the draft, and the engine's other journeys. */
  async function usagesOf(draft: Draft, state: string, acceptLanguage: string | undefined): Promise<(key: string) => string[]> {
    const own = keysIn(draft.journey);
    const others = new Map<string, string[]>();
    try {
      const journeys = (await engine.journeys(base, acceptLanguage)).filter((j) => j.id !== draft.id);
      const sources = await Promise.all(journeys.map((j) => engine.source(base, j.id)));
      sources.forEach((src, i) => {
        if (!src) return;
        for (const [key, states] of keysIn(JSON.parse(src.text) as JsonObject)) {
          others.set(key, [...(others.get(key) ?? []), ...states.map((s) => `${journeys[i]!.id} ${s}`)]);
        }
      });
    } catch {
      // Without the other journeys, the note lists this journey's states only.
    }
    return (key) => [...(own.get(key) ?? []).filter((s) => s !== state), ...(others.get(key) ?? [])];
  }

  function problemsTab(errors: string[], t: (k: MessageKey) => string, warnings: ReleaseWarning[] = []): string {
    const list = errors.length
      ? `<ul class="editor-problems">${errors.map((e) => {
          const state = stateOfError(e);
          return `<li>${h(e)}${state ? ` <a href="#state=${h(enc(state))}">${h(state)}</a>` : ''}</li>`;
        }).join('')}</ul>`
      : `<p class="editor-valid">${h(t('editor.valid'))}</p>`;
    if (!warnings.length) return list;
    return `${list}
<h3>${h(t('editor.releaseOrder'))}</h3>
<p>${h(t('editor.releaseOrderNote'))}</p>
<ul class="editor-problems">${warnings.map((w) => `<li>${h(warningText(w, t))} <a href="#state=${h(enc(w.state))}">${h(w.state)}</a></li>`).join('')}</ul>`;
  }

  function diffHtml(before: string, after: string): string {
    const lines = lineDiff(before, after);
    return `<pre class="editor-diff"><code>${lines
      .map((l: DiffLine | null) => (l === null ? '<span class="editor-diff-gap">…</span>' : `<span data-diff="${l.kind === '+' ? 'add' : l.kind === '-' ? 'remove' : 'keep'}">${h(`${l.kind} ${l.text}`)}</span>`))
      .join('')}</code></pre>`;
  }

  /** The Download tab: a form for the history entry, then the files with their diffs, once asked for. */
  function downloadTab(draft: Draft, source: SourceFile, copySources: SourceFile[], errors: string[], warnings: ReleaseWarning[], prepared: { author: string; reason: string } | null, t: (k: MessageKey) => string): string {
    const blocking = errors.filter((e) => !HOST_WORK.test(e));
    const hostWork = errors.filter((e) => HOST_WORK.test(e));
    if (blocking.length) return `<p>${h(t('editor.blocked'))}</p>\n${problemsTab(blocking, t)}`;
    const changed = journeyText(draft) !== source.text || Object.keys(draft.copy).length > 0;
    if (!changed) return `<p>${h(t('editor.noChanges'))}</p>`;
    const ask = form('download', {}, `${input('author', prepared?.author ?? '', t('editor.author'), ' required')} ${input('reason', prepared?.reason ?? '', t('editor.reason'), ' required size="60"')}`, t('editor.prepare'));
    const work = (hostWork.length ? `<p>${h(t('editor.hostWork'))}</p>\n${problemsTab(hostWork, t)}` : '') +
      (warnings.length ? `\n<p>${h(t('editor.releaseOrderNote'))}</p>\n<ul class="editor-problems">${warnings.map((w) => `<li>${h(warningText(w, t))}</li>`).join('')}</ul>` : '');
    if (!prepared) return `${work}\n${ask}`;
    const journey = forDownload(draft.journey, { ...prepared, date: today() });
    const files: { path: string; before: string; after: string }[] = [{ path: source.path, before: source.text, after: journeyText({ ...draft, journey }) }];
    for (const file of copySources) {
      const entries = Object.entries(draft.copy).filter(([, c]) => c.file === file.path);
      if (!entries.length) continue;
      const catalog = JSON.parse(file.text) as JsonObject;
      for (const [key, c] of entries) catalog[key] = c.entry;
      // A new key goes at the end of its file; a changed one stays where it is.
      files.push({ path: file.path, before: file.text, after: journeyText({ ...draft, journey: catalog }) });
    }
    const links = files.map((f) => {
      const name = f.path.split('/').at(-1)!;
      return `<li><a class="editor-download" download="${h(name)}" href="data:application/json;charset=utf-8,${h(enc(f.after))}">${h(name)}</a> → <code>${h(f.path)}</code>
${diffHtml(f.before, f.after)}</li>`;
    });
    return `${work}
${ask}
<p>${h(t('editor.version').replace('{version}', String(journey.version)))}</p>
<p>${h(t('editor.whereFiles'))}</p>
<ul class="editor-files">${links.join('\n')}</ul>
<p>${h(t('editor.thenRun'))}</p>`;
  }

  /** The editor's workspace for a draft: the chart and preview, and the panel's tabs. */
  async function workspace(draft: Draft, select: string, acceptLanguage: string | undefined, locale: string, opts: { notice?: { tone: 'info' | 'critical'; text: string }; prepared?: { author: string; reason: string } | null } = {}): Promise<string> {
    const t = (key: MessageKey) => messages.text(key, locale);
    const [found, copySources, authoring, errors] = await Promise.all([
      sourceOf(draft.id, acceptLanguage),
      engine.copySource(base),
      engine.authoring(base),
      engine.validateDraft(base, draft.journey, copyEntries(draft)),
    ]);
    const source = found?.source ?? null;
    const def = toDefinition(draft.journey);
    const state = select.startsWith('state=') ? decodeURIComponent(select.slice(6)) : null;
    const shownState = state && def.machine.states[state] ? state : null;
    const tab = shownState ? 'state' : select === 'problems' || select === 'download' ? select : 'journey';
    const components = new Components(authoring?.components ?? []);
    const withViews = Object.keys(def.machine.states).filter((n) => def.machine.states[n]?.view);
    const [warnings, usedElsewhere] = await Promise.all([
      errors.length ? Promise.resolve([]) : releaseWarnings(draft, tab === 'state' ? [shownState!] : tab === 'journey' ? [] : withViews, authoring),
      tab === 'state' ? usagesOf(draft, shownState!, acceptLanguage) : Promise.resolve(() => []),
    ]);
    const vc: ViewContext = { components, catalog: catalogOf(copySources ?? [], draft.copy), files: (copySources ?? []).map((f) => f.path), usedElsewhere, warnings };
    let chart: string;
    try {
      chart = flowChart(def, {
        href: (s) => `#state=${enc(s)}`,
        title: t('inspector.flowTitle').replace('{journey}', def.name ?? def.id),
        description: t('inspector.flowDescription'),
        words: { otherwise: t('inspector.otherwise'), onError: t('inspector.onError').toLowerCase(), onLoadError: t('inspector.onLoadError') },
      });
    } catch {
      chart = '';
    }
    const changedOnServer = source && draft.base !== hashText(source.text);
    const banner = changedOnServer
      ? `<div class="editor-banner" role="alert"><p>${h(t('editor.changed'))}</p><button type="button" data-editor="keep">${h(t('editor.keep'))}</button> <button type="button" data-editor="restart">${h(t('editor.restart'))}</button> <button type="button" data-editor="save-draft">${h(t('editor.saveDraft'))}</button></div>`
      : '';
    const ctx: RenderContext = { mapping: {}, messages, locale, context: {}, actions: new Set() };
    const notice = opts.notice ? renderNotice(opts.notice.tone, opts.notice.text, ctx) : '';
    const tabs: [string, string, string][] = [
      ['journey', t('editor.journeyTab'), journeyTab(draft, def, t)],
      ['state', t('editor.stateTab'), stateTab(draft, def, shownState, authoring, vc, t)],
      ['problems', `${t('editor.problems')} (${errors.length})`, problemsTab(errors, t, tab === 'problems' ? warnings : [])],
      ['download', t('editor.download'), source ? downloadTab(draft, source, copySources ?? [], errors, tab === 'download' ? warnings : [], opts.prepared ?? null, t) : ''],
    ];
    const tabList = tabs.map(([key, label]) => `<a href="#${key === 'state' && shownState ? `state=${h(enc(shownState))}` : key}" role="tab" aria-selected="${key === tab}">${h(label)}</a>`).join('');
    const preview = shownState ? await previewFrame(draft, shownState, acceptLanguage, locale) : '';
    return `${banner}${notice}
<div class="editor-canvas">
<figure class="inspector-flow">${chart}</figure>
${preview ? `<div class="editor-preview"><h2>${h(t('editor.preview'))}</h2>${preview}</div>` : ''}
</div>
<div class="editor-panel">
<nav class="editor-tabs" role="tablist">${tabList}</nav>
${tabs.map(([key, , content]) => `<section class="editor-tab" data-tab="${key}"${key === tab ? '' : ' hidden'}>\n${content}\n</section>`).join('\n')}
</div>`;
  }

  /**
   * A journey's file, or, for an id the engine does not have, an empty one where a new journey's file
   * goes: beside the others, which also give its `$schema`. Null when the engine offers no editing.
   */
  async function sourceOf(id: string, acceptLanguage: string | undefined): Promise<{ source: SourceFile; template: JsonObject | null } | null> {
    const source = await engine.source(base, id);
    if (source) return { source, template: null };
    if (!NEW_ID.test(id) || !(await engine.authoring(base))) return null;
    const others = await engine.journeys(base, acceptLanguage).catch(() => []);
    const sample = others[0] ? await engine.source(base, others[0].id) : null;
    const dir = sample?.path.includes('/') ? sample.path.slice(0, sample.path.lastIndexOf('/')) : 'journeys';
    let schema: string | null = null;
    try {
      const parsed = sample ? (JSON.parse(sample.text) as JsonObject) : {};
      schema = typeof parsed.$schema === 'string' ? parsed.$schema : null;
    } catch {
      schema = null;
    }
    return { source: { path: `${dir}/${id}.json`, text: '' }, template: newJourney({ id, name: id, schema }) };
  }

  /** A draft from a journey's file, or from the template for a new one. */
  const draftFrom = ({ source, template }: { source: SourceFile; template: JsonObject | null }): Draft =>
    template ? { id: String(template.id), path: source.path, base: hashText(''), journey: template, copy: {} } : startDraft(source.path, source.text);

  /** `…/edit`: the editor's page, started from the journey's file; editor.js swaps in a stored draft. */
  async function editPage(id: string, locale: string, acceptLanguage: string | undefined): Promise<{ status: number; html: string }> {
    const t = (key: MessageKey) => messages.text(key, locale);
    const found = await sourceOf(id, acceptLanguage);
    const source = found?.source;
    const nav = await sidebar(locale, id);
    const shell = (title: string, main: string) =>
      page(title, locale, `<div class="atlas-inspector inspector-shell">\n${nav}<main class="inspector-main" data-layout="editor">\n${main}\n</main>\n</div>`, 'editor');
    if (!source) {
      const ctx: RenderContext = { mapping: {}, messages, locale, context: {}, actions: new Set() };
      return { status: 404, html: shell(t('editor.edit'), `<h1>${h(t('editor.edit'))}</h1>\n${renderNotice('critical', t('editor.off'), ctx)}`) };
    }
    const draft = draftFrom(found!);
    const name = typeof draft.journey.name === 'string' ? draft.journey.name : id;
    const main = `<div class="inspector-toolbar">
<div class="inspector-heading"><h1>${h(t('editor.editing').replace('{journey}', name))} <span class="journey-id">${h(id)}</span></h1>
<p class="inspector-facts">${h(t('editor.draftNote'))}</p>${found!.template ? `\n<p class="inspector-facts">${h(t('editor.newJourneyNote'))}</p>` : ''}</div>
<div class="editor-actions"><button type="button" data-editor="save-draft">${h(t('editor.saveDraft'))}</button> <label class="editor-open">${h(t('editor.openDraft'))} <input type="file" accept="application/json,.json" data-editor="open-draft"></label> <button type="button" data-editor="restart" class="editor-danger">${h(t('editor.discard'))}</button></div>
</div>
<div id="atlas-editor" class="editor-workspace" data-endpoint="${h(editHref(id))}" data-journey="${h(id)}" data-base="${h(draft.base)}">
${await workspace(draft, 'journey', acceptLanguage, locale)}
</div>
<script type="application/json" id="atlas-draft">${JSON.stringify(draft).replace(/</g, '\\u003c')}</script>`;
    return { status: 200, html: shell(`${t('editor.edit')}: ${name}`, main) };
  }

  /** A post to `…/edit`: applies the operation to the draft, if any, and redraws. */
  async function editPost(id: string, request: EditRequest, locale: string, acceptLanguage: string | undefined): Promise<{ status: number; answer: EditAnswer } | null> {
    const found = await sourceOf(id, acceptLanguage);
    if (!found) return null;
    const { source } = found;
    let draft = request.draft && request.draft.id === id && isObject(request.draft.journey as Json) ? request.draft : draftFrom(found);
    let select = request.select || 'journey';
    let notice: { tone: 'info' | 'critical'; text: string } | undefined;
    let prepared: { author: string; reason: string } | null = null;
    const op = request.op;
    if (op?.op === 'rebase') draft = { ...draft, base: hashText(source.text) };
    else if (op?.op === 'download') {
      prepared = { author: op.author?.trim() ?? '', reason: op.reason?.trim() ?? '' };
      if (!prepared.author || !prepared.reason) prepared = null;
      select = 'download';
    } else if (op) {
      try {
        const authoring = await engine.authoring(base);
        const components = new Components(authoring?.components ?? []);
        if (op.op === 'view.text') {
          draft = await withText(draft, op, components);
        } else {
          const result = apply(draft.journey, op, actionPropsOf(authoring), components.shapeOf);
          draft = { ...draft, journey: result.journey };
          if (result.notes.length) notice = { tone: 'info', text: result.notes.join('. ') };
        }
        // Follow a renamed or new state; leave a deleted one.
        if (op.op === 'state.rename' && op.to) select = `state=${enc(op.to.trim())}`;
        if (op.op === 'state.add' && op.name) select = `state=${enc(op.name.trim())}`;
        if (op.op === 'state.delete') select = 'journey';
      } catch (e) {
        if (!(e instanceof OperationRefused)) throw e;
        notice = { tone: 'critical', text: e.message };
      }
    }
    const html = await workspace(draft, select, acceptLanguage, locale, { ...(notice ? { notice } : {}), prepared });
    return { status: 200, answer: { html, draft, select } };
  }

  /**
   * `view.text`: points a text prop at a copy key, and gives the key the text typed for each language.
   * A key the catalog has keeps its file and anything not typed here, such as channel variants; text
   * left empty is removed, which the engine's validation reports for a language the journey needs.
   */
  async function withText(draft: Draft, op: Operation, components: Components): Promise<Draft> {
    const key = op.key?.trim() ?? '';
    const journey = apply(draft.journey, { op: 'view.prop', state: op.state, path: op.path, prop: op.prop, order: op.order, kind: 'text', value: key }, undefined, components.shapeOf).journey;
    if (!key) return { ...draft, journey };
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(key)) throw new OperationRefused(`A copy key is letters, digits, dots, dashes and underscores, not "${key}"`);
    const sources = (await engine.copySource(base)) ?? [];
    const known = catalogOf(sources, draft.copy).get(key);
    const texts = Object.entries(op).filter(([field]) => field.startsWith('text.')).map(([field, text]) => [field.slice(5), text?.trim() ?? ''] as const);
    const entry: JsonObject = { ...(known?.entry ?? {}) };
    for (const [locale, text] of texts) {
      if (text) entry[locale] = text;
      else delete entry[locale];
    }
    const unchanged = known && JSON.stringify(entry) === JSON.stringify(known.entry);
    if (unchanged) return { ...draft, journey };
    const file = known?.file ?? (sources.some((f) => f.path === op.file) ? op.file! : sources[0]?.path ?? 'copy/catalog.json');
    return { ...draft, journey, copy: { ...draft.copy, [key]: { file, entry } } };
  }

  return { editPage, editPost };
}
