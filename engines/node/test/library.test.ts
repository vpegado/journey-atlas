// The engine as a host uses it: its own design system, handlers and providers, given as values.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { compile, createEngine, JourneyValidationError, Problem } from '../src/index.ts';
import type { AnalyticsEvent, EngineOptions, JsonObject } from '../src/index.ts';
import { caller, components, copy, order, queue, throwawayDatabase } from './fixture.ts';

const quiet = { warn() {}, error() {} };
const opts = { channel: 'test' };
const clone = <T>(v: T): T => structuredClone(v);

function handlers() {
  const calls = { profile: 0, queue: 0, receipt: 0 };
  const failing = { profile: false, receipt: true };
  return {
    calls,
    failing,
    services: { 'orders.place': async () => ({ order: { placed: true } }) },
    providers: {
      'profile.lookup': async (ctx: JsonObject) => {
        calls.profile++;
        if (failing.profile) throw new Error('profiles are down');
        return { profile: { displayName: `${ctx.name} (${calls.profile})` } };
      },
      'queue.position': async () => ({ queue: { position: ++calls.queue } }),
      'receipt.fetch': async () => {
        calls.receipt++;
        if (failing.receipt) throw new Error('no receipt yet');
        return { receipt: { id: 'r-1' } };
      },
    },
  };
}

async function withEngine(extra: Partial<EngineOptions>, fn: (atlas: Awaited<ReturnType<typeof createEngine>>, h: ReturnType<typeof handlers>, events: AnalyticsEvent[]) => Promise<void>) {
  const db = await throwawayDatabase();
  const h = handlers();
  const events: AnalyticsEvent[] = [];
  const atlas = await createEngine({
    journeys: [order, queue],
    components,
    copy,
    services: h.services,
    providers: h.providers,
    databaseUrl: db.url,
    open: true,
    sweepTimers: false,
    analytics: (e) => events.push(e),
    logger: quiet,
    ...extra,
  });
  try {
    await fn(atlas, h, events);
  } finally {
    await atlas.close();
    await db.drop();
  }
}

test('validation: providers, onLoadError and the host design system', () => {
  const h = handlers();
  const defs = { components, copy, services: h.services, providers: h.providers };
  assert.deepEqual(compile({ ...defs, journeys: [order, queue] }).errors, []);

  const errorsFor = (edit: (j: typeof order) => void, more: Partial<EngineOptions> = {}) => {
    const j = clone(order);
    edit(j);
    return compile({ ...defs, ...more, journeys: [{ source: 'order.json', definition: j }] }).errors;
  };
  assert.deepEqual(errorsFor(() => {}, { providers: {} }), ['order.json: T-1: machine.states.review.load: provider "profile.lookup" has no implementation in this engine']);
  assert.match(errorsFor((j) => void ((j.machine.states.edit as JsonObject).onLoadError = 'offline')).join(), /edit.onLoadError: only a state with "load"/);
  assert.match(errorsFor((j) => void (j.machine.states.review.onLoadError = 'nowhere')).join(), /review.onLoadError: "nowhere" is not a state/);
  assert.match(
    errorsFor((j) => void ((j.machine.states.offline as JsonObject).load = ['profile.lookup'])).join(),
    /review.onLoadError: "offline" has a load of its own/,
  );
  assert.match(errorsFor((j) => void ((j.machine.states.review as JsonObject).load = [])).join(), /review.load: must be a provider name or a list/);

  // Views are checked against the host's components, not this repository's.
  const unknown = errorsFor((j) => void ((j.machine.states.done.view as JsonObject).component = 'Confirmation@1'));
  assert.match(unknown.join(), /unknown component "Confirmation"/);
  const badSchemas = compile({ ...defs, journeys: [], components: [...components, { component: 'Page', version: '1.1.0' }, { version: '1.0.0' }] }).errors;
  assert.deepEqual(badSchemas, ['component schema "Page": version 1 is defined twice', 'component schema #4: needs a "component" name']);
  // Another major version of a component is kept beside it.
  assert.deepEqual(compile({ ...defs, journeys: [], components: [...components, { component: 'Page', version: '2.0.0' }] }).errors, []);

  // A downgrade is checked when the schemas load: one major down, real props, and nothing the person needs dropped.
  const page2 = (downgrade: unknown) => ({
    component: 'Page',
    version: '2.0.0',
    props: { heading: { type: 'text', required: true }, size: { type: 'string', enum: ['s', 'l'] }, go: { type: 'action' } },
    downgrade,
  });
  const downgradeErrors = (downgrade: unknown) => compile({ ...defs, journeys: [], components: [...components, page2(downgrade)] }).errors;
  assert.deepEqual(downgradeErrors({ to: 1, rename: { heading: 'title' }, drop: ['size'], values: { size: { l: 's' } } }), []);
  assert.deepEqual(downgradeErrors({ none: 'the layout cannot be shown in version 1' }), []);
  assert.deepEqual(downgradeErrors({ to: 0 }), ['component schema "Page": "downgrade.to" must be 1, the major version before']);
  assert.match(downgradeErrors({ to: 1, drop: ['go'] }).join(), /cannot drop "go": an action, a bind or required text/);
  assert.match(downgradeErrors({ to: 1, drop: ['heading'] }).join(), /cannot drop "heading"/);
  assert.match(downgradeErrors({ to: 1, rename: { title: 'heading' } }).join(), /"downgrade.rename" names "title", which is not a prop/);
  assert.match(downgradeErrors({ to: 1, values: { size: { m: 's' } } }).join(), /"downgrade.values.size" maps "m", which size does not take/);
  assert.match(downgradeErrors({ none: '' }).join(), /"downgrade.none" must say why/);
});

test('createEngine refuses journeys that do not validate', async () => {
  await assert.rejects(
    createEngine({ journeys: [order], components, copy, databaseUrl: 'postgres://unused', open: true, logger: quiet }),
    (e) => e instanceof JourneyValidationError && e.errors.some((m) => m.includes('"orders.place" has no implementation')),
  );
});

test('a state loads its providers each time an instance comes to rest in it', async () => {
  await withEngine({}, async ({ engine }, { calls, failing }, events) => {
    const started = await engine.start('T-1', undefined, 'web');
    const reviewed = await engine.fire('T-1', started.id, 'save', { name: 'Kim' }, opts);
    assert.equal(reviewed.state, 'review');
    assert.deepEqual(reviewed.context.profile, { displayName: 'Kim (1)' });
    const view = engine.representation(reviewed, { locale: 'en', channel: 'web' }).view!;
    assert.deepEqual(view.props!.title, 'Hello, Kim (1)');

    assert.equal((await engine.fire('T-1', started.id, 'send', {}, opts)).state, 'done');
    const other = await engine.start('T-1', undefined, 'web');
    // A failing provider sends the instance to onLoadError, keeping nothing it would have loaded.
    failing.profile = true;
    const offline = await engine.fire('T-1', other.id, 'save', { name: 'Ana' }, opts);
    assert.equal(offline.state, 'offline');
    assert.equal(offline.context.profile, undefined);
    assert.deepEqual((events.at(-1) as { to?: string }).to, 'offline');
    assert.deepEqual((await engine.history('T-1', other.id)).map((e) => e.to), ['edit', 'offline']);

    // Coming back to the state loads again.
    failing.profile = false;
    const retried = await engine.fire('T-1', other.id, 'retry', {}, opts);
    assert.equal(retried.state, 'review');
    assert.deepEqual(retried.context.profile, { displayName: `Ana (${calls.profile})` });
  });
});

test('a provider without onLoadError fails the transition and saves nothing; on start, on events and on timers', async () => {
  let now = Date.parse('2026-12-11T10:00:00Z');
  await withEngine({ clock: () => now }, async ({ engine }, { calls, failing }) => {
    const started = await engine.start('T-2', undefined, 'web');
    assert.deepEqual(started.context, { queue: { position: 1 } });

    const cancelled = await engine.fire('T-2', started.id, 'cancel', {}, opts).then(() => null, (e: unknown) => e);
    assert.ok(cancelled instanceof Problem);
    assert.equal(cancelled.status, 502);
    assert.equal(cancelled.slug, 'invoke-failed');
    assert.match(cancelled.detail!, /^receipt.fetch: no receipt yet/);
    assert.equal((await engine.get('T-2', started.id)).etag, 1);

    // A timer whose provider fails stays due, and fires at a later sweep.
    now += 3_600_000;
    await engine.sweep();
    assert.equal((await engine.get('T-2', started.id)).state, 'waiting');
    failing.receipt = false;
    await engine.sweep();
    const over = await engine.get('T-2', started.id);
    assert.equal(over.state, 'over');
    assert.deepEqual(over.context.receipt, { id: 'r-1' });
    assert.equal(calls.receipt, 3);
  });
});

test('a caller that could not go on when the journey it called ended does at a later sweep', async () => {
  await withEngine({ journeys: [order, caller] }, async ({ engine }, { failing }, events) => {
    const started = await engine.start('T-4', undefined, 'web');
    const waiting = await engine.fire('T-4', started.id, 'order', {}, opts);
    assert.equal(waiting.state, 'ordering');
    await engine.fire('T-1', waiting.call!.id, 'save', { name: 'Kim' }, opts);
    // The receipt fails, so the called journey ends but its caller still waits.
    const done = await engine.fire('T-1', waiting.call!.id, 'send', {}, { channel: 'ios', client: 'app/1' });
    assert.equal(done.state, 'done');
    await engine.sweep();
    assert.equal((await engine.get('T-4', started.id)).etag, 2);

    failing.receipt = false;
    // Two sweeps at once move it on once.
    await Promise.all([engine.sweep(), engine.sweep()]);
    const ordered = await engine.get('T-4', started.id);
    assert.deepEqual([ordered.state, ordered.etag, ordered.call], ['ordered', 3, null]);
    assert.deepEqual(ordered.context, { who: 'Kim', receipt: { id: 'r-1' } });
    // It is recorded as returned by whoever ended the called journey, not by the sweeper.
    const { event, channel, client } = (await engine.history('T-4', started.id)).at(-1)!;
    assert.deepEqual({ event, channel, client }, { event: 'return:success', channel: 'ios', client: 'app/1' });
    assert.equal(events.filter((e) => e.event === 'return:success').length, 1);
  });
});

test('the handler serves under a base path and leaves other paths to the host', async () => {
  await withEngine({ basePath: '/atlas/' }, async ({ handler }) => {
    const server = createServer((req, res) =>
      void handler(req, res, () => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('host');
      }));
    await new Promise<void>((r) => server.listen(0, r));
    const base = `http://localhost:${(server.address() as AddressInfo).port}`;
    try {
      assert.equal(await (await fetch(`${base}/elsewhere`)).text(), 'host');
      const list = await (await fetch(`${base}/atlas/journeys`)).json();
      assert.deepEqual(list.journeys.map((j: { links: { self: { href: string } } }) => j.links.self.href), ['/atlas/journeys/T-1', '/atlas/journeys/T-2']);
      const res = await fetch(`${base}/atlas/journeys/T-1/instances`, { method: 'POST' });
      assert.equal(res.status, 201);
      const body = await res.json();
      assert.equal(res.headers.get('location'), body.links.self.href);
      assert.match(body.links.self.href, /^\/atlas\/journeys\/T-1\/instances\/[0-9a-f]+$/);
      assert.equal(body.actions.save.href, `${body.links.self.href}/events/save`);
      // As Express mounts it: the host has already stripped the base path.
      const stripped = await fetch(`${base}/journeys/T-1`);
      assert.equal(stripped.status, 200);
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
  });
});
