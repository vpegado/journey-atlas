// Retention as it is stored. The conformance suite covers what clients see of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { compile, createEngine } from '../src/index.ts';
import type { AtlasEngine, EngineOptions } from '../src/index.ts';
import { caller, components, copy, order, queue, throwawayDatabase } from './fixture.ts';

const DAY = 24 * 3600 * 1000;
const opts = { channel: 'test' };
const kept = (finished: string, abandoned: string) => ({
  ...order,
  data: { name: 'personal' },
  retention: { finished: { after: 'P30D', do: finished }, abandoned: { after: 'P7D', do: abandoned } },
});

// It takes the name T-1 marks, so it marks where it puts it.
const calling = { ...caller, data: { who: 'personal' } };

type Sql = (text: string) => Promise<Record<string, unknown>[]>;
async function withEngine(extra: Partial<EngineOptions>, fn: (atlas: AtlasEngine, later: (ms: number) => void, sql: Sql) => Promise<void>) {
  const db = await throwawayDatabase();
  let now = Date.parse('2026-01-01T00:00:00.000Z');
  const atlas = await createEngine({
    journeys: [kept('delete', 'redact')], components, copy, databaseUrl: db.url, open: true, sweepTimers: false, clock: () => now,
    services: { 'orders.place': async () => ({ order: { placed: true } }) },
    providers: { 'profile.lookup': async () => ({ profile: { displayName: 'Kim' } }), 'queue.position': async () => undefined, 'receipt.fetch': async () => undefined },
    logger: { warn() {}, error() {} },
    ...extra,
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

test('an abandoned instance keeps its history, but not its marked values or whose it was', async () => {
  await withEngine({}, async ({ engine }, later, sql) => {
    const { id } = await engine.start('T-1', { name: 'Kim', order: { size: 'L' } }, 'test');
    await sql(`UPDATE instances SET session_id = 's1' WHERE id = '${id}'; UPDATE history SET actor = 's1'`);
    later(6 * DAY);
    assert.equal(await engine.retain(), false);
    assert.equal((await engine.get('T-1', id)).context.name, 'Kim');

    later(2 * DAY);
    await engine.retain();
    await assert.rejects(engine.get('T-1', id), { status: 404 });
    await assert.rejects(engine.fire('T-1', id, 'save', { name: 'Robin' }, opts), { status: 404 });
    // Again finds nothing more to do.
    await engine.retain();
    const [row] = await sql('SELECT context, state, etag, final, session_id, updated_at FROM instances');
    assert.deepEqual(row, { context: '{"order":{"size":"L"}}', state: 'edit', etag: 2, final: false, session_id: null, updated_at: '2026-01-01T00:00:00.000Z' });
    assert.deepEqual(await sql('SELECT seq, event, from_state, to_state, actor FROM history ORDER BY seq'), [
      { seq: 1, event: 'start', from_state: null, to_state: 'edit', actor: null },
      { seq: 2, event: 'redacted', from_state: 'edit', to_state: 'edit', actor: 'system' },
    ]);
    assert.equal((await engine.healthRows()).length, 1);
  });
});

test('an instance of an older version loses what the current one marks', async () => {
  await withEngine({}, async ({ engine }, later, sql) => {
    await engine.start('T-1', { name: 'Kim', order: { size: 'L' } }, 'test');
    const { data: _data, retention: _retention, ...unmarked } = kept('delete', 'redact');
    await sql(`INSERT INTO definitions VALUES ('T-1', 0, '${JSON.stringify({ ...unmarked, version: 0 })}'); UPDATE instances SET version = 0`);
    later(8 * DAY);
    await engine.retain();
    assert.deepEqual(await sql('SELECT context FROM instances'), [{ context: '{"order":{"size":"L"}}' }]);
  });
});

test('a finished instance is deleted with its history, and health still counts it', async () => {
  await withEngine({}, async ({ engine }, later, sql) => {
    const { id } = await engine.start('T-1', { name: 'Kim' }, 'test');
    await engine.fire('T-1', id, 'save', {}, opts);
    await engine.fire('T-1', id, 'send', {}, opts);
    const before = await engine.healthRows();
    // Past the time for abandoned ones, but this one succeeded.
    later(8 * DAY);
    await engine.retain();
    assert.equal((await engine.get('T-1', id)).state, 'done');
    later(23 * DAY);
    await engine.retain();
    assert.deepEqual(await sql('SELECT id AS x FROM instances UNION ALL SELECT instance FROM history'), []);
    assert.deepEqual(await engine.healthRows(), before);
  });
});

test('an instance whose timer is still to come is not abandoned', async () => {
  const timed = { ...queue, retention: { finished: { after: 'P1D', do: 'delete' }, abandoned: { after: 'PT1M', do: 'delete' } } };
  await withEngine({ journeys: [timed] }, async ({ engine }, later) => {
    const { id } = await engine.start('T-2', undefined, 'test');
    later(30 * 60_000);
    await engine.retain();
    later(31 * 60_000);
    await engine.sweep();
    await engine.retain();
    assert.equal((await engine.get('T-2', id)).outcome, 'abandoned');
    later(2 * 60_000);
    await engine.retain();
    await assert.rejects(engine.get('T-2', id), { status: 404 });
  });
});

for (const how of ['delete', 'redact']) {
  test(`a caller goes on by onError when the abandoned instance it waits for is gone (${how})`, async () => {
    await withEngine({ journeys: [kept('delete', how), calling] }, async ({ engine }, later) => {
      const { id } = await engine.start('T-4', undefined, 'test');
      await engine.fire('T-4', id, 'order', {}, opts);
      later(8 * DAY);
      await engine.retain();
      const gone = await engine.get('T-4', id);
      assert.deepEqual([gone.state, gone.call, gone.final], ['over', null, true]);
      const last = (await engine.history('T-4', id)).at(-1)!;
      assert.deepEqual([last.event, last.from, last.to, last.actor], ['return:removed', 'ordering', 'over', 'system']);
    });
  });
}

test('an ended instance is kept until its caller has taken its outcome', async () => {
  const providers = {
    'profile.lookup': async () => undefined,
    'receipt.fetch': async () => {
      throw new Error('no receipt yet');
    },
  };
  await withEngine({ journeys: [kept('delete', 'delete'), calling], providers }, async ({ engine }, later) => {
    const { id } = await engine.start('T-4', undefined, 'test');
    const { call } = await engine.fire('T-4', id, 'order', {}, opts);
    await engine.fire('T-1', call!.id, 'save', { name: 'Kim' }, opts);
    await engine.fire('T-1', call!.id, 'send', {}, opts);
    later(40 * DAY);
    await engine.retain();
    assert.equal((await engine.get('T-1', call!.id)).state, 'done');
    assert.equal((await engine.get('T-4', id)).state, 'ordering');
  });
});

test('a session is removed once no instance belongs to it and it has been still for long enough', async () => {
  await withEngine({}, async ({ engine }, later, sql) => {
    for (const session of ['used', 'unused', 'ended']) await engine.openSession({ session, user: 'kim' });
    await engine.start('T-1', { name: 'Kim' }, 'test', null, { session: 'used' });
    later(DAY);
    await engine.signOut('ended');
    await engine.signIn('recent', { user: 'robin' });
    later(DAY / 2);
    const ids = async () => (await sql('SELECT id FROM sessions ORDER BY id')).map((r) => r.id);
    await engine.retain();
    assert.deepEqual(await ids(), ['ended', 'recent', 'unused', 'used']);
    await engine.retain(DAY);
    assert.deepEqual(await ids(), ['ended', 'recent', 'used']);
    later(DAY);
    await engine.retain(DAY);
    assert.deepEqual(await ids(), ['used']);
  });
});

test('a golden journey must have data and retention, but an instance on a version from before still runs', async () => {
  const golden = { ...kept('delete', 'delete'), tier: 'golden', version: 2 };
  const { data: _data, retention: _retention, ...before } = golden;
  assert.deepEqual(compile({ journeys: [before], components, copy, services: { 'orders.place': async () => undefined }, providers: { 'profile.lookup': async () => undefined } }).errors, [
    'T-1: data is missing: a golden journey must say which values are personal or sensitive, or {} for none',
    'T-1: retention is missing: a golden journey must say how long its instances are kept',
  ]);
  await withEngine({ journeys: [golden] }, async ({ engine }, _later, sql) => {
    const { id } = await engine.start('T-1', { name: 'Kim' }, 'test');
    await sql(`INSERT INTO definitions VALUES ('T-1', 1, '${JSON.stringify({ ...before, version: 1 })}'); UPDATE instances SET version = 1`);
    assert.equal((await engine.fire('T-1', id, 'save', {}, opts)).state, 'review');
  });
});
