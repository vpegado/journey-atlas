// Several processes on one database, as with several workers: two engines share a throwaway database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine, Problem } from '../src/index.ts';
import type { AtlasEngine, JsonObject } from '../src/index.ts';
import { components, copy, notes, order, throwawayDatabase } from './fixture.ts';

const opts = { channel: 'test' };

async function twoProcesses() {
  const db = await throwawayDatabase();
  let sends = 0;
  const services = {
    'orders.place': async (_ctx: JsonObject) => {
      sends++;
      await new Promise((r) => setTimeout(r, 50));
      return { order: { placed: true } };
    },
  };
  const providers = { 'profile.lookup': async (ctx: JsonObject) => ({ profile: { displayName: ctx.name ?? null } }) };
  const host = { journeys: [order, notes], components, copy, services, providers, databaseUrl: db.url, open: true, sweepTimers: false, logger: { warn() {}, error() {} } };
  const a = await createEngine(host);
  const b = await createEngine({ ...host, install: false });
  const done = async () => {
    await Promise.all([a.close(), b.close()]);
    await db.drop();
  };
  return { engines: [a.engine, b.engine] as [AtlasEngine['engine'], AtlasEngine['engine']], sends: () => sends, done };
}

test('an event racing in two processes applies once, as if they had queued', async () => {
  const { engines: [a, b], done } = await twoProcesses();
  try {
    const id = (await a.start('T-1', undefined, 'test')).id;
    const results = await Promise.allSettled([a.fire('T-1', id, 'save', { name: 'Kim' }, opts), b.fire('T-1', id, 'save', { name: 'Kim' }, opts)]);
    const won = results.filter((r) => r.status === 'fulfilled');
    const lost = results.filter((r) => r.status === 'rejected');
    assert.equal(won.length, 1);
    // The loser waited for the winner to commit, then found "save" no longer allowed: not a 412.
    assert.equal(lost.length, 1);
    assert.ok(lost[0]!.reason instanceof Problem);
    assert.equal((lost[0]!.reason as Problem).status, 409);
    assert.equal((await a.history('T-1', id)).length, 2);
  } finally {
    await done();
  }
});

test('a side effect racing in two processes is called once', async () => {
  const { engines: [a, b], sends, done } = await twoProcesses();
  try {
    const id = (await a.start('T-1', undefined, 'test')).id;
    await a.fire('T-1', id, 'save', { name: 'Kim' }, opts);
    const results = await Promise.allSettled([a.fire('T-1', id, 'send', {}, opts), b.fire('T-1', id, 'send', {}, opts)]);
    assert.equal(sends(), 1);
    const won = results.filter((r) => r.status === 'fulfilled');
    assert.equal(won.length, 1);
    assert.equal(won[0]!.value.state, 'done');
    const lost = results.find((r) => r.status === 'rejected')!;
    assert.equal((lost.reason as Problem).slug, 'journey-finished');
    assert.deepEqual((await b.history('T-1', id)).map((e) => e.seq), [1, 2, 3]);
  } finally {
    await done();
  }
});

// Events with no side effect and no data to load are saved without a lock, if no other process
// saved first; the one that lost runs again under the lock, on the instance as the winner left it.
test('an event saved without a lock that loses a race runs again on what the winner saved', async () => {
  const { engines: [a, b], done } = await twoProcesses();
  try {
    const id = (await a.start('T-3', undefined, 'test')).id;
    for (let round = 0; round < 20; round++) {
      const [x, y] = await Promise.all([a.fire('T-3', id, 'save', { name: `a${round}` }, opts), b.fire('T-3', id, 'save', { name: `b${round}` }, opts)]);
      assert.notEqual(x.etag, y.etag);
    }
    // Every save applied, one after the other: no version was lost or written twice.
    const history = await a.history('T-3', id);
    assert.deepEqual(history.map((e) => e.seq), Array.from({ length: 41 }, (_, i) => i + 1));
    assert.equal((await b.get('T-3', id)).etag, 41);
  } finally {
    await done();
  }
});

test('an event saved without a lock still applies once when it races to the end', async () => {
  const { engines: [a, b], done } = await twoProcesses();
  try {
    for (let round = 0; round < 20; round++) {
      const id = (await a.start('T-3', undefined, 'test')).id;
      const results = await Promise.allSettled([a.fire('T-3', id, 'send', {}, opts), b.fire('T-3', id, 'send', {}, opts)]);
      assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
      const lost = results.find((r) => r.status === 'rejected')!;
      assert.equal((lost.reason as Problem).slug, 'journey-finished');
      assert.deepEqual((await b.history('T-3', id)).map((e) => e.to), ['edit', 'done']);
    }
  } finally {
    await done();
  }
});
