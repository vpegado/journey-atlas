// The renderer as a host mounts it: under a base path, with its own design system and messages,
// in front of a fake engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRenderer, EngineClient } from '../src/index.ts';
import type { RendererHandler, RendererOptions } from '../src/index.ts';
import { DESIGN_SYSTEM } from './fixture.ts';

const MEDIA = 'application/vnd.journey-atlas+json; version=1';

const step = {
  journey: 'T-1',
  version: 1,
  path: 'test',
  instance: 'i1',
  state: 'edit',
  stage: 'details',
  view: {
    component: 'Form@1',
    props: { title: 'Who?', submit: { component: 'Button', props: { label: 'Save', action: 'save' } } },
    children: [{ component: 'TextField', props: { bind: 'name', label: 'Name' } }],
  },
  context: { name: 'Kim' },
  actions: { save: { method: 'POST', href: '/atlas/journeys/T-1/instances/i1/events/save' } },
  links: { self: { href: '/atlas/journeys/T-1/instances/i1' } },
};

/** An instance that has ended and gone on to an instance of another journey. */
const done = {
  ...step,
  instance: 'i2',
  state: 'done',
  stage: null,
  outcome: 'success',
  view: { component: 'Confirmation@1', props: { message: 'Done' } },
  actions: {},
  links: { self: { href: '/atlas/journeys/T-1/instances/i2' }, next: { href: '/atlas/journeys/T-2/instances/n1' } },
};

/** The instance the one above went on to. */
const next = {
  ...step,
  journey: 'T-2',
  path: 'next-one',
  instance: 'n1',
  state: 'first',
  stage: 'start',
  actions: {},
  links: { self: { href: '/atlas/journeys/T-2/instances/n1' } },
};

/** An engine under /atlas that knows one journey and one instance, and records what it is asked. */
function fakeEngine(calls: string[]): EngineClient {
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': MEDIA, 'Content-Language': 'en', ETag: '"v1"', ...headers } });
  return new EngineClient('http://engine.test', async (input, init) => {
    const asked = new URL(String(input)).pathname;
    calls.push(`${init?.method ?? 'GET'} ${asked}`);
    // As an engine does, it finds a journey by its path too.
    const path = asked.replace('/atlas/journeys/test/', '/atlas/journeys/T-1/');
    if (path === '/atlas/journeys') return json(200, { journeys: [{ id: 'T-1', name: 'Test journey', version: 1 }] });
    if (path === '/atlas/journeys/T-1/instances' && init?.method === 'POST') return json(201, step, { Location: step.links.self.href });
    if (path === '/atlas/journeys/T-1/instances/i1' && init?.method !== 'POST') return json(200, step);
    if (path === '/atlas/journeys/T-1/instances/i2' || path === '/atlas/journeys/T-1/instances/i1/events/finish') return json(200, done);
    if (path === '/atlas/journeys/T-2/instances/n1') return json(200, next);
    if (path.endsWith('/events/save')) {
      return new Response(JSON.stringify({ type: 'https://atlas.example.com/problems/invalid-input', title: 'Invalid', status: 422, errors: [{ field: 'name', message: 'is required' }] }), {
        status: 422,
        headers: { 'Content-Type': 'application/problem+json' },
      });
    }
    return new Response(JSON.stringify({ type: 'https://atlas.example.com/problems/not-found', title: 'Not found', status: 404 }), {
      status: 404,
      headers: { 'Content-Type': 'application/problem+json' },
    });
  });
}

async function serve(handler: RendererHandler, fallback = false) {
  const server = createServer((req, res) =>
    handler(req, res, fallback ? () => void res.writeHead(200, { 'Content-Type': 'text/plain' }).end('the host app') : undefined),
  );
  await new Promise<void>((r) => server.listen(0, r));
  return { base: `http://localhost:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

const renderer = (calls: string[], over: Partial<RendererOptions> = {}) =>
  createRenderer({ engine: fakeEngine(calls), designSystem: DESIGN_SYSTEM, basePath: '/atlas/', log: () => {}, ...over });

test('pages load the design system and the renderer under the base path', async () => {
  const calls: string[] = [];
  const app = await serve(renderer(calls));
  try {
    const html = await (await fetch(`${app.base}/atlas/`)).text();
    assert.ok(html.includes('<link rel="stylesheet" href="/atlas/assets/acme.css">'));
    assert.ok(html.includes('<link rel="stylesheet" href="/atlas/assets/renderer/renderer.css">'));
    assert.ok(html.includes('<script type="module" src="https://cdn.example.com/acme.js"></script>'));
    assert.ok(html.includes('<script src="/atlas/assets/legacy.js"></script>'));
    assert.ok(html.includes('<script src="/atlas/assets/renderer/journey.js" data-action-event="acme-action"></script>'));
    // The inspector's theme is the inspector's: journeys follow the design system's own.
    assert.ok(!html.includes('theme.js'));
    assert.ok(html.includes('action="/atlas/journeys/T-1/instances"'));
    assert.deepEqual(calls, ['GET /atlas/journeys']);

    for (const path of ['/atlas/assets/acme.css', '/atlas/assets/renderer/htmx.min.js', '/atlas/assets/renderer/journey.js']) {
      assert.equal((await fetch(`${app.base}${path}`)).status, 200, path);
    }
    for (const path of ['/atlas/assets/journey.js', '/atlas/assets/renderer/acme.css', '/atlas/assets/constructor']) {
      assert.equal((await fetch(`${app.base}${path}`)).status, 404, path);
    }
  } finally {
    app.close();
  }
});

test('the engine paths are pages, and the engine is called with the base path', async () => {
  const calls: string[] = [];
  const app = await serve(renderer(calls));
  try {
    const started = await fetch(`${app.base}/atlas/journeys/T-1/instances`, { method: 'POST', redirect: 'manual' });
    assert.equal(started.status, 303);
    assert.equal(started.headers.get('location'), '/atlas/test/i1/details');

    const html = await (await fetch(`${app.base}/atlas/test/i1/details`)).text();
    assert.ok(html.includes('hx-trigger="acme-action"'));
    assert.ok(html.includes('<acme-button slot="submit" action="save" data-action="save">Save</acme-button>'));
    assert.ok(html.includes('<acme-text-field name="name" label="Name" value="Kim"></acme-text-field>'));

    const failed = await fetch(`${app.base}/atlas/journeys/T-1/instances/i1/events/save`, {
      method: 'POST',
      headers: { 'HX-Request': 'true', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '' }),
    });
    const section = await failed.text();
    assert.ok(section.includes('<acme-notice data-renderer-notice tone="critical">Check the highlighted fields.</acme-notice>'));
    assert.ok(section.includes('error="Fill in this field."'));
    assert.deepEqual(calls, [
      'POST /atlas/journeys/T-1/instances',
      'GET /atlas/journeys/test/instances/i1',
      'POST /atlas/journeys/T-1/instances/i1/events/save',
      'GET /atlas/journeys/T-1/instances/i1',
    ]);
  } finally {
    app.close();
  }
});

test('other paths are left to the host, or answered 404 without one', async () => {
  const calls: string[] = [];
  const mounted = await serve(renderer(calls), true);
  const alone = await serve(renderer(calls));
  try {
    for (const path of ['/', '/elsewhere', '/atlas/nowhere', '/atlasx/journeys']) {
      assert.equal(await (await fetch(`${mounted.base}${path}`)).text(), 'the host app', path);
      assert.equal((await fetch(`${alone.base}${path}`)).status, 404, path);
    }
    assert.deepEqual(calls, []);
  } finally {
    mounted.close();
    alone.close();
  }
});

test('a host can add languages, change messages and turn the journey list off', async () => {
  const calls: string[] = [];
  const app = await serve(
    renderer(calls, {
      journeyList: false,
      messages: { de: { invalidInput: 'Bitte prüfen Sie die markierten Felder.' }, en: { 'field.required': 'Required.' } },
    }),
  );
  try {
    assert.equal((await fetch(`${app.base}/atlas/`)).status, 404);
    const failed = await fetch(`${app.base}/atlas/journeys/T-1/instances/i1/events/save`, {
      method: 'POST',
      headers: { 'HX-Request': 'true', 'Content-Type': 'application/json', 'Accept-Language': 'de-DE' },
      body: '{}',
    });
    const section = await failed.text();
    // The step's language comes from the engine; the renderer's own text for German falls back to English.
    assert.ok(section.includes('Check the highlighted fields.'));
    assert.ok(section.includes('error="Required."'));
    const missing = await fetch(`${app.base}/atlas/journeys/T-1/instances/nope`, { headers: { 'Accept-Language': 'de-DE' } });
    assert.equal(missing.status, 404);
  } finally {
    app.close();
  }
});

test('without a Notice in the mapping, the renderer draws its notices as plain elements', async () => {
  const { Notice: _, ...mapping } = DESIGN_SYSTEM.mapping;
  const app = await serve(renderer([], { designSystem: { ...DESIGN_SYSTEM, mapping } }));
  try {
    const failed = await fetch(`${app.base}/atlas/journeys/T-1/instances/i1/events/save`, {
      method: 'POST',
      headers: { 'HX-Request': 'true', 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.ok((await failed.text()).includes('<div role="alert" class="atlas-notice" data-tone="critical" data-renderer-notice>Check the highlighted fields.</div>'));
  } finally {
    app.close();
  }
});

test('an instance that went on to another journey sends the browser there', async () => {
  const calls: string[] = [];
  const app = await serve(renderer(calls));
  try {
    const page = await fetch(`${app.base}/atlas/journeys/T-1/instances/i2`, { redirect: 'manual' });
    assert.equal(page.status, 303);
    assert.equal(page.headers.get('location'), '/atlas/next-one/n1/start');

    const event = await fetch(`${app.base}/atlas/journeys/T-1/instances/i1/events/finish`, {
      method: 'POST',
      headers: { 'HX-Request': 'true', 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(event.status, 200);
    assert.equal(event.headers.get('hx-redirect'), '/atlas/next-one/n1/start');
    assert.equal(await event.text(), '');
  } finally {
    app.close();
  }
});

test('an instance is shown at its address, and other addresses of it lead there', async () => {
  const calls: string[] = [];
  const app = await serve(renderer(calls), true);
  try {
    const shown = await fetch(`${app.base}/atlas/test/i1/details`, { redirect: 'manual' });
    assert.equal(shown.status, 200);
    assert.ok((await shown.text()).includes('data-state="edit"'));
    // A stale stage, no stage, the journey's id, or the engine's URL: all lead to the current address.
    for (const path of ['/atlas/test/i1/done', '/atlas/test/i1', '/atlas/T-1/i1/details', '/atlas/journeys/T-1/instances/i1']) {
      const moved = await fetch(`${app.base}${path}`, { redirect: 'manual' });
      assert.equal(moved.status, 302, path);
      assert.equal(moved.headers.get('location'), '/atlas/test/i1/details', path);
    }
    // The page script still fetches the step from the engine's URL; the step carries its address
    // for the address bar, on a page as on a section.
    assert.ok((await (await fetch(`${app.base}/atlas/test/i1/details`)).text()).includes('data-address="/atlas/test/i1/details"'));
    const synced = await fetch(`${app.base}/atlas/journeys/T-1/instances/i1`, { headers: { 'HX-Request': 'true' } });
    assert.equal(synced.status, 200);
    assert.equal(synced.headers.get('hx-replace-url'), null);
    assert.ok((await synced.text()).includes('data-address="/atlas/test/i1/details"'));
    // A path that is no instance is left to the host.
    assert.equal(await (await fetch(`${app.base}/atlas/test/nope/details`)).text(), 'the host app');
    assert.equal(await (await fetch(`${app.base}/atlas/somewhere/else`)).text(), 'the host app');
  } finally {
    app.close();
  }
});

test('an address that names another stage moves the instance there, when the stage says how and the step offers it', async () => {
  const calls: string[] = [];
  const sent: { path: string; body: string; ifMatch: string | null }[] = [];
  const json = (status: number, body: unknown, etag = '"v1"') =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': MEDIA, 'Content-Language': 'en', ETag: etag } });
  const browsing = {
    ...step,
    state: 'archive',
    stage: 'archive',
    actions: {
      folder: { method: 'POST', href: '/atlas/journeys/T-1/instances/i1/events/folder' },
      save: { method: 'POST', href: '/atlas/journeys/T-1/instances/i1/events/save' },
    },
    links: { self: { href: '/atlas/journeys/T-1/instances/i1' }, journey: { href: '/atlas/journeys/T-1' } },
  };
  const engine = new EngineClient('http://engine.test', async (input, init) => {
    const path = new URL(String(input)).pathname.replace('/atlas/journeys/test/', '/atlas/journeys/T-1/');
    calls.push(`${init?.method ?? 'GET'} ${path}`);
    if (path === '/atlas/journeys/T-1') {
      return json(200, {
        id: 'T-1',
        stages: [
          { id: 'inbox', states: ['inbox'], enter: { event: 'folder', values: { folder: 'inbox' } } },
          { id: 'archive', states: ['archive'], enter: { event: 'folder', values: { folder: 'archive' } } },
          { id: 'read', states: ['reading'] },
          { id: 'done', states: ['signed-out'], enter: { event: 'sign-out', values: {} } },
          { id: 'details', states: ['edit'], enter: { event: 'save', values: {} } },
        ],
      });
    }
    if (path === '/atlas/journeys/T-1/instances/i1' && init?.method !== 'POST') return json(200, browsing);
    if (path.endsWith('/events/folder')) {
      sent.push({ path, body: String(init?.body), ifMatch: new Headers(init?.headers).get('if-match') });
      return json(200, { ...browsing, state: 'inbox', stage: 'inbox' }, '"v2"');
    }
    if (path.endsWith('/events/save')) {
      return new Response(JSON.stringify({ type: 'https://atlas.example.com/problems/invalid-input', title: 'Invalid', status: 422 }), {
        status: 422,
        headers: { 'Content-Type': 'application/problem+json' },
      });
    }
    return new Response('{}', { status: 404, headers: { 'Content-Type': 'application/problem+json' } });
  });
  const app = await serve(createRenderer({ engine, designSystem: DESIGN_SYSTEM, basePath: '/atlas/', log: () => {} }));
  try {
    // The inbox is entered by its event, with its values, from the step shown: the page is the new step.
    const moved = await fetch(`${app.base}/atlas/test/i1/inbox`, { redirect: 'manual' });
    assert.equal(moved.status, 200);
    const html = await moved.text();
    assert.ok(html.includes('data-state="inbox"'));
    assert.ok(html.includes('data-address="/atlas/test/i1/inbox"'));
    // The step says its stage, and the other stages it can enter now, for the browser's back and
    // forward buttons: not its own, and not one whose event it does not offer.
    assert.ok(html.includes('data-stage="inbox"'));
    const enter = JSON.parse(/data-enter="([^"]*)"/.exec(html)![1]!.replaceAll('&quot;', '"'));
    assert.deepEqual(Object.keys(enter).sort(), ['archive', 'details']);
    assert.deepEqual(enter.archive, { event: 'folder', values: { folder: 'archive' } });
    assert.deepEqual(sent, [{ path: '/atlas/journeys/T-1/instances/i1/events/folder', body: '{"folder":"inbox"}', ifMatch: '"v1"' }]);
    // A stage without an event, one whose event the step does not offer, and one whose event the
    // engine refuses: each leads to the current address, and nothing else is sent.
    for (const stage of ['read', 'done', 'details', 'nowhere']) {
      const stayed = await fetch(`${app.base}/atlas/test/i1/${stage}`, { redirect: 'manual' });
      assert.equal(stayed.status, 302, stage);
      assert.equal(stayed.headers.get('location'), '/atlas/test/i1/archive', stage);
    }
    assert.equal(sent.length, 1);
    assert.ok(!calls.some((c) => c.includes('sign-out')));
    // The current stage's address asks for nothing more than the instance.
    calls.length = 0;
    assert.equal((await fetch(`${app.base}/atlas/test/i1/archive`, { redirect: 'manual' })).status, 200);
    assert.deepEqual(calls, ['GET /atlas/journeys/T-1/instances/i1']);
  } finally {
    app.close();
  }
});

/** A mailbox, m1, that waits in stage write for a message, c1, until that ends: by back, or by send, which its caller may not follow. */
function callingEngine(posts: string[], { stuck = false, offersBack = true, late = 0 } = {}) {
  let ended = false;
  let reads = 0;
  const at = (path: string) => `/atlas/journeys/${path}`;
  const mailbox = () => ({
    ...step, journey: 'T-1', path: 'mail', instance: 'm1', actions: {},
    ...(ended && !stuck && ++reads > late
      ? { state: 'inbox', stage: 'inbox', links: { self: { href: at('T-1/instances/m1') } } }
      : { state: 'composing', stage: 'write', view: null, links: { self: { href: at('T-1/instances/m1') }, call: { href: at('T-2/instances/c1') } } }),
  });
  const message = () => ({
    ...step, journey: 'T-2', path: 'compose', instance: 'c1', stage: 'write',
    ...(ended
      ? { state: 'over', outcome: 'abandoned', view: null, actions: {}, links: { self: { href: at('T-2/instances/c1') }, return: { href: at('T-1/instances/m1') } } }
      : {
          state: 'writing',
          actions: Object.fromEntries((offersBack ? ['send', 'back'] : ['send']).map((e) => [e, { method: 'POST', href: at(`T-2/instances/c1/events/${e}`) }])),
          links: { self: { href: at('T-2/instances/c1') } },
        }),
  });
  return new EngineClient('http://engine.test', async (input, init) => {
    const path = new URL(String(input)).pathname.replace('/journeys/mail/', '/journeys/T-1/').replace('/journeys/compose/', '/journeys/T-2/');
    if (init?.method === 'POST') {
      posts.push(path);
      ended = true;
    }
    const body = path.startsWith(at('T-1/instances/m1')) ? mailbox() : path.startsWith(at('T-2/instances/c1')) ? message() : null;
    return new Response(JSON.stringify(body ?? {}), { status: body ? 200 : 404, headers: { 'Content-Type': MEDIA, 'Content-Language': 'en', ETag: '"v1"' } });
  });
}

const calling = (engine: EngineClient) => serve(createRenderer({ engine, designSystem: DESIGN_SYSTEM, basePath: '/atlas/', log: () => {} }));

test('an instance waiting for a journey it called leads there, and the called one back when it ends', async () => {
  const posts: string[] = [];
  const app = await calling(callingEngine(posts));
  try {
    for (const path of ['/atlas/mail/m1/write', '/atlas/mail/m1', '/atlas/journeys/T-1/instances/m1']) {
      const to = await fetch(`${app.base}${path}`, { redirect: 'manual' });
      assert.equal(to.status, 303, path);
      assert.equal(to.headers.get('location'), '/atlas/compose/c1/write', path);
    }
    assert.deepEqual(posts, []);
    const sent = await fetch(`${app.base}/atlas/journeys/T-2/instances/c1/events/send`, { method: 'POST', headers: { 'HX-Request': 'true' }, body: '{}' });
    assert.equal(sent.headers.get('hx-redirect'), '/atlas/mail/m1/inbox');
    // The called one's address leads back too, as when the browser goes forward to it.
    const old = await fetch(`${app.base}/atlas/compose/c1/write`, { redirect: 'manual' });
    assert.equal(old.headers.get('location'), '/atlas/mail/m1/inbox');
  } finally {
    app.close();
  }
});

test('going back to another stage of a waiting instance leaves the journey it called, when its step offers back', async () => {
  const posts: string[] = [];
  const app = await calling(callingEngine(posts));
  const stays = await calling(callingEngine(posts, { offersBack: false }));
  try {
    const back = await fetch(`${app.base}/atlas/mail/m1/inbox`, { redirect: 'manual' });
    assert.equal(back.status, 200);
    assert.ok((await back.text()).includes('data-state="inbox"'));
    assert.deepEqual(posts, ['/atlas/journeys/T-2/instances/c1/events/back']);
    const stayed = await fetch(`${stays.base}/atlas/mail/m1/inbox`, { redirect: 'manual' });
    assert.equal(stayed.headers.get('location'), '/atlas/compose/c1/write');
    assert.equal(posts.length, 1);
  } finally {
    app.close();
    stays.close();
  }
});

test('a caller that goes on a moment after the journey it called has ended is waited for', async () => {
  const app = await calling(callingEngine([], { late: 2 }));
  try {
    const sent = await fetch(`${app.base}/atlas/journeys/T-2/instances/c1/events/send`, { method: 'POST', headers: { 'HX-Request': 'true' }, body: '{}' });
    assert.equal(sent.headers.get('hx-redirect'), '/atlas/mail/m1/inbox');
  } finally {
    app.close();
  }
});

test('a caller that has not gone on from a journey that ended is unavailable, not a redirect loop', async () => {
  const app = await calling(callingEngine([], { stuck: true }));
  try {
    const sent = await fetch(`${app.base}/atlas/journeys/T-2/instances/c1/events/send`, { method: 'POST', headers: { 'HX-Request': 'true' }, body: '{}' });
    assert.equal(sent.headers.get('hx-redirect'), null);
    assert.equal(sent.headers.get('hx-retarget'), '#journey');
    for (const path of ['/atlas/mail/m1/write', '/atlas/compose/c1/write']) {
      assert.equal((await fetch(`${app.base}${path}`, { redirect: 'manual' })).status, 503, path);
    }
  } finally {
    app.close();
  }
});
