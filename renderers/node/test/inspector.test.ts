// The journey inspector, in front of a fake engine that serves one journey's definition and
// previews, with the tests' own design system.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRenderer, EngineClient } from '../src/index.ts';
import type { RendererOptions } from '../src/index.ts';
import type { Json } from '../src/render.ts';
import { DESIGN_SYSTEM } from './fixture.ts';

const MEDIA = 'application/vnd.journey-atlas+json; version=1';

const DEFINITION = {
  id: 'T-1',
  name: 'Test journey',
  version: 3,
  tier: 'core',
  lifecycle: 'operate',
  goal: 'Say who you are',
  trio: { owner: 'pm-test', ux: 'ux-test' },
  channels: ['web'],
  locales: ['en', 'sv'],
  context: { name: { type: 'string' } },
  examples: { named: { name: 'Kim' } },
  stages: [
    { id: 'enter', states: ['edit'] },
    { id: 'done', states: ['sent'] },
  ],
  machine: {
    initial: 'edit',
    guards: { nameGiven: 'A name is filled in', ok: 'The check passed' },
    anyState: { timeout: { after: 'P1D', target: 'gone' } },
    states: {
      edit: {
        view: {
          component: 'Form@3',
          props: { title: { key: 't1.edit.title' }, submit: { component: 'Button', props: { label: { key: 'common.save' }, action: 'save' } } },
          children: [{ component: 'TextField@2', props: { bind: 'name', label: { key: 't1.name' } } }],
        },
        on: { save: { target: 'check', guard: 'nameGiven' }, cancel: { target: 'gone', checkRequired: false } },
      },
      check: { always: [{ target: 'sent', guard: 'ok' }, { target: 'edit' }] },
      sent: {
        type: 'final',
        outcome: 'success',
        view: { component: 'Notice@1', props: { tone: 'info', message: { key: 't1.sent' } } },
        examples: { 'long-name': { name: 'Kim Lindqvist-Andersson' } },
      },
      gone: { type: 'final', outcome: 'abandoned' },
    },
  },
};

/** A candidate of T-1 with one state more. */
const CANDIDATE = {
  ...DEFINITION,
  version: 4,
  machine: { ...DEFINITION.machine, states: { ...DEFINITION.machine.states, extra: { on: { save: { target: 'sent' } } } } },
};
const measured = (version: number, value: number, status: string) =>
  ({ version, overall: status, dimensions: [{ dimension: 'effectiveness', value, status, counts: { started: 40, finished: 30 } }] });
const RELEASE = { candidate: 4, share: 12.5, since: '2026-12-01T08:00:00.000Z', versions: [measured(3, 0.5, 'amber'), measured(4, 0.875, 'green')] };

// t1.sent has no Swedish text: the engine gives the key back.
const TEXTS: Record<string, Record<string, string>> = {
  en: { 't1.edit.title': 'Who are you?', 'common.save': 'Save', 't1.name': 'Name', 't1.sent': 'Thanks, <b>{name}</b>' },
  sv: { 't1.edit.title': 'Vem är du?', 'common.save': 'Spara', 't1.name': 'Namn' },
};

function resolve(value: Json, locale: string): Json {
  if (Array.isArray(value)) return value.map((v) => resolve(v, locale));
  if (typeof value !== 'object' || value === null) return value;
  if (typeof value.key === 'string' && value.component === undefined) return TEXTS[locale]![value.key] ?? value.key;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolve(v, locale)]));
}

interface Call {
  method: string;
  path: string;
  body?: Json;
  language?: string;
}

/** An engine under /atlas with T-1, its definition and previews; `inspector: false` acts as an engine without them. */
function fakeEngine(calls: Call[], { inspector = true, candidate = false } = {}): EngineClient {
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': MEDIA, ...headers } });
  const notFound = () =>
    new Response(JSON.stringify({ type: 'https://atlas.example.com/problems/not-found', title: 'Not found', status: 404 }), {
      status: 404,
      headers: { 'Content-Type': 'application/problem+json' },
    });
  return new EngineClient('http://engine.test', async (input, init) => {
    const { pathname: path, search } = new URL(String(input));
    const asked = candidate && search === '?version=4';
    if (search && !asked) return notFound();
    const definition = asked ? CANDIDATE : DEFINITION;
    const headers = new Headers(init?.headers);
    const body = init?.body ? (JSON.parse(String(init.body)) as Json) : undefined;
    calls.push({ method: init?.method ?? 'GET', path: path + search, ...(body !== undefined ? { body } : {}), ...(headers.get('accept-language') ? { language: headers.get('accept-language')! } : {}) });
    if (path === '/atlas/journeys') return json(200, { journeys: [{ id: 'T-1', name: 'Test journey', version: 3, candidate: candidate ? 4 : null }] });
    if (path === '/atlas/health') {
      assert.equal(headers.get('accept'), 'application/json');
      return new Response(JSON.stringify({ journeys: [{ id: 'T-1', overall: 'amber', release: candidate ? RELEASE : null }] }), { headers: { 'Content-Type': 'application/json' } });
    }
    if (!inspector) return notFound();
    if (path === '/atlas/journeys/T-1/definition') return json(200, definition);
    const m = /^\/atlas\/journeys\/T-1\/states\/([^/]+)\/preview$/.exec(path);
    const state = m ? (definition.machine.states as Record<string, { type?: string; outcome?: string; view?: Json; on?: Record<string, { target: string; guard?: string }>; always?: { target: string; guard?: string }[] }>)[decodeURIComponent(m[1]!)] : undefined;
    if (!m || !state || init?.method !== 'POST') return notFound();
    const locale = headers.get('accept-language') === 'sv' ? 'sv' : 'en';
    const context = (body ?? {}) as { [key: string]: Json };
    const holds = (guard?: string) => (guard === undefined ? true : guard === 'nameGiven' ? Boolean(context.name) : false);
    const passes = (t: { target: string; guard?: string }) => ({ target: t.target, guard: t.guard ?? null, passes: holds(t.guard) });
    const final = state.type === 'final';
    const actions = final || state.always ? {} : { ...Object.fromEntries(Object.entries(state.on ?? {}).map(([e, t]) => [e, passes(t)])) };
    return json(200, {
      journey: 'T-1',
      version: definition.version,
      state: decodeURIComponent(m[1]!),
      ...(final ? { outcome: state.outcome } : {}),
      view: state.view ? resolve(state.view, locale) : null,
      context,
      actions,
      ...(state.always ? { always: state.always.map(passes), next: 'edit' } : {}),
    }, { 'Content-Language': locale });
  });
}

async function serve(over: Partial<RendererOptions> & { calls?: Call[]; engineInspector?: boolean; candidate?: boolean } = {}) {
  const { calls = [], engineInspector = true, candidate = false, ...options } = over;
  const handler = createRenderer({
    engine: fakeEngine(calls, { inspector: engineInspector, candidate }),
    designSystem: DESIGN_SYSTEM,
    basePath: '/atlas',
    inspector: true,
    log: () => {},
    ...options,
  });
  const server = createServer((req, res) => handler(req, res));
  await new Promise<void>((r) => server.listen(0, r));
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const get = async (path: string, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}${path}`, { headers });
    return { status: res.status, html: await res.text() };
  };
  return { get, close: () => server.close() };
}

test('the inspector is off unless the host turns it on', async () => {
  const app = await serve({ inspector: false });
  try {
    assert.equal((await app.get('/atlas/inspector/')).status, 404);
    assert.equal((await app.get('/atlas/inspector/journeys/T-1')).status, 404);
  } finally {
    app.close();
  }
});

test('the journey list shows each journey with its record and health', async () => {
  const app = await serve();
  try {
    const { status, html } = await app.get('/atlas/inspector/');
    assert.equal(status, 200);
    assert.ok(html.includes('<h1>Journey inspector</h1>'));
    assert.ok(html.includes('<a href="/atlas/inspector/journeys/T-1">Test journey</a> <span class="journey-id">T-1</span>'));
    assert.ok(html.includes('<td>3</td><td>core</td><td>operate</td><td>pm-test</td>'));
    assert.ok(html.includes('<span class="inspector-rating" data-rating="amber">amber</span>'));
    // Inspector pages load the renderer's styles, but no design system and no htmx.
    assert.ok(html.includes('<link rel="stylesheet" href="/atlas/assets/renderer/inspector.css">'));
    assert.ok(!html.includes('acme.css') && !html.includes('htmx') && !html.includes('acme.js'));
    assert.ok(html.includes('<div class="atlas-inspector inspector-shell">\n<nav class="inspector-sidebar" aria-label="Journeys">'));
    assert.ok(html.includes('<main class="inspector-main" data-layout="document">'));
    assert.ok(html.includes('<script src="/atlas/assets/renderer/workspace.js" defer></script>'));
    // The theme script runs before the page is drawn, and the switch, which needs it, starts hidden.
    assert.ok(html.includes('<script src="/atlas/assets/renderer/theme.js"></script>\n<script src="/atlas/assets/renderer/workspace.js" defer></script>'));
    assert.ok(html.includes('<label class="inspector-theme" hidden>Theme <select>\n<option value="">System</option>\n<option value="light">Light</option>\n<option value="dark">Dark</option>'));
    assert.equal((await app.get('/atlas/assets/renderer/theme.js')).status, 200);
    assert.ok((await app.get('/atlas/inspector/', { 'Accept-Language': 'sv' })).html.includes('Tema <select>\n<option value="">System</option>\n<option value="light">Ljust</option>\n<option value="dark">Mörkt</option>'));
    assert.equal((await app.get('/atlas/inspector')).status, 200);
    assert.equal((await app.get('/atlas/inspector/', { 'Accept-Language': 'sv' })).html.includes('<h1>Resinspektör</h1>'), true);
  } finally {
    app.close();
  }
});

test('an engine without its inspector gets a page that says how to turn it on', async () => {
  const app = await serve({ engineInspector: false });
  try {
    for (const path of ['/atlas/inspector/', '/atlas/inspector/journeys/T-1']) {
      const { status, html } = await app.get(path);
      assert.equal(status, 200, path);
      assert.ok(html.includes('INSPECTOR=true'), path);
    }
    assert.equal((await app.get('/atlas/inspector/journeys/T-9')).status, 404);
  } finally {
    app.close();
  }
});

test('the journey page shows its record and its states by stage', async () => {
  const app = await serve();
  try {
    const { status, html } = await app.get('/atlas/inspector/journeys/T-1');
    assert.equal(status, 200);
    assert.ok(html.includes('<h1>Test journey <span class="journey-id">T-1</span></h1>'));
    assert.ok(html.includes('<dt>Trio</dt><dd>owner: pm-test, ux: ux-test</dd>'));
    assert.ok(html.includes('<dt>Examples</dt><dd><code>named</code>; <a href="/atlas/inspector/journeys/T-1/states/sent">sent</a>: <code>long-name</code></dd>'));
    assert.ok(html.includes('<h2>Flow</h2>\n<figure class="inspector-flow"><svg class="flow-chart"'));
    assert.ok(html.includes('<title id="atlas-flow-title">Flow of Test journey</title>'));
    assert.ok(html.includes('<a href="/atlas/inspector/journeys/T-1/states/check" class="flow-node" data-kind="decision" aria-label="check">'));
    assert.ok(html.includes('<th scope="colgroup" colspan="4" class="inspector-group">Stage: enter</th>'));
    assert.ok(html.includes('<th scope="colgroup" colspan="4" class="inspector-group">Not in a stage</th>'));
    assert.ok(
      html.includes(
        '<tr><th scope="row"><a href="/atlas/inspector/journeys/T-1/states/edit">edit</a> <span class="inspector-tag">initial</span></th><td>Step</td><td>Form</td>' +
          '<td><a href="/atlas/inspector/journeys/T-1/states/check">check</a>, <a href="/atlas/inspector/journeys/T-1/states/gone">gone</a></td></tr>',
      ),
    );
    assert.ok(html.includes('<td>Decision</td>'));
    assert.ok(html.includes('<td>Final: success</td>'));
    assert.ok(html.includes('<figcaption>From any step: <code>timeout</code> (after <code>P1D</code>) → <a href="/atlas/inspector/journeys/T-1/states/gone">gone</a></figcaption>'));
    // States in stages come first, in the stages' order; the rest follow.
    const rows = [...html.matchAll(/<tr><th scope="row"><a href="[^"]*">([^<]*)<\/a>/g)].map((m) => m[1]);
    assert.deepEqual(rows, ['edit', 'sent', 'check', 'gone']);
  } finally {
    app.close();
  }
});

test('a state page previews the step with the first example, and lists its ways out and in and its copy', async () => {
  const calls: Call[] = [];
  const app = await serve({ calls });
  try {
    const { status, html } = await app.get('/atlas/inspector/journeys/T-1/states/edit', { 'Accept-Language': 'en-GB' });
    assert.equal(status, 200);
    assert.ok(html.includes('<p class="inspector-facts"><a href="/atlas/inspector/journeys/T-1">Test journey</a> · Step · Stage: enter · initial</p>'));
    assert.ok(
      html.includes(
        '<iframe class="inspector-frame" data-width="narrow" src="/atlas/inspector/journeys/T-1/states/edit/frame?locale=en&amp;example=named" title="Preview of edit"></iframe>',
      ),
    );
    assert.ok(html.includes('<option value="named" selected>named</option>'));
    assert.ok(html.includes('<option value="">Empty context</option>'));
    assert.ok(html.includes('<option value="en" selected>en</option>'));
    // save's guard holds on the example; cancel lets required fields be empty.
    assert.ok(
      html.includes(
        '<tr><th scope="row"><code>save</code></th><td><a href="/atlas/inspector/journeys/T-1/states/check?locale=en&amp;example=named">check</a></td>' +
          '<td><code>nameGiven</code><br><span class="inspector-muted">A name is filled in</span></td><td><span class="inspector-holds" data-holds="true">Yes</span></td><td></td><td></td><td>Yes</td></tr>',
      ),
    );
    assert.ok(html.includes('<th scope="row"><code>cancel</code></th>') && html.includes('<td></td><td></td><td></td><td>No</td></tr>'));
    assert.ok(html.includes('<h2>From any step</h2>'));
    assert.ok(html.includes('<h2>Ways in</h2>\n<ul class="inspector-list"><li>initial</li><li><a href="/atlas/inspector/journeys/T-1/states/check?locale=en&amp;example=named">check</a>: decision</li></ul>'));
    assert.ok(html.includes('<tr><th scope="row"><code>t1.edit.title</code></th><td lang="en">Who are you?</td><td lang="sv">Vem är du?</td></tr>'));
    assert.ok(html.includes('<tr><th scope="row"><code>common.save</code></th><td lang="en">Save</td><td lang="sv">Spara</td></tr>'));
    assert.ok(html.includes('<h2>Source</h2>\n<pre class="inspector-source"><code>{\n  &quot;component&quot;: &quot;Form@3&quot;,'));
    // One preview for the page, then one per locale for the copy; all with the example's context.
    const previews = calls.filter((c) => c.path.endsWith('/preview'));
    assert.deepEqual(previews.map((c) => [c.language, c.body]), [['en-GB', { name: 'Kim' }], ['en', { name: 'Kim' }], ['sv', { name: 'Kim' }]]);
    assert.ok(!calls.some((c) => c.path.includes('/instances')));
  } finally {
    app.close();
  }
});

test('a state page follows its query: language, example and width', async () => {
  const calls: Call[] = [];
  const app = await serve({ calls });
  try {
    const { html } = await app.get('/atlas/inspector/journeys/T-1/states/edit?locale=sv&example=&width=wide');
    assert.ok(html.includes('src="/atlas/inspector/journeys/T-1/states/edit/frame?locale=sv&amp;example=&amp;width=wide"'));
    assert.ok(html.includes('data-width="wide"'));
    assert.ok(html.includes('<option value="" selected>Empty context</option>'));
    assert.ok(html.includes('<span class="inspector-holds" data-holds="false">No</span>'));
    assert.deepEqual(calls.find((c) => c.path.endsWith('/preview')), { method: 'POST', path: '/atlas/journeys/T-1/states/edit/preview', body: {}, language: 'sv' });
    for (const path of ['/atlas/inspector/journeys/T-1/states/edit?example=nobody', '/atlas/inspector/journeys/T-1/states/edit?locale=de', '/atlas/inspector/journeys/T-1/states/nowhere', '/atlas/inspector/journeys/T-1/states/%E0%A4%A']) {
      assert.equal((await app.get(path)).status, 404, path);
    }
  } finally {
    app.close();
  }
});

test("a state's own examples come first, and apply only to that state", async () => {
  const calls: Call[] = [];
  const app = await serve({ calls });
  try {
    const { status, html } = await app.get('/atlas/inspector/journeys/T-1/states/sent?locale=en');
    assert.equal(status, 200);
    // Without one in the query, the state's first example is shown.
    assert.ok(html.includes('src="/atlas/inspector/journeys/T-1/states/sent/frame?locale=en&amp;example=long-name"'));
    assert.ok(
      html.includes(
        '<select name="example"><optgroup label="This state"><option value="long-name" selected>long-name</option></optgroup>' +
          '<optgroup label="The journey"><option value="named">named</option><option value="">Empty context</option></optgroup></select>',
      ),
    );
    assert.deepEqual(calls.find((c) => c.path.endsWith('/preview'))?.body, { name: 'Kim Lindqvist-Andersson' });
    // Links to other states leave it behind, so each shows its own first example.
    assert.ok(html.includes('<a href="/atlas/inspector/journeys/T-1/states/check?locale=en">check</a>'));

    // The journey's examples still apply here, and a state's example nowhere else.
    assert.equal((await app.get('/atlas/inspector/journeys/T-1/states/sent?example=named')).status, 200);
    assert.equal((await app.get('/atlas/inspector/journeys/T-1/states/edit?example=long-name')).status, 404);
    // A state without examples of its own lists the journey's alone.
    const edit = await app.get('/atlas/inspector/journeys/T-1/states/edit');
    assert.ok(edit.html.includes('<select name="example"><option value="named" selected>named</option><option value="">Empty context</option></select>'));
  } finally {
    app.close();
  }
});

test('every page has the sidebar of journeys and states, and a state page its toolbar, canvas and tabs', async () => {
  const app = await serve();
  try {
    const { html } = await app.get('/atlas/inspector/journeys/T-1/states/edit?locale=sv&example=&width=wide');
    // The tree: the journey open, its overview, its states by stage with their kinds, and this state current.
    // Links to states keep the language and width, but not the example.
    assert.ok(html.includes('<a class="inspector-brand" href="/atlas/inspector/">Journey inspector</a>'));
    assert.ok(html.includes('<input type="search" placeholder="Find a journey or state" aria-label="Find a journey or state" aria-keyshortcuts="/">'));
    assert.ok(
      html.includes(
        '<li><details open><summary>Test journey <span class="journey-id">T-1</span></summary><ul>' +
          '<li><a href="/atlas/inspector/journeys/T-1" data-kind="overview">Overview</a></li>' +
          '<li class="inspector-tree-stage"><span>enter</span><ul><li><a href="/atlas/inspector/journeys/T-1/states/edit?locale=sv&amp;width=wide" data-kind="step" aria-current="page">edit</a></li></ul></li>' +
          '<li class="inspector-tree-stage"><span>done</span><ul><li><a href="/atlas/inspector/journeys/T-1/states/sent?locale=sv&amp;width=wide" data-kind="final">sent</a></li></ul></li>' +
          '<li class="inspector-tree-stage"><span>Not in a stage</span><ul><li><a href="/atlas/inspector/journeys/T-1/states/check?locale=sv&amp;width=wide" data-kind="decision">check</a>',
      ),
    );
    assert.ok(html.includes('<main class="inspector-main" data-layout="canvas">\n<div class="inspector-toolbar">\n<div class="inspector-heading"><h1>edit</h1>'));
    assert.ok(html.includes('<form method="get" action="/atlas/inspector/journeys/T-1/states/edit" class="inspector-controls" aria-label="Preview options">'));
    assert.ok(html.includes('<a class="inspector-open" href="/atlas/inspector/journeys/T-1/states/edit/frame?locale=sv&amp;example=&amp;width=wide" target="_blank" rel="noopener">Open preview alone</a>'));
    assert.ok(html.includes('<div class="inspector-canvas" data-width="wide">\n<iframe class="inspector-frame" data-width="wide"'));
    // The panel's sections, in order; the workspace script makes them tabs.
    const tabs = [...html.matchAll(/<section class="inspector-tab" id="inspector-tab-(\w+)" data-tab="\w+">\n<h2>([^<]*)<\/h2>/g)].map((m) => [m[1], m[2]]);
    assert.deepEqual(tabs, [['out', 'Ways out'], ['in', 'Ways in'], ['copy', 'Copy'], ['source', 'Source']]);

    // The overview and the list are current in the tree when shown.
    assert.ok((await app.get('/atlas/inspector/journeys/T-1')).html.includes('<a href="/atlas/inspector/journeys/T-1" data-kind="overview" aria-current="page">Overview</a>'));
    assert.ok((await app.get('/atlas/inspector/')).html.includes('<a class="inspector-brand" href="/atlas/inspector/" aria-current="page">Journey inspector</a>'));
    // A decision state shows its branches on the canvas, with no frame to open.
    const check = await app.get('/atlas/inspector/journeys/T-1/states/check');
    assert.ok(check.html.includes('<div class="inspector-canvas" data-width="narrow">\n<div class="inspector-decision">\n<h2>Decision</h2>'));
    assert.ok(!check.html.includes('inspector-open'));
    // A page with nothing to list has no sidebar.
    assert.ok((await app.get('/atlas/inspector/journeys/T-9')).html.includes('<div class="atlas-inspector inspector-shell" data-plain>'));
    assert.equal((await app.get('/atlas/assets/renderer/workspace.js')).status, 200);
  } finally {
    app.close();
  }
});

test('copy a locale has no text for is marked missing', async () => {
  const app = await serve();
  try {
    const { html } = await app.get('/atlas/inspector/journeys/T-1/states/sent');
    assert.ok(html.includes('<p class="inspector-facts"><a href="/atlas/inspector/journeys/T-1">Test journey</a> · Final: success · Stage: done</p>'));
    assert.ok(html.includes('<tr><th scope="row"><code>t1.sent</code></th><td lang="en">Thanks, &lt;b&gt;{name}&lt;/b&gt;</td><td class="inspector-missing">Missing</td></tr>'));
    assert.ok(!html.includes('<h2>From any step</h2>'));
    assert.ok(!html.includes('<h2>Ways out</h2>'));
  } finally {
    app.close();
  }
});

test('a decision state shows its branches and where the example leads, in place of a preview', async () => {
  const app = await serve();
  try {
    const { html } = await app.get('/atlas/inspector/journeys/T-1/states/check');
    assert.ok(!html.includes('<iframe'));
    assert.ok(html.includes('<h2>Decision</h2>'));
    // An instance never rests in a decision state, so anyState events do not apply to it.
    assert.ok(!html.includes('<h2>From any step</h2>'));
    assert.ok(html.includes('<li><a href="/atlas/inspector/journeys/T-1/states/sent?locale=en&amp;example=named">sent</a> <code>ok</code> <span class="inspector-holds" data-holds="false">No</span></li>'));
    assert.ok(html.includes('<p>With this example, an instance moves on to <a href="/atlas/inspector/journeys/T-1/states/edit?locale=en&amp;example=named">edit</a>.</p>'));
  } finally {
    app.close();
  }
});

test('the frame draws the view with the design system, and its actions lead to state pages', async () => {
  const calls: Call[] = [];
  const app = await serve({ calls });
  try {
    const { status, html } = await app.get('/atlas/inspector/journeys/T-1/states/edit/frame?locale=sv&example=named');
    assert.equal(status, 200);
    assert.ok(html.includes('<link rel="stylesheet" href="/atlas/assets/acme.css">'));
    assert.ok(html.includes('<script type="module" src="https://cdn.example.com/acme.js"></script>'));
    assert.ok(html.includes('<script src="/atlas/assets/renderer/inspector.js" data-action-event="acme-action"></script>'));
    // A preview takes the inspector's theme.
    assert.ok(html.includes('<script src="/atlas/assets/renderer/theme.js"></script>'));
    assert.ok(!html.includes('htmx') && !html.includes('journey.js'));
    assert.ok(html.includes('<acme-form data-step heading="Vem är du?"><acme-button slot="submit" action="save" data-action="save">Spara</acme-button>'));
    assert.ok(html.includes('<acme-text-field name="name" label="Namn" value="Kim"></acme-text-field>'));
    const targets = /data-targets="([^"]*)"/.exec(html)![1]!.replaceAll('&quot;', '"').replaceAll('&amp;', '&');
    assert.deepEqual(JSON.parse(targets), {
      save: '/atlas/inspector/journeys/T-1/states/check?locale=sv&example=named',
      cancel: '/atlas/inspector/journeys/T-1/states/gone?locale=sv&example=named',
    });

    // Every action's element is drawn, even one whose guard does not hold on the context.
    const empty = await app.get('/atlas/inspector/journeys/T-1/states/edit/frame?example=');
    assert.ok(empty.html.includes('data-action="save"'));
    // A state without a view says so.
    const gone = await app.get('/atlas/inspector/journeys/T-1/states/gone/frame');
    assert.ok(gone.html.includes('This state has no view.'));
    assert.ok(!calls.some((c) => c.path.includes('/instances') || c.path.includes('/events/')));

    for (const asset of ['inspector.js', 'inspector.css']) {
      const res = await app.get(`/atlas/assets/renderer/${asset}`);
      assert.equal(res.status, 200, asset);
    }
  } finally {
    app.close();
  }
});

test('a candidate has its own pages, beside the current version', async () => {
  const calls: Call[] = [];
  const app = await serve({ calls, candidate: true, editor: true });
  try {
    const list = (await app.get('/atlas/inspector/')).html;
    assert.ok(list.includes('<a href="/atlas/inspector/journeys/T-1?version=4">Candidate</a> <span class="journey-id">T-1</span></td><td>4</td>'));
    assert.ok(list.includes('12.5 % of new instances start on the candidate, first released 2026-12-01'));
    assert.ok(list.includes('data-rating="green"'));

    const current = (await app.get('/atlas/inspector/journeys/T-1')).html;
    assert.ok(current.includes('<dt>Candidate</dt><dd><a href="/atlas/inspector/journeys/T-1?version=4">4</a></dd>'));
    assert.ok(current.includes('<h2>The versions side by side</h2>'));
    assert.ok(current.includes('<td>0.50 <span class="inspector-rating" data-rating="amber">amber</span><br><span class="inspector-muted">started 40, finished 30</span></td><td>0.88 '));
    assert.ok(!current.includes('/states/extra'));

    const candidate = (await app.get('/atlas/inspector/journeys/T-1?version=4')).html;
    assert.ok(candidate.includes('<dt>Version</dt><dd>4</dd><dt>Current version</dt><dd><a href="/atlas/inspector/journeys/T-1">3</a></dd>'));
    // Every link to a state stays on the candidate, and the editor, which opens the current file, is not offered.
    assert.ok(candidate.includes('/atlas/inspector/journeys/T-1/states/extra?version=4'));
    assert.ok(!/states\/[a-z]+"/.test(candidate));
    assert.ok(!candidate.includes('/T-1/edit'));

    const state = (await app.get('/atlas/inspector/journeys/T-1/states/edit?version=4')).html;
    assert.ok(state.includes('<input type="hidden" name="version" value="4">'));
    assert.ok(state.includes('/states/edit/frame?version=4&amp;'));
    assert.equal((await app.get('/atlas/inspector/journeys/T-1/states/edit/frame?version=4')).status, 200);
    assert.ok(calls.some((c) => c.path === '/atlas/journeys/T-1/states/edit/preview?version=4'));
    for (const version of ['5', 'x', '']) assert.equal((await app.get(`/atlas/inspector/journeys/T-1?version=${version}`)).status, 404);
  } finally {
    app.close();
  }
});
