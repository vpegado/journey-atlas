// Gradual release as it is stored. The conformance suite covers what clients see of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { compile, createEngine } from '../src/index.ts';
import type { AtlasEngine, EngineOptions } from '../src/index.ts';
import { storedShare, takesCandidate } from '../src/releases.ts';
import { components, copy, order, throwawayDatabase } from './fixture.ts';

const DAY = 24 * 3600 * 1000;
const retention = (days: number, more = {}) => ({ finished: { after: `P${days}D`, do: 'delete', ...more }, abandoned: { after: `P${days}D`, do: 'delete' } });
const current = { ...order, retention: retention(30, { keepAtLeast: { for: 'P10D', reason: 'Accounting law' } }) };
const candidate = { ...order, version: 2, retention: retention(5) };
const definitions = {
  components, copy,
  services: { 'orders.place': async () => undefined },
  providers: { 'profile.lookup': async () => undefined },
};

type Sql = (text: string) => Promise<Record<string, unknown>[]>;
async function withEngine(extra: Partial<EngineOptions>, fn: (atlas: AtlasEngine, later: (ms: number) => void, sql: Sql) => Promise<void>) {
  const db = await throwawayDatabase();
  let now = Date.parse('2026-01-01T00:00:00.000Z');
  const atlas = await createEngine({
    ...definitions, journeys: [current], candidates: [candidate], databaseUrl: db.url, open: true, sweepTimers: false, clock: () => now,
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

test('every engine gives a key the same place', () => {
  // The same places are in the tests of the Elixir and Java engines.
  for (const [key, place] of Object.entries({ kim: 5147, 'åsa': 935, 'device-7': 5055 })) {
    assert.equal(takesCandidate('T-1', 2, key, place), false, key);
    assert.equal(takesCandidate('T-1', 2, key, place + 1), true, key);
  }
  assert.deepEqual([0, 0.07, 62.5, 100].map(storedShare), [0, 7, 6250, 10_000]);
  for (const share of [-1, 100.01, 0.123, NaN, '5', undefined]) assert.throws(() => storedShare(share), TypeError);
});

test('a share is kept with who changed it, why and when, and a new candidate starts without one', async () => {
  await withEngine({}, async ({ engine }, later) => {
    const none = { journey: 'T-1', current: 1, candidate: 2, share: 0, changes: [] };
    assert.deepEqual(await engine.releases(), [none]);
    await engine.release('T-1', { share: 5, by: 'kim', reason: 'First try' });
    later(1000);
    const changes = [
      { share: 0.5, by: 'robin', reason: 'Too many', at: '2026-01-01T00:00:01.000Z' },
      { share: 5, by: 'kim', reason: 'First try', at: '2026-01-01T00:00:00.000Z' },
    ];
    assert.deepEqual(await engine.release('T-1', { share: 0.5, by: 'robin', reason: 'Too many' }), { ...none, share: 0.5, changes });
    assert.deepEqual(await engine.releases(), [{ ...none, share: 0.5, changes }]);
    await assert.rejects(engine.release('T-1', { share: 5, by: '', reason: 'x' }), /needs by/);
    await assert.rejects(engine.release('T-9', { share: 5, by: 'kim', reason: 'x' }), { status: 404 });
  });
  await withEngine({ candidates: [] }, async ({ engine }) => {
    assert.deepEqual(await engine.releases(), []);
    await assert.rejects(engine.release('T-1', { share: 5, by: 'kim', reason: 'x' }), /T-1 has no candidate/);
  });
});

test('the key a host gives decides, and is stored to decide for what the instance leads to', async () => {
  await withEngine({}, async ({ engine }, _later, sql) => {
    await engine.release('T-1', { share: 50.6, by: 'kim', reason: 'x' });
    assert.equal((await engine.start('T-1', {}, 'test', null, { key: 'device-7' })).version, 2);
    const { id, version } = await engine.start('T-1', {}, 'test', null, { key: 'kim' });
    assert.equal(version, 1);
    assert.deepEqual(await sql(`SELECT release_key FROM instances WHERE id = '${id}'`), [{ release_key: 'kim' }]);
    await engine.start('T-1', {}, 'test', null, { from: id });
    assert.deepEqual(await sql('SELECT release_key, version FROM instances ORDER BY release_key, version'), [
      { release_key: 'device-7', version: 2 }, { release_key: 'kim', version: 1 }, { release_key: 'kim', version: 1 }]);
    await assert.rejects(engine.start('T-1', {}, 'test', null, { key: '' }), /a key is text/);
  });
});

test("a candidate's own retention applies to the instances on it, and the current version's to the others", async () => {
  await withEngine({}, async ({ engine }, later, sql) => {
    const finish = async (share: number) => {
      await engine.release('T-1', { share, by: 'kim', reason: 'x' });
      const { id } = await engine.start('T-1', { name: 'Kim' }, 'test');
      for (const event of ['save', 'send']) await engine.fire('T-1', id, event, {}, { channel: 'test' });
      return id;
    };
    const [old, erasedNew] = [await finish(0), await finish(100)];
    // Only the current version has a time it must be kept.
    assert.equal((await engine.erase({ instance: erasedNew })).erased, 1);
    assert.equal((await engine.erase({ instance: old })).postponed.length, 1);
    await sql('UPDATE instances SET erase_requested_at = NULL');
    await finish(100);
    later(6 * DAY);
    await engine.retain();
    assert.deepEqual(await sql('SELECT id, version FROM instances'), [{ id: old, version: 1 }]);
    assert.deepEqual(await sql('SELECT version FROM past_instances'), [{ version: 2 }, { version: 2 }]);
    later(25 * DAY);
    await engine.retain();
    assert.deepEqual(await sql('SELECT id FROM instances'), []);
  });
});

test('a candidate is checked beside the current version', () => {
  const errors = (candidates: unknown[]) => compile({ ...definitions, journeys: [current], candidates }).errors;
  assert.deepEqual(errors([candidate]), []);
  assert.deepEqual(errors([candidate, { ...candidate, version: 3 }]), ['candidate #1: candidate T-1 is defined twice']);
  assert.deepEqual(errors([{ ...candidate, version: 1 }]), ['T-1 candidate: version: must be above the current version, 1']);
});
