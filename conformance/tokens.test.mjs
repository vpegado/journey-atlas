// Black-box conformance tests for the session tokens the hosts issue: see "Tokens" in
// engines/README.md. conformance/run.sh runs them against a host started with SESSIONS=tokens.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const BASE = process.env.BASE_URL ?? 'http://localhost:4001';
const TTL_MS = Number(process.env.SESSION_TTL_MS);

async function call(method, path, token, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      Accept: 'application/vnd.journey-atlas+json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null, token: res.headers.get('journey-token') };
}

const slug = (res) => [res.status, res.body?.type?.split('/').pop()];

async function anonymous() {
  const res = await call('POST', '/sessions');
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.match(res.body.token, /^[\w-]{43}$/);
  return res.body.token;
}

const start = async (journey, token, body = {}) => {
  const res = await call('POST', `/journeys/${journey}/instances`, token, body);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
};
const fire = (rep, event, token) => call('POST', `${rep.links.self.href}/events/${event}`, token, {});
const read = (rep, token) => call('GET', rep.links.self.href, token);

/** Walks J-015 to its end: the answer to its last check, and the token to use from then on. */
async function identify(token, scenario = 'complete') {
  let at = await fire(await start('J-015', token, { bankid: { scenario } }), 'other-device', token);
  for (let i = 0; i < 3; i++) {
    assert.equal(at.token, null, 'only a sign-in replaces the token');
    at = await fire(at.body, 'collect', token);
  }
  return at;
}

test('a token opens its own session, and anything else is no session', async () => {
  const [mine, other] = [await anonymous(), await anonymous()];
  assert.notEqual(mine, other);
  const rep = await start('J-014', mine);
  assert.equal((await read(rep, mine)).status, 200);
  assert.deepEqual(slug(await read(rep, other)), [404, 'not-found']);
  for (const token of [null, 'nonsense', `${mine.slice(0, -1)}_x`, "' OR 1=1 --"]) {
    assert.deepEqual(slug(await read(rep, token)), [401, 'no-session'], String(token));
    assert.deepEqual(slug(await call('POST', '/journeys/J-014/instances', token, {})), [401, 'no-session'], String(token));
  }
  // A gateway's header means nothing here.
  const forged = await fetch(BASE + rep.links.self.href, { headers: { 'Journey-Session': 'e30.00' } });
  assert.equal(forged.status, 401);
});

test('signing in with BankID replaces the token, and keeps the session and what it started', async () => {
  const before = await anonymous();
  const invoice = await start('J-014', before);
  const done = await identify(before);
  assert.deepEqual([done.status, done.body.state], [200, 'identified']);
  assert.match(done.token, /^[\w-]{43}$/);
  // One planted on someone before they sign in is worth nothing after.
  assert.deepEqual(slug(await read(invoice, before)), [401, 'no-session']);
  assert.equal((await read(invoice, done.token)).status, 200);
  assert.equal((await call('GET', done.body.links.next.href, done.token)).status, 200);
  // The same session acts, though its token changed.
  const saved = await fire(invoice, 'save', done.token);
  const { entries } = (await call('GET', (await read(invoice, done.token)).body.links.history.href, done.token)).body;
  const [first] = (await call('GET', done.body.links.history.href, done.token)).body.entries;
  assert.ok([200, 422].includes(saved.status));
  assert.equal(entries[0].actor, first.actor);
  assert.equal(entries[0].actor.includes(before) || entries[0].actor.includes(done.token), false, 'history does not show the token');
});

test('someone reaches their journeys from another session once signed in, and no one else does', async () => {
  const mine = (await identify(await anonymous())).token;
  const invoice = await start('J-014', mine);
  const phone = await anonymous();
  assert.equal((await read(invoice, phone)).status, 404);
  assert.equal((await read(invoice, (await identify(phone)).token)).status, 200);
  const other = await identify(await anonymous(), 'otherPerson');
  assert.equal(other.body.context.identity.name, 'Prov Provsson');
  assert.deepEqual(slug(await read(invoice, other.token)), [404, 'not-found']);
});

test('a session that is someone\'s already refuses another person, and says so', async () => {
  const token = (await identify(await anonymous())).token;
  const refused = await identify(token, 'otherPerson');
  assert.deepEqual([refused.status, refused.body.state, refused.token], [200, 'failed', null]);
  assert.match(refused.body.view.props.message, /already signed in as someone else/);
  assert.equal(refused.body.context.identity ?? null, null);
  // The same person may sign in again, which replaces the token again.
  const again = await identify(token);
  assert.ok(again.token);
  assert.equal((await read(again.body, token)).status, 401);
  assert.equal((await read(again.body, again.token)).status, 200);
});

test('signing out ends the session, and can be asked for without one', async () => {
  const token = (await identify(await anonymous())).token;
  const invoice = await start('J-014', token);
  assert.equal((await call('DELETE', '/sessions/current', token)).status, 204);
  assert.deepEqual(slug(await read(invoice, token)), [401, 'no-session']);
  assert.equal((await call('DELETE', '/sessions/current', token)).status, 204);
  assert.equal((await call('DELETE', '/sessions/current')).status, 204);
  assert.equal((await read(invoice, (await identify(await anonymous())).token)).status, 200);
});

test('signing out works before the session has started anything', async () => {
  const token = await anonymous();
  assert.equal((await call('DELETE', '/sessions/current', token)).status, 204);
  assert.equal((await call('POST', '/journeys/J-014/instances', token, {})).status, 401);
});

test('a token expires, and the instances stay', async () => {
  const token = (await identify(await anonymous())).token;
  const invoice = await start('J-014', token);
  await new Promise((r) => setTimeout(r, TTL_MS + 100));
  assert.deepEqual(slug(await read(invoice, token)), [401, 'no-session']);
  // Issuing one clears out expired ones, and not the rest.
  const fresh = await anonymous();
  assert.equal((await read(invoice, (await identify(fresh)).token)).status, 200);
});
