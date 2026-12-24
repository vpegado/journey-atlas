// Sessions as a host sets them up. The conformance suite covers the access rule over HTTP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { createEngine } from '../src/index.ts';
import type { AtlasEngine, EngineOptions, Identify } from '../src/index.ts';
import { components, copy, order, throwawayDatabase } from './fixture.ts';

const options = {
  journeys: [order],
  components,
  copy,
  services: { 'orders.place': async () => undefined },
  providers: { 'profile.lookup': async () => undefined },
  sweepTimers: false,
  logger: { warn() {}, error() {} },
};
// These tests trust plain headers, which a real host must not.
const identify: Identify = (req) => {
  const session = req.headers['x-session'] as string | undefined;
  return session ? { session, user: (req.headers['x-user'] as string | undefined) ?? null } : null;
};

async function serve(extra: Partial<EngineOptions>, fn: (base: string, atlas: AtlasEngine, sql: (text: string) => Promise<unknown>) => Promise<void>) {
  const db = await throwawayDatabase();
  const atlas = await createEngine({ ...options, databaseUrl: db.url, identify, ...extra });
  const server = createServer((req, res) => void atlas.handler(req, res));
  await new Promise<void>((r) => server.listen(0, r));
  const client = new pg.Client({ connectionString: db.url });
  await client.connect();
  try {
    await fn(`http://localhost:${(server.address() as AddressInfo).port}`, atlas, (text) => client.query(text));
  } finally {
    await client.end();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await atlas.close();
    await db.drop();
  }
}

test('an ended session is refused and loses its open streams, and its user keeps the instance', async () => {
  await serve({}, async (base, _atlas, sql) => {
    const s1 = { 'x-session': 's1', 'x-user': 'kim' };
    const started = await (await fetch(`${base}/journeys/T-1/instances`, { method: 'POST', headers: s1 })).json();
    const url = base + started.links.self.href;
    const stream = await fetch(`${url}/changes`, { headers: s1 });
    assert.equal(stream.status, 200);
    await sql("UPDATE sessions SET ended_at = 'now' WHERE id = 's1'");
    assert.equal((await fetch(url, { headers: s1 })).status, 401);
    assert.equal((await fetch(`${base}/journeys/T-1/instances`, { method: 'POST', headers: s1 })).status, 401);
    assert.equal((await fetch(url, { headers: { 'x-session': 's2', 'x-user': 'kim' } })).status, 200);
    // The stream ends by itself at its next keep-alive, within 15 s.
    await stream.text();
  });
});

test('a host can replace the access rule, and open the health dashboard', async () => {
  const seen: unknown[] = [];
  const extra: Partial<EngineOptions> = {
    access: (request) => {
      seen.push(request);
      return request.action === 'read';
    },
    healthAccess: (req) => req.headers['x-user'] === 'staff',
  };
  await serve(extra, async (base) => {
    const started = await (await fetch(`${base}/journeys/T-1/instances`, { method: 'POST', headers: { 'x-session': 's1', 'x-user': 'kim' } })).json();
    const url = base + started.links.self.href;
    const staff = { 'x-session': 's2', 'x-user': 'staff' };
    assert.equal((await fetch(url, { headers: staff })).status, 200);
    assert.equal((await fetch(`${url}/events/save`, { method: 'POST', headers: staff })).status, 404);
    assert.deepEqual(seen[1], {
      action: 'fire',
      caller: { session: 's2', user: 'staff' },
      instance: { journey: 'T-1', id: started.instance, session: 's1', user: 'kim' },
    });
    assert.equal((await fetch(`${base}/health`, { headers: staff })).status, 200);
    assert.equal((await fetch(`${base}/health`, { headers: { 'x-session': 's1' } })).status, 403);
  });
});

test("an instance the host starts for a user is theirs, and one from before sessions is no one's", async () => {
  await serve({}, async (base, { engine }) => {
    const kim = { 'x-session': 's1', 'x-user': 'kim' };
    const session = await engine.openSession({ session: 'from-the-host', user: 'kim' });
    const theirs = await engine.start('T-1', undefined, 'web', null, { session: session.id });
    assert.equal((await fetch(`${base}/journeys/T-1/instances/${theirs.id}`, { headers: kim })).status, 200);
    const nobodys = await engine.start('T-1', undefined, 'web');
    assert.equal((await fetch(`${base}/journeys/T-1/instances/${nobodys.id}`, { headers: kim })).status, 404);
  });
});

test('a host signs a session in and out itself, and signing out ends its streams at once', async () => {
  await serve({}, async (base, { engine }) => {
    const s1 = { 'x-session': 's1' };
    const started = await (await fetch(`${base}/journeys/T-1/instances`, { method: 'POST', headers: s1 })).json();
    const url = base + started.links.self.href;
    await engine.signIn('s1', { user: 'kim', level: 'bankid' });
    const session = await engine.openSession({ session: 's1' });
    assert.deepEqual([session.user, session.level], ['kim', 'bankid']);
    assert.ok(Math.abs(Date.now() - session.signedInAt!) < 5_000);
    await assert.rejects(engine.signIn('s1', { user: 'robin' }), { status: 401 });
    await assert.rejects(engine.signIn('s1', { user: '' }), TypeError);
    // Another session of the same user keeps its stream.
    const [mine, others] = await Promise.all([fetch(`${url}/changes`, { headers: s1 }), fetch(`${url}/changes`, { headers: { 'x-session': 's2', 'x-user': 'kim' } })]);
    const at = Date.now();
    await engine.signOut('s1');
    await mine.text();
    assert.ok(Date.now() - at < 5_000, 'before the next keep-alive');
    assert.equal((await fetch(url, { headers: s1 })).status, 401);
    await assert.rejects(engine.signIn('s1', { user: 'kim' }), { status: 401 });
    const reader = others.body!.getReader();
    assert.equal((await reader.read()).done, false);
    await reader.cancel();
    // A session that has started nothing can be ended too.
    await engine.signOut('s3');
    assert.equal((await fetch(url, { headers: { 'x-session': 's3', 'x-user': 'kim' } })).status, 401);
  });
});

test('a host must choose who may reach an instance', async () => {
  const unused = { ...options, databaseUrl: 'postgres://unused' };
  await assert.rejects(createEngine(unused), /choose who may reach an instance/);
  await assert.rejects(createEngine({ ...unused, open: false }), /choose who may reach an instance/);
  await assert.rejects(createEngine({ ...unused, open: true, identify: () => null }), /not both/);
});

test('access rules need identify', async () => {
  await assert.rejects(createEngine({ ...options, databaseUrl: 'postgres://unused', open: true, access: () => true }), /need identify/);
  await assert.rejects(createEngine({ ...options, databaseUrl: 'postgres://unused', open: true, healthAccess: () => true }), /need identify/);
});
