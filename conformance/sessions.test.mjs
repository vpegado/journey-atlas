// Black-box conformance tests for sessions and access: see "Sessions and access" in
// engines/README.md. conformance/run.sh runs them against a host started with SESSION_SECRET, which
// trusts a Journey-Session header signed with it, as a gateway in front of the engine would send.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';

const BASE = process.env.BASE_URL ?? 'http://localhost:4001';
const SECRET = process.env.SESSION_SECRET;
const PROBLEM = 'https://atlas.example.com/problems/';

const inAnHour = () => Math.floor(Date.now() / 1000) + 3600;
function sign(caller, secret = SECRET) {
  const payload = Buffer.from(JSON.stringify(caller)).toString('base64url');
  return `${payload}.${createHmac('sha256', secret).update(payload).digest('hex')}`;
}
/** Someone with a session of their own, signed in as `user` if given. */
const person = (user) => ({ session: randomUUID(), ...(user ? { user } : {}), exp: inAnHour() });

async function call(method, path, who, { body, headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      Accept: 'application/vnd.journey-atlas+json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(who ? { 'Journey-Session': typeof who === 'string' ? who : sign(who) } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}

const start = async (journey, who, body) => {
  const res = await call('POST', `/journeys/${journey}/instances`, who, { body });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
};
const fire = (rep, event, who, body = {}, headers = {}) => call('POST', `${rep.links.self.href}/events/${event}`, who, { body, headers });
const stream = { headers: { Accept: 'text/event-stream' } };

/** The first event of an instance's change stream, or its status when it is refused. */
async function changes(rep, who) {
  const res = await fetch(`${BASE}${rep.links.self.href}/changes`, { headers: { Accept: 'text/event-stream', 'Journey-Session': sign(who) } });
  if (res.status !== 200) return res.status;
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  while (!text.includes('\n\n')) text += (await reader.read()).value;
  await reader.cancel();
  return text;
}

/** Every way to an instance, and what each answers this caller. */
async function reach(rep, who) {
  const self = rep.links.self.href;
  return {
    read: await call('GET', self, who),
    history: await call('GET', `${self}/history`, who),
    changes: await call('GET', `${self}/changes`, who, stream),
    event: await fire(rep, 'no-such-event', who),
  };
}

function expectProblem(res, status, slug, what = '') {
  assert.equal(res.status, status, `${what} ${JSON.stringify(res.body)}`);
  assert.equal(res.body.type, PROBLEM + slug, what);
}

async function expectAccess(rep, who) {
  assert.equal((await call('GET', rep.links.self.href, who)).status, 200);
  assert.equal((await call('GET', rep.links.history.href, who)).status, 200);
  assert.match(await changes(rep, who), /event: ?change/);
  // Reached the instance: the event is what is refused.
  assert.equal((await fire(rep, 'no-such-event', who)).status, 409);
}

async function expectNone(rep, who) {
  // The same answer, word for word, as for an instance that does not exist.
  const missing = { ...rep, links: { self: { href: rep.links.self.href.replace(rep.instance, '0'.repeat(16)) } } };
  const [refused, absent] = [await reach(rep, who), await reach(missing, who)];
  for (const [way, res] of Object.entries(refused)) {
    expectProblem(res, 404, 'not-found', way);
    assert.deepEqual(res.body, JSON.parse(JSON.stringify(absent[way].body).replaceAll('0'.repeat(16), rep.instance)), way);
  }
}

test('an instance is for its own session, and for no other anonymous one', async () => {
  const me = person();
  const rep = await start('J-014', me);
  await expectAccess(rep, me);
  await expectNone(rep, person());
});

test('an instance is for its user in any of their sessions, and for no other user', async () => {
  const rep = await start('J-014', person('kim'));
  await expectAccess(rep, person('kim'));
  await expectNone(rep, person('robin'));
  await expectNone(rep, person());
});

test('without a valid session every instance URL is 401, whether or not the instance exists', async () => {
  const me = person();
  const rep = await start('J-014', me);
  const missing = { ...rep, links: { self: { href: '/journeys/J-014/instances/nope' } } };
  const invalid = {
    none: null,
    'not signed': 'nonsense',
    'signed with another secret': sign(me, 'another secret'),
    'signed for other content': `${sign(person('kim')).split('.')[0]}.${sign(me).split('.')[1]}`,
    expired: { ...me, exp: Math.floor(Date.now() / 1000) - 1 },
  };
  for (const [what, who] of Object.entries(invalid)) {
    for (const target of [rep, missing]) {
      for (const [way, res] of Object.entries(await reach(target, who))) {
        expectProblem(res, 401, 'no-session', `${what}, ${way}`);
        assert.ok(res.headers.get('www-authenticate'), way);
      }
    }
    expectProblem(await call('POST', '/journeys/J-014/instances', who), 401, 'no-session', `${what}, start`);
  }
  // Which journeys there are is no secret.
  assert.equal((await call('GET', '/journeys')).status, 200);
  assert.equal((await call('GET', '/journeys/J-014')).status, 200);
});

test('a session that signs in keeps its instances, which are then the user\'s, and keeps that user', async () => {
  const anonymous = person();
  const rep = await start('J-014', anonymous);
  await expectNone(rep, person('ana'));
  const signedIn = { ...anonymous, user: 'ana' };
  await expectAccess(rep, signedIn);
  await expectAccess(rep, person('ana'));
  // The session remembers its user when a request does not name one, and refuses another.
  const other = await start('J-014', person('ana'));
  await expectAccess(other, anonymous);
  const asRobin = { ...anonymous, user: 'robin' };
  for (const res of Object.values(await reach(rep, asRobin))) expectProblem(res, 401, 'no-session');
  expectProblem(await call('POST', '/journeys/J-014/instances', asRobin), 401, 'no-session');
  await expectAccess(rep, person('ana'));
});

test('a refusal comes before a stale If-Match is answered with the step', async () => {
  const me = person();
  const rep = await start('J-014', me);
  const stale = { 'If-Match': '"v9"' };
  assert.equal((await fire(rep, 'save', me, {}, stale)).status, 412);
  const refused = await fire(rep, 'save', person(), {}, stale);
  expectProblem(refused, 404, 'not-found');
});

test('a refused read leaves the timer running', async () => {
  // J-900 expires after 2 s; an app that can draw nothing would pause it.
  const me = person();
  const rep = await start('J-900', me, { count: 1 });
  expectProblem(await call('GET', rep.links.self.href, person(), { headers: { 'Journey-Components': 'Nothing@1' } }), 404, 'not-found');
  await new Promise((r) => setTimeout(r, 2600));
  assert.equal((await call('GET', rep.links.self.href, me)).body.state, 'expired');
});

test('the journey a final state goes on to belongs to the same session', async () => {
  const kim = person('kim-then');
  const session = person('kim-then');
  const rep = await start('J-015', session);
  let at = (await fire(rep, 'other-device', session)).body;
  // Another session of the same user ends it: what follows still belongs to the first.
  for (let i = 0; i < 3; i++) at = (await fire(rep, 'collect', kim)).body;
  assert.equal(at.state, 'identified');
  const next = await call('GET', at.links.next.href, session);
  assert.equal(next.status, 200);
  await expectAccess(next.body, kim);
  await expectNone(next.body, person('robin'));
  const [entry] = (await call('GET', next.body.links.history.href, session)).body.entries;
  assert.equal(entry.actor, kim.session);
});

test('a called journey belongs to its caller\'s session', async () => {
  const me = person();
  const rep = await start('J-018', me);
  const composing = (await fire(rep, 'compose', me)).body;
  const called = await call('GET', composing.links.call.href, me);
  assert.equal(called.status, 200, JSON.stringify(called.body));
  await expectAccess(called.body, me);
  await expectNone(called.body, person());
});

test('history says which session acted, and system for a timer', async () => {
  const first = person('ana-history');
  const second = person('ana-history');
  const rep = await start('J-900', first, { count: 1 });
  assert.equal((await fire(rep, 'ping', second)).status, 200);
  await new Promise((r) => setTimeout(r, 2600));
  const { entries } = (await call('GET', rep.links.history.href, first)).body;
  assert.deepEqual(entries.map((e) => [e.event, e.actor]), [['start', first.session], ['ping', second.session], [entries[2].event, 'system']]);
});

test('what one person sees is not kept for the next', async () => {
  const me = person();
  const rep = await start('J-014', me);
  for (const path of [rep.links.self.href, rep.links.history.href]) {
    assert.equal((await call('GET', path, me)).headers.get('cache-control'), 'no-store', path);
  }
});

test('the health dashboard is closed unless the host opens it', async () => {
  expectProblem(await call('GET', '/health', person('kim')), 403, 'forbidden');
  expectProblem(await call('GET', '/health'), 403, 'forbidden');
});
