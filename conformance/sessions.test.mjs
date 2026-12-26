// Black-box conformance tests for sessions and access: see "Sessions and access" in
// engines/README.md. conformance/run.sh runs them against a host started with SESSIONS=gateway, which
// trusts a Journey-Session header signed with SESSION_SECRET, as a gateway in front of the engine would send.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';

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
  // Whom the simulated BankID service identifies, which signs the session in.
  const kim = person('test-testsson');
  const session = person('test-testsson');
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

// Sign-in and sign-out, with J-910, whose side effect signs in whoever its form names.
const signIn = (rep, who, user, level = 'weak', event = 'sign-in') => fire(rep, event, who, { who: user, level });

test('a side effect signs its session in, and every instance in it is then the user\'s', async () => {
  const me = person();
  const other = await start('J-014', me);
  const rep = await start('J-910', me);
  await expectNone(rep, person('sign-in-ana'));
  const res = await signIn(rep, me, 'sign-in-ana');
  assert.deepEqual([res.status, res.body.state, res.body.context.signedIn], [200, 'signed-in', true]);
  for (const r of [rep, other]) {
    await expectAccess(r, person('sign-in-ana'));
    await expectAccess(r, me);
    await expectNone(r, person('sign-in-robin'));
  }
});

test('signing in as another user is a failed side effect, and changes nothing', async () => {
  const me = person();
  const rep = await start('J-910', me);
  await signIn(rep, me, 'refuse-kim');
  await fire(rep, 'back', me);
  const refused = await signIn(rep, me, 'refuse-robin');
  assert.deepEqual([refused.status, refused.body.state], [200, 'refused']);
  await fire(rep, 'back', me);
  expectProblem(await signIn(rep, me, 'refuse-robin', 'weak', 'strict'), 502, 'invoke-failed');
  // Nor is one without a user a sign-in.
  assert.equal((await signIn(rep, me, '')).body.state, 'refused');
  await expectAccess(rep, person('refuse-kim'));
  await expectNone(rep, person('refuse-robin'));
  // The user a gateway names counts too, before the engine has stored the session.
  const named = person('refuse-kim');
  await fire(rep, 'back', me);
  assert.equal((await signIn(rep, named, 'refuse-robin')).body.state, 'refused');
});

test('a sign-in whose side effect runs out of time is not one', async () => {
  const me = person();
  const rep = await start('J-910', me);
  assert.equal((await signIn(rep, me, 'late-kim', 'too-slow')).body.state, 'refused');
  await new Promise((r) => setTimeout(r, 1000));
  await expectNone(rep, person('late-kim'));
});

test('of two people signing in to one session at once, one does, and the other\'s step is not saved', async () => {
  const me = person();
  const reps = [await start('J-910', me), await start('J-910', me)];
  const users = ['race-kim', 'race-robin'];
  const results = await Promise.all(reps.map((rep, i) => signIn(rep, me, users[i], 'slow')));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 401], JSON.stringify(results.map((r) => r.body)));
  const lost = results.findIndex((r) => r.status === 401);
  expectProblem(results[lost], 401, 'no-session');
  const after = await call('GET', reps[lost].links.self.href, me);
  assert.deepEqual([after.body.state, after.headers.get('etag')], ['start', '"v1"']);
  await expectAccess(reps[lost], person(users[1 - lost]));
  await expectNone(reps[lost], person(users[lost]));
});

test('a guard sees when and how strongly the session that acts signed in', async () => {
  const me = person();
  const rep = await start('J-910', me);
  const strong = await signIn(rep, me, 'guard-kim', 'strong', 'sign-in-decide');
  assert.equal(strong.body.state, 'strong');
  await fire(rep, 'back', me);
  // The step is drawn for the session as the event left it, and for whoever reads it.
  const weak = await signIn(rep, me, 'guard-kim', 'weak', 'sign-in-decide');
  assert.equal(weak.body.state, 'signed-in');
  assert.ok(weak.body.actions.secret);
  const elsewhere = person('guard-kim');
  assert.equal((await call('GET', rep.links.self.href, elsewhere)).body.actions.secret, undefined);
  expectProblem(await fire(rep, 'secret', elsewhere), 422, 'guard-failed');
  await new Promise((r) => setTimeout(r, 3100));
  assert.equal((await call('GET', rep.links.self.href, me)).body.actions.secret, undefined);
  expectProblem(await fire(rep, 'secret', me), 422, 'guard-failed');
  // Signing in again is enough.
  await fire(rep, 'back', me);
  await signIn(rep, me, 'guard-kim');
  assert.equal((await fire(rep, 'secret', me)).body.state, 'secret');
});

test('a caller goes on by the sign-in of the session that ended the journey it called', async () => {
  for (const [level, outcome] of [['strong', 'trusted'], ['weak', 'untrusted']]) {
    const me = person();
    const rep = await start('J-911', me);
    const called = (await call('GET', (await fire(rep, 'ask', me)).body.links.call.href, me)).body;
    await signIn(called, me, 'caller-kim', level);
    assert.equal((await fire(called, 'done', me)).status, 200);
    assert.equal((await call('GET', rep.links.self.href, me)).body.state, outcome);
  }
});

test('signing out ends the session and its streams at once, and its user keeps the instances', async () => {
  const me = person();
  const rep = await start('J-910', me);
  const other = await start('J-014', me);
  await signIn(rep, me, 'out-kim');
  await fire(rep, 'back', me);
  const kim = person('out-kim');
  const open = (who) => fetch(`${BASE}${other.links.self.href}/changes`, { headers: { Accept: 'text/event-stream', 'Journey-Session': sign(who) } });
  const [mine, theirs] = await Promise.all([open(me), open(kim)]);
  const reader = theirs.body.getReader();
  await reader.read();
  const at = Date.now();
  const left = await fire(rep, 'sign-out', me);
  assert.deepEqual([left.status, left.body.state], [200, 'left']);
  await mine.text();
  assert.ok(Date.now() - at < 5000, 'before the next keep-alive');
  const still = await Promise.race([reader.read().then(() => 'ended or changed'), new Promise((r) => setTimeout(r, 300, 'open'))]);
  assert.equal(still, 'open');
  await reader.cancel();
  for (const res of Object.values(await reach(other, me))) expectProblem(res, 401, 'no-session');
  expectProblem(await call('POST', '/journeys/J-014/instances', me), 401, 'no-session');
  await expectAccess(other, kim);
});

test("erasing a person takes the instances of all their sessions, which end, and nobody else's", async () => {
  const user = randomUUID();
  const [web, app, other, staff] = [person(user), person(user), person(randomUUID()), person()];
  const mine = [await start('J-900', web), await start('J-900', app)];
  const kept = await start('J-900', other);
  const erasing = await start('J-916', staff, { user });
  const res = await fire(erasing, 'erase', staff);
  assert.deepEqual(res.body.context.result, { erased: 2, postponed: [] });
  for (const rep of mine) expectProblem(await call('GET', rep.links.self.href, person(user)), 404, 'not-found');
  for (const who of [web, app]) expectProblem(await call('POST', '/journeys/J-900/instances', who, { body: {} }), 401, 'no-session');
  await expectAccess(kept, other);
});

// A key's place among all keys, from 0 to 9999, as every engine must work it out: see "Gradual release"
// in engines/README.md.
const place = (key) => createHash('sha256').update(`J-919@2:${key}`).digest().readUInt32BE(0) % 10_000;
const versionAt = (share, key) => (place(key) < share * 100 ? 2 : 1);
const release = async (share) => {
  const staff = person('staff');
  const rep = await start('J-921', staff, { journey: 'J-919', share, by: 'staff', reason: 'A test' });
  assert.equal((await fire(rep, 'release', staff)).status, 200);
};

test('a person stays on the version they were given, in any session, and raising the share only adds people', async () => {
  const users = Array.from({ length: 24 }, () => randomUUID());
  const versions = () => Promise.all(users.map(async (u) => (await start('J-919', person(u))).version));
  await release(30);
  const first = await versions();
  assert.deepEqual(first, users.map((u) => versionAt(30, u)));
  assert.deepEqual(await versions(), first);
  await release(62.5);
  const more = await versions();
  assert.deepEqual(more, users.map((u) => versionAt(62.5, u)));
  assert.ok(first.every((v, i) => more[i] >= v));
  await release(0);
  assert.ok((await versions()).every((v) => v === 1));
});

test('an anonymous session decides by itself, and a key the host gives comes before both', async () => {
  await release(50);
  for (let i = 0; i < 12; i++) {
    const who = person();
    assert.equal((await start('J-919', who)).version, versionAt(50, who.session));
    const key = randomUUID();
    assert.equal((await start('J-919', { ...person(`u-${i}`), key })).version, versionAt(50, key));
  }
  await release(0);
});

test('a journey that is called or gone on to chooses its version for the same person', async () => {
  await release(50);
  const linked = async (rep, link, who) => (await call('GET', rep.links[link].href, who)).body.version;
  for (let i = 0; i < 8; i++) {
    const user = randomUUID();
    for (const [who, by] of [[person(user), user], [{ ...person(user), key: `device-${user}` }, `device-${user}`]]) {
      const rep = await start('J-920', who, { name: 'Kim' });
      const calling = (await fire(rep, 'call', who)).body;
      assert.equal(await linked(calling, 'call', who), versionAt(50, by));
      const done = (await fire(await start('J-920', who), 'finish', who)).body;
      assert.equal(await linked(done, 'next', who), versionAt(50, by));
    }
    // Someone who signs in with the step that leads there is known by who they are.
    const anonymous = person();
    const signedIn = (await fire(await start('J-920', anonymous, { who: user }), 'sign-in', anonymous)).body;
    assert.equal(await linked(signedIn, 'next', anonymous), versionAt(50, user));
  }
  await release(0);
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
