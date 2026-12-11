// Several processes on one database, as with several workers: two engines share a throwaway database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine, Problem } from '../src/index.ts';
import type { AtlasEngine, JsonObject } from '../src/index.ts';
import { components, copy, order, throwawayDatabase } from './fixture.ts';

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
  const host = { journeys: [order], components, copy, services, providers, databaseUrl: db.url, sweepTimers: false, logger: { warn() {}, error() {} } };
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
