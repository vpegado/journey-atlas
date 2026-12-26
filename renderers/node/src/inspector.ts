// The journey inspector: pages under <basePath>/inspector/ that show every journey, its states,
// and how the host's design system draws each one, from the engine's definition and preview
// endpoints (see "Inspector" in engines/README.md). It reads only; nothing here starts an instance.
import { EngineClient } from './engine.ts';
import type { DefinitionState, DefinitionTransition, DefinitionView, JourneyDefinition as Definition, Preview, VersionHealth } from './engine.ts';
import type { WebMapping } from './mapping.ts';
import type { MessageKey, Messages } from './messages.ts';
import type { PageKind } from './pages.ts';
import { nextJourneyId } from './editor.ts';
import { flowChart, kindOf } from './flow.ts';
import { escapeHtml, renderNode, renderNotice } from './render.ts';
import type { Json, RenderContext, ViewNode } from './render.ts';

export interface InspectorOptions {
  engine: EngineClient;
  /** The base path, without a trailing slash; the inspector is at `<base>/inspector/`. */
  base: string;
  messages: Messages;
  mapping: WebMapping;
  page: (title: string, locale: string, body: string, kind?: PageKind) => string;
  warn: (text: string) => void;
  /** Whether a journey's page links to the journey editor. Default false. */
  editor?: boolean;
}

/** A page to send: its status and HTML. */
export interface InspectorPage {
  status: number;
  html: string;
}

/** A journey's definition, and the version its address asks for: undefined for the current one. */
type JourneyDefinition = Definition & { asked?: number | undefined };
/** What a link to a journey needs to know of it. */
type JourneyRef = { id: string; asked?: number | undefined };

/** What a state page shows, from its query: the preview's language, example and width. */
interface Choice {
  /** One of the journey's locales, or undefined to let the engine pick from Accept-Language. */
  locale: string | undefined;
  /** An example's name, null for an empty context, or undefined for the state's first. */
  example: string | null | undefined;
  width: 'narrow' | 'wide';
}

const JOURNEY = /^\/inspector\/journeys\/([^/]+)$/;
const STATE = /^\/inspector\/journeys\/([^/]+)\/states\/([^/]+)$/;
const FRAME = /^\/inspector\/journeys\/([^/]+)\/states\/([^/]+)\/frame$/;

const h = escapeHtml;
const isObject = (v: Json | undefined): v is { [key: string]: Json } => typeof v === 'object' && v !== null && !Array.isArray(v);
const isTextRef = (v: Json | undefined): v is { key: string } => isObject(v) && typeof v.key === 'string' && v.component === undefined;
const componentOf = (view: DefinitionView | ViewNode | null | undefined) => view?.component.split('@')[0] ?? null;
const loads = (state: DefinitionState) => (state.load === undefined ? [] : Array.isArray(state.load) ? state.load : [state.load]);

/** The states of a journey in a stable order: by stage, then any the stages leave out, in the definition's order. */
function stateGroups(def: JourneyDefinition): { stage: string | null; states: string[] }[] {
  const all = Object.keys(def.machine.states);
  const staged = new Set<string>();
  const groups = (def.stages ?? []).map((s) => {
    const states = s.states.filter((name) => all.includes(name) && !staged.has(name));
    for (const name of states) staged.add(name);
    return { stage: s.id, states };
  });
  const rest = all.filter((name) => !staged.has(name));
  return rest.length ? [...groups, { stage: null, states: rest }] : groups;
}

/** Every state a state can lead to, in order, without repeats. */
function targetsOf(state: DefinitionState): string[] {
  const out = new Set<string>();
  for (const t of [...Object.values(state.on ?? {}), ...(state.always ?? [])]) {
    out.add(t.target);
    if (t.onError) out.add(t.onError);
  }
  if (state.onLoadError) out.add(state.onLoadError);
  if (state.call) for (const target of [...Object.values(state.call.on).map((tr) => tr.target), state.call.onError]) out.add(target);
  return [...out];
}

/**
 * The copy keys a view uses, each with its text in one locale. The definition's view has the
 * keys and the preview's the texts, in the same places, so the two are walked together.
 */
function collectCopy(raw: DefinitionView, resolved: ViewNode | null | undefined, locale: string, table: Map<string, Map<string, string>>): void {
  for (const [prop, value] of Object.entries(raw.props ?? {})) {
    const shown = resolved?.props?.[prop];
    if (isTextRef(value)) {
      if (!table.has(value.key)) table.set(value.key, new Map());
      if (typeof shown === 'string') table.get(value.key)!.set(locale, shown);
    } else if (isObject(value) && typeof value.component === 'string') {
      collectCopy(value as unknown as DefinitionView, isObject(shown) ? (shown as unknown as ViewNode) : null, locale, table);
    }
  }
  (raw.children ?? []).forEach((child, i) => collectCopy(child, resolved?.children?.[i], locale, table));
}

export function createInspector({ engine, base, messages, mapping, page, warn, editor = false }: InspectorOptions) {
  const root = `${base}/inspector`;
  const enc = encodeURIComponent;
  const pathOf = (id: string) => `${root}/journeys/${enc(id)}`;
  const journeyHref = ({ id, asked }: JourneyRef) => `${pathOf(id)}${asked === undefined ? '' : `?version=${asked}`}`;
  const query = ({ asked }: JourneyRef, choice?: Choice) => {
    const q = new URLSearchParams();
    if (asked !== undefined) q.set('version', String(asked));
    if (!choice) return q.toString();
    if (choice.locale) q.set('locale', choice.locale);
    if (choice.example !== undefined) q.set('example', choice.example ?? '');
    if (choice.width !== 'narrow') q.set('width', choice.width);
    return q.toString();
  };
  const stateHref = (of: JourneyRef, state: string, choice?: Choice) => {
    const href = `${pathOf(of.id)}/states/${enc(state)}`;
    const q = query(of, choice);
    return q ? `${href}?${q}` : href;
  };

  const ok = (html: string): InspectorPage => ({ status: 200, html });
  /** An inspector page: the sidebar, when there is one, beside the page's own content. */
  const shell = (title: string, locale: string, main: string, nav = '', layout: 'document' | 'canvas' = 'document') =>
    page(title, locale, `<div class="atlas-inspector inspector-shell"${nav ? '' : ' data-plain'}>
${nav}<main class="inspector-main" data-layout="${layout}">
${main}
</main>
</div>`, 'inspector');

  const notice = (key: MessageKey, locale: string, status: number): InspectorPage => {
    const ctx: RenderContext = { mapping: {}, messages, locale, context: {}, actions: new Set() };
    const text = messages.text(key, locale);
    return { status, html: shell(text, locale, `<h1>${h(messages.text('inspector.title', locale))}</h1>\n${renderNotice('critical', text, ctx)}`) };
  };

  /** A link to a state, or its name alone when the journey has no such state. */
  function stateLink(def: JourneyDefinition, name: string, choice?: Choice): string {
    return def.machine.states[name] ? `<a href="${h(stateHref(def, name, choice && carry(def, name, choice)))}">${h(name)}</a>` : h(name);
  }

  /** The examples a state's preview can use: its own first, then the journey's. Their names never overlap. */
  const examplesOf = (def: JourneyDefinition, state: string): Record<string, { [key: string]: Json }> => ({
    ...(def.machine.states[state]?.examples ?? {}),
    ...(def.examples ?? {}),
  });

  /** The choice for a link to another state: a state's own example does not apply there, so that state's first is taken instead. */
  function carry(def: JourneyDefinition, target: string, choice: Choice): Choice {
    return typeof choice.example === 'string' && !(choice.example in examplesOf(def, target)) ? { ...choice, example: undefined } : choice;
  }

  /** The journey's examples, then each state's own after the state's name. */
  function examplesRecord(def: JourneyDefinition, t: (key: MessageKey) => string): string {
    const names = (examples: object | undefined) => Object.keys(examples ?? {}).map((e) => `<code>${h(e)}</code>`).join(', ');
    const own = Object.entries(def.machine.states)
      .filter(([, s]) => Object.keys(s.examples ?? {}).length)
      .map(([state, s]) => `${stateLink(def, state)}: ${names(s.examples)}`);
    return [names(def.examples) || h(t('inspector.none')), ...own].join('; ');
  }

  /** Every journey the engine has, with its current definition, or null for one it does not give. */
  async function catalog(): Promise<{ journeys: { id: string; name: string; version: number; candidate?: number | null }[]; defs: (JourneyDefinition | null)[] }> {
    const journeys = await engine.journeys(base, undefined);
    return { journeys, defs: await Promise.all(journeys.map((j) => engine.definition(base, j.id))) };
  }

  /**
   * The sidebar: every journey, its overview and its states by stage, the page shown marked as current.
   * Links to states keep the preview's language and width, but not its example, which belongs to a journey.
   */
  function sidebar(cat: Awaited<ReturnType<typeof catalog>>, locale: string, current: { id?: string; state?: string; choice?: Choice; def?: JourneyDefinition } = {}): string {
    const t = (key: MessageKey) => messages.text(key, locale);
    const here = (yes: boolean) => (yes ? ' aria-current="page"' : '');
    const keep: Choice | undefined = current.choice && { locale: current.choice.locale, example: undefined, width: current.choice.width };
    const journeys = cat.journeys.map((j, i) => {
      const open = current.id === j.id;
      // The journey shown has the states of the version shown.
      const def = (open && current.def) || cat.defs[i];
      const of: JourneyRef = (open && current.def) || j;
      const groups = def
        ? stateGroups(def).map(({ stage, states }) => {
            const links = states
              .map((name) => `<li><a href="${h(stateHref({ id: j.id, asked: of.asked }, name, keep))}" data-kind="${kindOf(def.machine.states[name]!)}"${here(open && current.state === name)}>${h(name)}</a></li>`)
              .join('');
            if (stage === null && !def.stages?.length) return links;
            return `<li class="inspector-tree-stage"><span>${h(stage ?? t('inspector.noStage'))}</span><ul>${links}</ul></li>`;
          })
        : [];
      return `<li><details${open ? ' open' : ''}><summary>${h(j.name)} <span class="journey-id">${h(j.id)}</span></summary><ul>` +
        `<li><a href="${h(journeyHref({ id: j.id, asked: of.asked }))}" data-kind="overview"${here(open && current.state === undefined)}>${h(t('inspector.overview'))}</a></li>` +
        `${groups.join('')}</ul></details></li>`;
    });
    return `<nav class="inspector-sidebar" aria-label="${h(t('inspector.journeys'))}">
<a class="inspector-brand" href="${h(`${root}/`)}"${here(current.id === undefined)}>${h(t('inspector.title'))}</a>
<div class="inspector-search" hidden><input type="search" placeholder="${h(t('inspector.find'))}" aria-label="${h(t('inspector.find'))}" aria-keyshortcuts="/"></div>
<ul class="inspector-tree">
${journeys.join('\n')}
</ul>
<p class="inspector-no-match" hidden>${h(t('inspector.noMatch'))}</p>
<label class="inspector-theme" hidden>${h(t('inspector.theme'))} <select>
<option value="">${h(t('inspector.theme.system'))}</option>
<option value="light">${h(t('inspector.theme.light'))}</option>
<option value="dark">${h(t('inspector.theme.dark'))}</option>
</select></label>
</nav>`;
  }

  const shareText = ({ share, since }: VersionHealth, locale: string) =>
    since ? messages.text('inspector.share', locale).replace('{share}', String(share)).replace('{date}', since.slice(0, 10)) : messages.text('inspector.notReleased', locale);

  /** A journey's current version and its candidate side by side, as health measures them. */
  function comparison(def: JourneyDefinition, release: VersionHealth, locale: string): string {
    const t = (key: MessageKey) => messages.text(key, locale);
    const rating = (status: string) => `<span class="inspector-rating" data-rating="${h(status)}">${h(status)}</span>`;
    const heads = release.versions.map((v) =>
      `<th scope="col"><a href="${h(journeyHref({ id: def.id, asked: v.version === release.candidate ? v.version : undefined }))}">${h(t(v.version === release.candidate ? 'inspector.candidate' : 'inspector.current'))} ${v.version}</a></th>`);
    const cells = (d: VersionHealth['versions'][number]['dimensions'][number] | undefined) =>
      d
        ? `<td>${d.value === null ? '' : `${Number.isInteger(d.value) ? d.value : d.value.toFixed(2)} `}${rating(d.status)}` +
          `${Object.keys(d.counts).length ? `<br><span class="inspector-muted">${h(Object.entries(d.counts).map(([k, v]) => `${k} ${v}`).join(', '))}</span>` : ''}</td>`
        : '<td></td>';
    const rows = (release.versions[0]?.dimensions ?? []).map(({ dimension }) =>
      `<tr><th scope="row">${h(dimension)}</th>${release.versions.map((v) => cells(v.dimensions.find((d) => d.dimension === dimension))).join('')}</tr>`);
    return `<h2>${h(t('inspector.comparison'))}</h2>
<p>${h(shareText(release, locale))}</p>
<table class="inspector-table">
<thead><tr><th scope="col">${h(t('inspector.health'))}</th>${heads.join('')}</tr></thead>
<tbody>
<tr><th scope="row">${h(t('inspector.overall'))}</th>${release.versions.map((v) => `<td>${rating(v.overall)}</td>`).join('')}</tr>
${rows.join('\n')}
</tbody>
</table>
`;
  }

  /** `<basePath>/inspector/`: every journey with its record and health. */
  async function listPage(locale: string): Promise<InspectorPage> {
    const t = (key: MessageKey) => messages.text(key, locale);
    const [cat, health] = await Promise.all([catalog(), engine.health(base)]);
    const { journeys, defs } = cat;
    if (journeys.length && defs.every((d) => d === null)) return notice('inspector.off', locale, 200);
    const ratings = new Map((health?.journeys ?? []).map((j) => [j.id, j]));
    const badge = (rating: string | undefined) => (rating ? `<span class="inspector-rating" data-rating="${h(rating)}">${h(rating)}</span>` : '');
    const rows = journeys.map((j, i) => {
      const def = defs[i];
      const rated = ratings.get(j.id);
      const release = rated?.release;
      // A candidate has a row of its own, under its journey's.
      const candidate = j.candidate
        ? `\n<tr><td><a href="${h(journeyHref({ id: j.id, asked: j.candidate }))}">${h(t('inspector.candidate'))}</a> <span class="journey-id">${h(j.id)}</span></td>` +
          `<td>${j.candidate}</td><td colspan="3">${release ? h(shareText(release, locale)) : ''}</td>` +
          `<td>${badge(release?.versions.find((v) => v.version === j.candidate)?.overall)}</td></tr>`
        : '';
      return `<tr><th scope="row"><a href="${h(journeyHref({ id: j.id }))}">${h(j.name)}</a> <span class="journey-id">${h(j.id)}</span></th>` +
        `<td>${h(String(j.version))}</td><td>${h(def?.tier ?? '')}</td><td>${h(def?.lifecycle ?? '')}</td><td>${h(def?.trio?.owner ?? '')}</td>` +
        `<td>${badge(rated?.overall)}</td></tr>${candidate}`;
    });
    const head = ['inspector.journey', 'inspector.version', 'inspector.tier', 'inspector.lifecycle', 'inspector.owner', 'inspector.health'] as const;
    const next = nextJourneyId(journeys.map((j) => j.id));
    const create = editor
      ? `\n<p><a class="inspector-edit" href="${h(`${pathOf(next)}/edit`)}">${h(t('editor.newJourney'))}: ${h(next)}</a></p>`
      : '';
    return ok(shell(t('inspector.title'), locale, `<h1>${h(t('inspector.title'))}</h1>${create}
<table class="inspector-table">
<thead><tr>${head.map((k) => `<th scope="col">${h(t(k))}</th>`).join('')}</tr></thead>
<tbody>
${rows.join('\n')}
</tbody>
</table>`, sidebar(cat, locale)));
  }

  /** A journey's definition, or the page to show instead: not found, or the engine's inspector is off. */
  async function load(id: string, url: URL, locale: string): Promise<JourneyDefinition | InspectorPage> {
    const version = url.searchParams.get('version');
    if (version !== null && !/^[1-9]\d{0,8}$/.test(version)) return notice('notFound', locale, 404);
    const asked = version === null ? undefined : Number(version);
    const def = await engine.definition(base, id, asked);
    if (def) return { ...def, asked };
    if (asked !== undefined) return notice('notFound', locale, 404);
    const known = (await engine.journeys(base, undefined)).some((j) => j.id === id);
    return known ? notice('inspector.off', locale, 200) : notice('notFound', locale, 404);
  }

  /** The journey's `anyState` transitions, each as `event (after …) → target`. */
  function anyStateItems(def: JourneyDefinition, locale: string): string[] {
    return Object.entries(def.machine.anyState ?? {}).map(([event, tr]) => {
      const when = tr.after ? ` (${h(messages.text('inspector.after', locale))} <code>${h(tr.after)}</code>)` : '';
      return `<code>${h(event)}</code>${when} → ${stateLink(def, tr.target)}`;
    });
  }

  function anyStateList(def: JourneyDefinition, locale: string): string {
    const items = anyStateItems(def, locale);
    if (!items.length) return '';
    return `<h2>${h(messages.text('inspector.anyState', locale))}</h2>\n<ul class="inspector-list">${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;
  }

  /** `<basePath>/inspector/journeys/{id}`: the journey's record and its states by stage. */
  async function journeyPage(id: string, url: URL, locale: string): Promise<InspectorPage> {
    const t = (key: MessageKey) => messages.text(key, locale);
    const [def, cat, health] = await Promise.all([load(id, url, locale), catalog(), engine.health(base)]);
    if ('html' in def) return def;
    const known = cat.journeys.find((j) => j.id === def.id);
    const release = health?.journeys.find((j) => j.id === def.id)?.release;
    // The way to the other version, from the current one or its candidate.
    const other = def.asked === undefined ? known?.candidate : known?.version;
    const record: [MessageKey, string][] = [
      ['inspector.version', h(String(def.version))],
      [
        def.asked === undefined ? 'inspector.candidate' : 'inspector.current',
        other && other !== def.version ? `<a href="${h(journeyHref({ id: def.id, asked: def.asked === undefined ? other : undefined }))}">${other}</a>` : '',
      ],
      ['inspector.tier', h(def.tier ?? '')],
      ['inspector.lifecycle', h(def.lifecycle ?? '')],
      ['inspector.persona', h(def.persona ?? '')],
      ['inspector.goal', h(def.goal ?? '')],
      ['inspector.trio', Object.entries(def.trio ?? {}).map(([role, who]) => `${h(role)}: ${h(who)}`).join(', ')],
      ['inspector.channels', h((def.channels ?? []).join(', '))],
      ['inspector.locales', h(def.locales.join(', '))],
      ['inspector.examples', examplesRecord(def, t)],
    ];
    const dl = record.filter(([, v]) => v).map(([k, v]) => `<dt>${h(t(k))}</dt><dd>${v}</dd>`).join('');
    const head = ['inspector.state', 'inspector.kind', 'inspector.view', 'inspector.leadsTo'] as const;
    const bodies = stateGroups(def).map(({ stage, states }) => {
      const rows = states.map((name) => {
        const s = def.machine.states[name]!;
        const kind = kindOf(s);
        const kindText = h(t(`inspector.${kind}`)) + (kind === 'final' && s.outcome ? `: ${h(s.outcome)}` : '');
        const initial = name === def.machine.initial ? ` <span class="inspector-tag">${h(t('inspector.initial'))}</span>` : '';
        return `<tr><th scope="row">${stateLink(def, name)}${initial}</th><td>${kindText}</td><td>${h(componentOf(s.view) ?? '')}</td>` +
          `<td>${targetsOf(s).map((target) => stateLink(def, target)).join(', ')}</td></tr>`;
      });
      const title = stage === null ? h(t('inspector.noStage')) : `${h(t('inspector.stage'))}: ${h(stage)}`;
      return `<tbody><tr><th scope="colgroup" colspan="4" class="inspector-group">${title}</th></tr>\n${rows.join('\n')}</tbody>`;
    });
    // Transitions from any step would draw an edge from every state, so they are a line under the chart.
    const anyState = anyStateItems(def, locale);
    const chart = flowChart(def, {
      href: (state) => stateHref(def, state),
      title: t('inspector.flowTitle').replace('{journey}', def.name ?? def.id),
      description: t('inspector.flowDescription'),
      words: { otherwise: t('inspector.otherwise'), onError: t('inspector.onError').toLowerCase(), onLoadError: t('inspector.onLoadError') },
    });
    // The editor opens the current version's file.
    const edit = editor && def.asked === undefined ? ` <a class="inspector-edit" href="${h(`${pathOf(def.id)}/edit`)}">${h(t('editor.edit'))}</a>` : '';
    return ok(shell(def.name ?? def.id, locale, `<h1>${h(def.name ?? def.id)} <span class="journey-id">${h(def.id)}</span>${edit}</h1>
<dl class="inspector-record">${dl}</dl>
${release ? comparison(def, release, locale) : ''}<h2>${h(t('inspector.flow'))}</h2>
<figure class="inspector-flow">${chart}${
      anyState.length ? `\n<figcaption>${h(t('inspector.anyState'))}: ${anyState.join('; ')}</figcaption>` : ''
    }</figure>
<h2>${h(t('inspector.states'))}</h2>
<table class="inspector-table">
<thead><tr>${head.map((k) => `<th scope="col">${h(t(k))}</th>`).join('')}</tr></thead>
${bodies.join('\n')}
</table>`, sidebar(cat, locale, { id: def.id, def })));
  }

  /** The preview's choices from the query, checked against the journey; null when they name what it does not have. */
  function choose(def: JourneyDefinition, state: string, url: URL): Choice | null {
    const locale = url.searchParams.get('locale') || undefined;
    if (locale && !def.locales.includes(locale)) return null;
    const examples = Object.keys(examplesOf(def, state));
    const asked = url.searchParams.get('example');
    // No example in the query is the state's first, or the journey's; an empty one is an empty context.
    const example = asked === null ? (examples[0] ?? null) : asked === '' ? null : asked;
    if (example !== null && !examples.includes(example)) return null;
    return { locale, example, width: url.searchParams.get('width') === 'wide' ? 'wide' : 'narrow' };
  }

  const contextOf = (def: JourneyDefinition, state: string, choice: Choice) =>
    typeof choice.example === 'string' ? (examplesOf(def, state)[choice.example] ?? {}) : {};

  async function previewOf(def: JourneyDefinition, state: string, choice: Choice, acceptLanguage: string | undefined) {
    return engine.preview(base, def.id, state, contextOf(def, state, choice), choice.locale ?? acceptLanguage, def.asked);
  }

  function controls(def: JourneyDefinition, state: string, choice: Choice, locale: string): string {
    const t = (key: MessageKey) => messages.text(key, locale);
    const option = (value: string, label: string, selected: boolean) =>
      `<option value="${h(value)}"${selected ? ' selected' : ''}>${h(label)}</option>`;
    const locales = def.locales.map((l) => option(l, l, l === choice.locale)).join('');
    const options = (names: string[]) => names.map((e) => option(e, e, e === choice.example)).join('');
    const own = Object.keys(def.machine.states[state]?.examples ?? {});
    const journey = Object.keys(def.examples ?? {});
    // A state's own examples come first, in a group of their own, so it is clear which apply only here.
    const examples = own.length
      ? `<optgroup label="${h(t('inspector.stateExamples'))}">${options(own)}</optgroup><optgroup label="${h(t('inspector.journeyExamples'))}">${options(journey)}${option('', t('inspector.emptyContext'), choice.example === null)}</optgroup>`
      : `${options(journey)}${option('', t('inspector.emptyContext'), choice.example === null)}`;
    const widths = (['narrow', 'wide'] as const).map((w) => option(w, t(`inspector.${w}`), w === choice.width)).join('');
    return `<form method="get" action="${h(stateHref({ id: def.id }, state))}" class="inspector-controls" aria-label="${h(t('inspector.previewOptions'))}">
${def.asked === undefined ? '' : `<input type="hidden" name="version" value="${def.asked}">\n`}<label>${h(t('inspector.locales'))} <select name="locale">${locales}</select></label>
<label>${h(t('inspector.example'))} <select name="example">${examples}</select></label>
<label>${h(t('inspector.width'))} <select name="width">${widths}</select></label>
<button type="submit">${h(t('inspector.show'))}</button>
</form>`;
  }

  function waysOut(def: JourneyDefinition, s: DefinitionState, preview: Preview, choice: Choice, locale: string): string {
    const t = (key: MessageKey) => messages.text(key, locale);
    const yesNo = (v: boolean) => h(t(v ? 'inspector.yes' : 'inspector.no'));
    const guardCell = (tr: DefinitionTransition) =>
      tr.guard ? `<code>${h(tr.guard)}</code>${def.machine.guards?.[tr.guard] ? `<br><span class="inspector-muted">${h(def.machine.guards[tr.guard]!)}</span>` : ''}` : '';
    const rows = Object.entries(s.on ?? {}).map(([event, tr]) => {
      const passes = preview.actions[event]?.passes;
      return `<tr><th scope="row"><code>${h(event)}</code></th><td>${stateLink(def, tr.target, choice)}</td><td>${guardCell(tr)}</td>` +
        `<td>${tr.guard && passes !== undefined ? `<span class="inspector-holds" data-holds="${passes}">${yesNo(passes)}</span>` : ''}</td>` +
        `<td>${tr.invoke ? `<code>${h(tr.invoke)}</code>` : ''}</td><td>${tr.onError ? stateLink(def, tr.onError, choice) : ''}</td>` +
        `<td>${tr.checkRequired === false ? yesNo(false) : yesNo(true)}</td></tr>`;
    });
    const head = ['inspector.event', 'inspector.leadsTo', 'inspector.guard', 'inspector.holds', 'inspector.invoke', 'inspector.onError', 'inspector.checkRequired'] as const;
    const table = rows.length
      ? `<table class="inspector-table">
<thead><tr>${head.map((k) => `<th scope="col">${h(t(k))}</th>`).join('')}</tr></thead>
<tbody>
${rows.join('\n')}
</tbody>
</table>`
      : '';
    const providers = loads(s);
    const loading = providers.length
      ? `<p>${h(t('inspector.load'))}: ${providers.map((p) => `<code>${h(p)}</code>`).join(', ')}${
          s.onLoadError ? `; ${h(t('inspector.onLoadError'))}: ${stateLink(def, s.onLoadError, choice)}` : ''
        }</p>`
      : '';
    return table || loading ? `<h2>${h(t('inspector.waysOut'))}</h2>\n${table}\n${loading}` : '';
  }

  function waysIn(def: JourneyDefinition, name: string, choice: Choice, locale: string): string {
    const t = (key: MessageKey) => messages.text(key, locale);
    const items: string[] = [];
    for (const [from, s] of Object.entries(def.machine.states)) {
      for (const [event, tr] of Object.entries(s.on ?? {})) {
        if (tr.target === name) items.push(`${stateLink(def, from, choice)}: <code>${h(event)}</code>`);
        if (tr.onError === name) items.push(`${stateLink(def, from, choice)}: <code>${h(event)}</code>, ${h(t('inspector.onError').toLowerCase())}`);
      }
      (s.always ?? []).forEach((tr) => {
        if (tr.target === name) items.push(`${stateLink(def, from, choice)}: ${h(t('inspector.decision').toLowerCase())}${tr.guard ? ` <code>${h(tr.guard)}</code>` : ''}`);
      });
      for (const [outcome, tr] of Object.entries(s.call?.on ?? {})) {
        if (tr.target === name) items.push(`${stateLink(def, from, choice)}: ${h(t('inspector.call').toLowerCase())} <code>${h(outcome)}</code>`);
      }
      if (s.call?.onError === name) items.push(`${stateLink(def, from, choice)}: ${h(t('inspector.call').toLowerCase())}, ${h(t('inspector.onError').toLowerCase())}`);
      if (s.onLoadError === name) items.push(`${stateLink(def, from, choice)}: ${h(t('inspector.onLoadError'))}`);
    }
    for (const [event, tr] of Object.entries(def.machine.anyState ?? {})) {
      if (tr.target === name) items.push(`${h(t('inspector.anyState'))}: <code>${h(event)}</code>`);
    }
    if (name === def.machine.initial) items.unshift(h(t('inspector.initial')));
    return items.length ? `<h2>${h(t('inspector.waysIn'))}</h2>\n<ul class="inspector-list">${items.map((i) => `<li>${i}</li>`).join('')}</ul>` : '';
  }

  async function copyTable(def: JourneyDefinition, s: DefinitionState, name: string, choice: Choice, locale: string): Promise<string> {
    if (!s.view) return '';
    const t = (key: MessageKey) => messages.text(key, locale);
    const table = new Map<string, Map<string, string>>();
    const shown = await Promise.all(def.locales.map((l) => engine.preview(base, def.id, name, contextOf(def, name, choice), l, def.asked)));
    def.locales.forEach((l, i) => collectCopy(s.view!, shown[i]?.preview.view, l, table));
    if (!table.size) return '';
    const rows = [...table].map(([key, texts]) => {
      // The engine gives a key with no text in a locale its default locale's text, or the key itself.
      const cells = def.locales.map((l) => {
        const text = texts.get(l);
        return text === undefined || text === key ? `<td class="inspector-missing">${h(t('inspector.missing'))}</td>` : `<td lang="${h(l)}">${h(text)}</td>`;
      });
      return `<tr><th scope="row"><code>${h(key)}</code></th>${cells.join('')}</tr>`;
    });
    return `<h2>${h(t('inspector.copy'))}</h2>
<table class="inspector-table">
<thead><tr><th scope="col">${h(t('inspector.key'))}</th>${def.locales.map((l) => `<th scope="col">${h(l)}</th>`).join('')}</tr></thead>
<tbody>
${rows.join('\n')}
</tbody>
</table>`;
  }

  /** `<basePath>/inspector/journeys/{id}/states/{state}`: the preview, the ways in and out, and the copy. */
  async function statePage(id: string, name: string, url: URL, locale: string, acceptLanguage: string | undefined): Promise<InspectorPage> {
    const t = (key: MessageKey) => messages.text(key, locale);
    const [def, cat] = await Promise.all([load(id, url, locale), catalog()]);
    if ('html' in def) return def;
    const s = def.machine.states[name];
    const choice = choose(def, name, url);
    if (!s || !choice) return notice('notFound', locale, 404);
    const result = await previewOf(def, name, choice, acceptLanguage);
    if (!result) return notice('notFound', locale, 404);
    const { preview } = result;
    // Links from here keep the language the engine picked, so the next page shows the same one.
    choice.locale = result.locale;
    const kind = kindOf(s);
    const stage = def.stages?.find((st) => st.states.includes(name))?.id;
    const facts = [
      `<a href="${h(journeyHref(def))}">${h(def.name ?? def.id)}</a>${def.asked === undefined ? '' : ` v${def.version}`}`,
      h(t(`inspector.${kind}`)) + (kind === 'final' && s.outcome ? `: ${h(s.outcome)}` : ''),
      ...(stage ? [`${h(t('inspector.stage'))}: ${h(stage)}`] : []),
      ...(name === def.machine.initial ? [h(t('inspector.initial'))] : []),
    ];
    let shown: string;
    let tools = '';
    if (kind === 'decision') {
      const branches = (preview.always ?? []).map((b) =>
        `<li>${stateLink(def, b.target, choice)}${b.guard ? ` <code>${h(b.guard)}</code> <span class="inspector-holds" data-holds="${b.passes}">${h(t(b.passes ? 'inspector.yes' : 'inspector.no'))}</span>` : ''}</li>`);
      shown = `<div class="inspector-decision">
<h2>${h(t('inspector.decision'))}</h2>
<ol class="inspector-list">${branches.join('')}</ol>
${preview.next ? `<p>${h(t('inspector.decisionNext'))} ${stateLink(def, preview.next, choice)}.</p>` : ''}
</div>`;
    } else if (s.call) {
      const outcomes = Object.entries(s.call.on).map(([outcome, tr]) => `<li><code>${h(outcome)}</code>: ${stateLink(def, tr.target, choice)}</li>`);
      shown = `<div class="inspector-decision">
<h2>${h(t('inspector.call'))}</h2>
<p>${h(t('inspector.calls'))} <a href="${h(journeyHref({ id: s.call.journey }))}">${h(s.call.journey)}</a></p>
<ul class="inspector-list">${outcomes.join('')}<li>${h(t('inspector.onError'))}: ${stateLink(def, s.call.onError, choice)}</li></ul>
</div>`;
    } else {
      const frame = `${pathOf(id)}/states/${enc(name)}/frame?${query(def, choice)}`;
      shown = `<iframe class="inspector-frame" data-width="${choice.width}" src="${h(frame)}" title="${h(t('inspector.previewOf').replace('{state}', name))}"></iframe>`;
      tools = `<a class="inspector-open" href="${h(frame)}" target="_blank" rel="noopener">${h(t('inspector.openFrame'))}</a>`;
    }
    // The panel's tabs; each is a section whose heading names it, so without the workspace script they read in order.
    const tab = (key: string, content: string) => (content.trim() ? `<section class="inspector-tab" id="inspector-tab-${key}" data-tab="${key}">\n${content}\n</section>` : '');
    const source = s.view ? `<h2>${h(t('inspector.source'))}</h2>\n<pre class="inspector-source"><code>${h(JSON.stringify(s.view, null, 2))}</code></pre>` : '';
    const tabs = [
      tab('out', `${waysOut(def, s, preview, choice, locale)}\n${kind === 'step' ? anyStateList(def, locale) : ''}`),
      tab('in', waysIn(def, name, choice, locale)),
      tab('copy', await copyTable(def, s, name, choice, locale)),
      tab('source', source),
    ].filter(Boolean);
    return ok(shell(`${name}: ${def.name ?? def.id}`, locale, `<div class="inspector-toolbar">
<div class="inspector-heading"><h1>${h(name)}</h1>
<p class="inspector-facts">${facts.join(' · ')}</p></div>
${controls(def, name, choice, locale)}
${tools}
</div>
<div class="inspector-canvas" data-width="${choice.width}">
${shown}
</div>
<div class="inspector-panel">
${tabs.join('\n')}
</div>`, sidebar(cat, locale, { id: def.id, state: name, choice, def }), 'canvas'));
  }

  /**
   * `…/frame`: the state's view alone, with the design system, for the state page's iframe. Every
   * action's element is shown, and inspector.js moves the state page to the action's target
   * instead of posting to the engine.
   */
  async function framePage(id: string, name: string, url: URL, locale: string, acceptLanguage: string | undefined): Promise<InspectorPage> {
    const def = await load(id, url, locale);
    if ('html' in def) return def;
    const choice = choose(def, name, url);
    if (!def.machine.states[name] || !choice) return notice('notFound', locale, 404);
    const result = await previewOf(def, name, choice, acceptLanguage);
    if (!result) return notice('notFound', locale, 404);
    const { preview } = result;
    const ctx: RenderContext = {
      mapping,
      messages,
      locale: result.locale,
      context: preview.context,
      actions: new Set(Object.keys(preview.actions)),
      warn,
    };
    const targets = Object.fromEntries(Object.entries(preview.actions).map(([event, a]) => [event, stateHref(def, a.target, carry(def, a.target, { ...choice, locale: result.locale }))]));
    const body = preview.view ? renderNode(preview.view, ctx, undefined, ' data-step') : renderNotice('info', messages.text('inspector.noView', result.locale), ctx, ' data-step');
    return ok(page(name, result.locale, `<section id="journey" lang="${h(result.locale)}" data-journey="${h(id)}" data-state="${h(name)}" data-targets="${h(JSON.stringify(targets))}">${body}</section>`, 'frame'));
  }

  /** Answers a GET under `<base>/inspector`; null when the path is not the inspector's. */
  const inspect = async function inspect(path: string, url: URL, acceptLanguage: string | undefined): Promise<InspectorPage | null> {
    const locale = messages.pick(acceptLanguage);
    if (path === '/inspector' || path === '/inspector/') return listPage(locale);
    const m = path.match(JOURNEY) ?? path.match(STATE) ?? path.match(FRAME);
    if (!m) return null;
    let id: string, state: string;
    try {
      [id, state] = [decodeURIComponent(m[1]!), decodeURIComponent(m[2] ?? '')];
    } catch {
      return notice('notFound', locale, 404);
    }
    if (m.length === 2) return journeyPage(id, url, locale);
    return path.endsWith('/frame') && FRAME.test(path)
      ? framePage(id, state, url, locale, acceptLanguage)
      : statePage(id, state, url, locale, acceptLanguage);
  };
  /** The sidebar, with a journey marked, for the editor's pages. */
  const sidebarFor = async (locale: string, id: string) => sidebar(await catalog(), locale, { id });
  return Object.assign(inspect, { sidebar: sidebarFor });
}
