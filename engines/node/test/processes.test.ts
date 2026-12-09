// Several processes on one database, as with WORKERS > 1: two engines share a SQLite file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.ts';
import { Engine, Problem } from '../src/engine.ts';
import { loadJourneys } from '../src/main.ts';
import * as registry from '../src/registry.ts';
import { Store } from '../src/store.ts';
import type { JsonObject } from '../src/types.ts';

const CLIENT = { 'client.name': 'Acme AB', 'client.email': 'billing@acme.example' };
const INVOICE = { 'invoice.lines': [{ description: 'Design work', amount: 12500 }], 'invoice.amount': 12500, 'invoice.dueDate': '2026-12-31' };
const opts = { channel: 'test' };

function twoProcesses() {
  const dir = mkdtempSync(join(tmpdir(), 'atlas-processes-'));
  const { schemas, copy, journeys } = loadJourneys(loadConfig({}));
  let sends = 0;
  const services = {
    ...registry.services,
    'invoices.send': async (ctx: JsonObject) => {
      sends++;
      await new Promise((r) => setTimeout(r, 50));
      return registry.services['invoices.send']!(ctx);
    },
  };
  const engines = [0, 1].map(
    () => new Engine({ journeys, store: new Store(join(dir, 'atlas.db')), schemas, copy, registry: { ...registry, services }, analytics: () => {} }),
  ) as [Engine, Engine];
  return { engines, sends: () => sends, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('an event racing in two processes applies once, as if they had queued', async () => {
  const { engines: [a, b], done } = twoProcesses();
  try {
    const id = a.start('J-014', undefined, 'test').id;
    const results = await Promise.allSettled([a.fire('J-014', id, 'save', CLIENT, opts), b.fire('J-014', id, 'save', CLIENT, opts)]);
    const won = results.filter((r) => r.status === 'fulfilled');
    const lost = results.filter((r) => r.status === 'rejected');
    assert.equal(won.length, 1);
    // The loser tried again on the new version, where "save" is no longer allowed: not a 412.
    assert.equal(lost.length, 1);
    assert.ok(lost[0]!.reason instanceof Problem);
    assert.equal((lost[0]!.reason as Problem).status, 409);
    assert.equal(a.history('J-014', id).length, 2);
  } finally {
    done();
  }
});

test('a side effect racing in two processes is called once', async () => {
  const { engines: [a, b], sends, done } = twoProcesses();
  try {
    const id = a.start('J-014', undefined, 'test').id;
    await a.fire('J-014', id, 'save', CLIENT, opts);
    await a.fire('J-014', id, 'next', INVOICE, opts);
    const results = await Promise.allSettled([a.fire('J-014', id, 'send', {}, opts), b.fire('J-014', id, 'send', {}, opts)]);
    assert.equal(sends(), 1);
    const won = results.filter((r) => r.status === 'fulfilled');
    assert.equal(won.length, 1);
    assert.equal(won[0]!.value.state, 'invoice-sent');
    const lost = results.find((r) => r.status === 'rejected')!;
    assert.equal((lost.reason as Problem).slug, 'journey-finished');
    assert.deepEqual(b.history('J-014', id).map((e) => e.seq), [1, 2, 3, 4]);
  } finally {
    done();
  }
});
