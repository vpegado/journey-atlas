// Erasure as it is stored. The conformance suite covers what clients see of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { compile, createEngine } from '../src/index.ts';
import type { AtlasEngine, EngineOptions } from '../src/index.ts';
import { caller, components, copy, order, queue, throwawayDatabase } from './fixture.ts';

const DAY = 24 * 3600 * 1000;
const opts = { channel: 'test' };
const keeping = {
  ...order,
  retention: {
    finished: { after: 'P90D', do: 'delete', keepAtLeast: { for: 'P60D', reason: 'Accounting law' } },
    abandoned: { after: 'P7D', do: 'delete' },
  },
};
const definitions = {
  components, copy,
  services: { 'orders.place': async () => ({ order: { placed: true } }) },
  providers: { 'profile.lookup': async () => ({}), 'queue.position': async () => undefined, 'receipt.fetch': async () => undefined },
};

type Sql = (text: string) => Promise<Record<string, unknown>[]>;
async function withEngine(extra: Partial<EngineOptions>, fn: (atlas: AtlasEngine, later: (ms: number) => void, sql: Sql) => Promise<void>) {
  const db = await throwawayDatabase();
  let now = Date.parse('2026-01-01T00:00:00.000Z');
  const atlas = await createEngine({
    ...definitions, journeys: [order, queue, caller], databaseUrl: db.url, open: true, sweepTimers: false, clock: () => now,
    logger: { warn() {}, error() {} }, ...extra,
  });
  const client = new pg.Client({ connectionString: db.url });
  await client.connect();
  try {
    await fn(atlas, (ms) => void (now += ms), async (text) => (await client.query(text)).rows);
  } finally {
    await client.end();
    await atlas.close();
    await db.drop();
  }
}
const ids = async (sql: Sql) => (await sql('SELECT id FROM instances ORDER BY id')).map((r) => r.id);

test("a person's instances go from all their sessions, which end and forget them", async () => {
  await withEngine({}, async ({ engine }, later, sql) => {
    for (const [session, user] of [['s1', 'kim'], ['s2', 'kim'], ['s3', 'robin']] as const) {
      await engine.openSession({ session, user });
      await engine.start('T-1', { name: user }, 'test', null, { session });
    }
    const [other] = await sql("SELECT id FROM instances WHERE session_id = 's3'");
    later(60_000);
    assert.deepEqual(await engine.erase({ user: 'kim' }), { erased: 2, postponed: [] });
    assert.deepEqual(await ids(sql), [other!.id]);
    assert.deepEqual(await sql('SELECT DISTINCT instance FROM history'), [{ instance: other!.id }]);
    assert.deepEqual(await sql('SELECT id, user_id, ended_at, erase_requested_at FROM sessions ORDER BY id'), [
      { id: 's1', user_id: null, ended_at: '2026-01-01T00:01:00.000Z', erase_requested_at: null },
      { id: 's2', user_id: null, ended_at: '2026-01-01T00:01:00.000Z', erase_requested_at: null },
      { id: 's3', user_id: 'robin', ended_at: null, erase_requested_at: null },
    ]);
    await assert.rejects(engine.openSession({ session: 's1', user: 'kim' }), { status: 401 });
    // Started, but not finished: health is not worse for it.
    assert.deepEqual(await sql('SELECT journey, version, final, outcome, channel, updated_at FROM past_instances'), Array(2).fill(
      { journey: 'T-1', version: 1, final: false, outcome: 'erased', channel: 'test', updated_at: '2026-01-01T00:01:00.000Z' }));
    assert.equal((await engine.healthRows()).length, 3);
    assert.deepEqual(await engine.erase({ user: 'kim' }), { erased: 0, postponed: [] });
  });
});

test('an instance goes with those linked to it, from either end', async () => {
  await withEngine({}, async ({ engine }, _later, sql) => {
    for (const from of ['caller', 'called'] as const) {
      const { id } = await engine.start('T-4', undefined, 'test');
      const { call } = await engine.fire('T-4', id, 'order', {}, opts);
      assert.deepEqual(await engine.erase({ instance: from === 'caller' ? id : call!.id }), { erased: 2, postponed: [] });
      assert.deepEqual(await ids(sql), []);
    }
  });
});

test('a finished instance that must be kept is erased once the time has passed since its last event', async () => {
  await withEngine({ journeys: [keeping] }, async ({ engine }, later, sql) => {
    await engine.openSession({ session: 's1', user: 'kim' });
    const [{ id }, running] = [await engine.start('T-1', { name: 'Kim' }, 'test', null, { session: 's1' }), await engine.start('T-1', {}, 'test', null, { session: 's1' })];
    await engine.fire('T-1', id, 'save', {}, opts);
    await engine.fire('T-1', id, 'send', {}, opts);
    const until = new Date(Date.parse('2026-01-01') + 60 * DAY).toISOString();
    const postponed = [{ journey: 'T-1', instance: id, until, reason: 'Accounting law' }];
    // The one still running is not finished, so it goes at once.
    assert.deepEqual(await engine.erase({ user: 'kim' }), { erased: 1, postponed });
    await assert.rejects(engine.get('T-1', running.id), { status: 404 });
    later(59 * DAY);
    assert.deepEqual(await engine.erase({ user: 'kim' }), { erased: 0, postponed });
    await engine.retain();
    assert.equal((await engine.get('T-1', id)).state, 'done');
    assert.deepEqual(await sql('SELECT user_id, ended_at FROM sessions'), [{ user_id: 'kim', ended_at: null }]);
    later(2 * DAY);
    await engine.retain();
    assert.deepEqual(await ids(sql), []);
    const [session] = await sql('SELECT user_id, ended_at IS NOT NULL AS ended FROM sessions');
    assert.deepEqual(session, { user_id: null, ended: true });
  });
});

test('an instance abandoned by its outcome is not kept', async () => {
  await withEngine({ journeys: [keeping] }, async ({ engine }, _later, sql) => {
    const { id } = await engine.start('T-1', {}, 'test');
    await sql("UPDATE instances SET final = true, outcome = 'abandoned'");
    assert.deepEqual(await engine.erase({ instance: id }), { erased: 1, postponed: [] });
  });
});

test('what a step being saved starts is erased too', async () => {
  let release = () => {};
  const slow = new Promise<void>((r) => (release = r));
  let arrived = () => {};
  const running = new Promise<void>((r) => (arrived = r));
  const next = {
    ...order, id: 'T-5',
    machine: { ...order.machine, states: { ...order.machine.states, done: { ...order.machine.states.done, then: { journey: 'T-1', context: { name: 'name' } } } } },
  };
  const services = { 'orders.place': async () => (arrived(), await slow, {}) };
  await withEngine({ journeys: [order, next], services }, async ({ engine }, _later, sql) => {
    const { id } = await engine.start('T-5', { name: 'Kim' }, 'test');
    await engine.fire('T-5', id, 'save', {}, opts);
    const step = engine.fire('T-5', id, 'send', {}, opts);
    await running;
    const erased = engine.erase({ instance: id });
    await new Promise((r) => setTimeout(r, 100));
    release();
    assert.equal((await step).state, 'done');
    assert.equal((await erased).erased, 2);
    assert.deepEqual(await ids(sql), []);
  });
});

test('an erasure cut short is finished by the sweeper', async () => {
  await withEngine({}, async ({ engine }, _later, sql) => {
    await engine.start('T-1', { name: 'Kim' }, 'test');
    await sql("UPDATE instances SET erase_requested_at = '2026-01-01T00:00:00.000Z'");
    await engine.retain();
    assert.deepEqual(await ids(sql), []);
  });
});

test('erasing needs one target', async () => {
  await withEngine({}, async ({ engine }) => {
    for (const target of [{}, { user: '' }, { user: undefined }, { user: 'kim', session: 's1' }]) await assert.rejects(engine.erase(target as never), TypeError);
  });
});

test('keepAtLeast is validated', () => {
  const errors = (keepAtLeast: unknown) => compile({ ...definitions, journeys: [{ ...keeping, retention: { ...keeping.retention, finished: { after: 'P90D', do: 'delete', keepAtLeast } } }] }).errors.join('\n');
  assert.equal(errors(keeping.retention.finished.keepAtLeast), '');
  assert.match(errors({ for: 'P5Y', reason: 'x' }), /retention.finished.keepAtLeast.for: "P5Y" is not a supported/);
  assert.match(errors({ for: 'P60D' }), /retention.finished.keepAtLeast.reason: must say why, as text/);
  assert.match(errors({ for: 'P91D', reason: 'x' }), /retention.finished.after: is shorter than retention.finished.keepAtLeast.for/);
});
