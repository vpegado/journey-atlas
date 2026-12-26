// Black-box conformance tests for a journey runtime engine. Every engine must pass them.
// Run through ./conformance/run.sh <engine>, or directly: BASE_URL=http://localhost:4001 node --test conformance/
// The engine must be started with conformance/journeys and conformance/copy.json loaded.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const BASE = process.env.BASE_URL ?? 'http://localhost:4001';
const MEDIA = 'application/vnd.journey-atlas+json';
const PROBLEM = 'https://atlas.example.com/problems/';

async function call(method, path, { body, headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { Accept: MEDIA, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}

const start = (journey, body, headers) => call('POST', `/journeys/${journey}/instances`, { body, headers });
const fire = (rep, event, body = {}, headers = {}) =>
  call('POST', `/journeys/${rep.journey}/instances/${rep.instance}/events/${event}`, { body, headers });

function expectProblem(res, status, slug) {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.match(res.headers.get('content-type'), /^application\/problem\+json/);
  assert.equal(res.body.type, PROBLEM + slug);
  assert.equal(res.body.status, status);
}

function expectState(res, status, state) {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.equal(res.body.state, state);
}

const CLIENT = { 'client.name': 'Acme AB', 'client.email': 'billing@acme.example' };
const INVOICE = { 'invoice.lines': [{ description: 'Design work', amount: 12500 }], 'invoice.amount': 12500, 'invoice.dueDate': '2026-12-31' };

// Walks J-014 to confirm-details and returns the representation there.
async function toConfirm(client = CLIENT, headers = {}) {
  const s = await start('J-014', undefined, headers);
  const c = await fire(s.body, 'save', client, headers);
  expectState(c, 200, 'create-invoice');
  const d = await fire(c.body, 'next', INVOICE, headers);
  expectState(d, 200, 'confirm-details');
  return d;
}

test('lists and describes journeys', async () => {
  const list = await call('GET', '/journeys');
  assert.equal(list.status, 200);
  assert.match(list.headers.get('content-type'), /^application\/vnd\.journey-atlas\+json/);
  const ids = list.body.journeys.map((j) => j.id);
  assert.ok(ids.includes('J-014') && ids.includes('J-900'));

  const j = await call('GET', '/journeys/J-014');
  assert.equal(j.status, 200);
  assert.equal(j.body.id, 'J-014');
  assert.equal(j.body.version, 12);
  assert.equal(j.body.initial, 'add-client');
  assert.deepEqual([...j.body.states].sort(), ['abandoned', 'add-client', 'confirm-details', 'create-invoice', 'invoice-sent', 'send-failed']);
  assert.deepEqual(j.body.links.instances, { href: '/journeys/J-014/instances', method: 'POST' });
});

test('a journey\'s path names it in URLs as its id does, and the representation gives its path and stage', async () => {
  const list = await call('GET', '/journeys');
  const paths = Object.fromEntries(list.body.journeys.map((j) => [j.id, j.path]));
  assert.equal(paths['J-015'], 'identify-with-bankid');
  // A journey without a path is found at its id.
  assert.equal(paths['J-900'], 'J-900');
  const j = await call('GET', '/journeys/identify-with-bankid');
  assert.equal(j.status, 200);
  assert.equal(j.body.id, 'J-015');
  assert.equal(j.body.path, 'identify-with-bankid');

  const s = await start('identify-with-bankid');
  expectState(s, 201, 'choose-device');
  assert.equal(s.body.journey, 'J-015');
  assert.equal(s.body.path, 'identify-with-bankid');
  assert.equal(s.body.stage, 'choose');
  // Links still use the id.
  assert.equal(s.body.links.self.href, `/journeys/J-015/instances/${s.body.instance}`);
  const byPath = `/journeys/identify-with-bankid/instances/${s.body.instance}`;
  expectState(await call('GET', byPath), 200, 'choose-device');
  const waiting = await call('POST', `${byPath}/events/other-device`, { body: {} });
  expectState(waiting, 200, 'waiting-qr');
  assert.equal(waiting.body.stage, 'approve');
  assert.equal((await call('GET', `${byPath}/history`)).body.entries.length, 2);

  // A state in no stage has none.
  const other = await start('J-900');
  assert.equal(other.body.path, 'J-900');
  assert.equal(other.body.stage, null);
  // An instance is only found under its own journey, by id or path.
  expectProblem(await call('GET', `/journeys/mail/instances/${s.body.instance}`), 404, 'not-found');
  expectProblem(await call('GET', '/journeys/no-such-path'), 404, 'not-found');
});

test('unknown resources are 404 problems', async () => {
  expectProblem(await call('GET', '/journeys/J-404'), 404, 'not-found');
  expectProblem(await call('GET', '/journeys/J-014/instances/nope'), 404, 'not-found');
  expectProblem(await call('POST', '/journeys/J-404/instances'), 404, 'not-found');
  expectProblem(await call('POST', '/journeys/J-014/instances/nope/events/save', { body: {} }), 404, 'not-found');
  expectProblem(await call('GET', '/elsewhere'), 404, 'not-found');
});

test('only the journey media type is served', async () => {
  expectProblem(await call('GET', '/journeys', { headers: { Accept: 'text/html' } }), 406, 'not-acceptable');
  assert.equal((await call('GET', '/journeys', { headers: { Accept: 'application/json' } })).status, 200);
  assert.equal((await call('GET', '/journeys', { headers: { Accept: '*/*' } })).status, 200);
});

test('starting an instance returns the initial step', async () => {
  const res = await start('J-014');
  expectState(res, 201, 'add-client');
  const rep = res.body;
  assert.equal(res.headers.get('location'), `/journeys/J-014/instances/${rep.instance}`);
  assert.equal(res.headers.get('etag'), '"v1"');
  assert.equal(res.headers.get('content-language'), 'en');
  assert.match(res.headers.get('vary'), /Accept-Language/i);
  assert.equal(rep.journey, 'J-014');
  assert.equal(rep.version, 12);
  assert.equal(rep.outcome, undefined);
  assert.deepEqual(rep.context, {});
  assert.equal(rep.view.component, 'Form@3');
  assert.equal(rep.view.props.title, 'Who is the invoice for?');
  assert.equal(rep.view.props.submit.props.label, 'Save');
  assert.equal(rep.view.props.submit.props.action, 'save');
  assert.equal(rep.view.children[0].props.bind, 'client.name');
  assert.equal(rep.view.children[0].props.label, 'Client name');
  // save is guarded, but the step has input fields, so it is offered.
  assert.deepEqual(rep.actions, { save: { method: 'POST', href: `/journeys/J-014/instances/${rep.instance}/events/save` } });
  assert.deepEqual(rep.links, {
    self: { href: `/journeys/J-014/instances/${rep.instance}` },
    journey: { href: '/journeys/J-014' },
    history: { href: `/journeys/J-014/instances/${rep.instance}/history` },
  });

  const again = await call('GET', rep.links.self.href);
  expectState(again, 200, 'add-client');
  assert.equal(again.headers.get('etag'), '"v1"');
});

test('initial context must be declared by the journey', async () => {
  const ok = await start('J-900', { count: 2, who: 'me' });
  expectState(ok, 201, 'waiting');
  assert.deepEqual(ok.body.context, { count: 2, who: 'me' });
  expectProblem(await start('J-900', { secret: true }), 422, 'invalid-context');
  expectProblem(await start('J-900', [1, 2]), 400, 'bad-request');
  expectProblem(await start('J-900', '{not json'), 400, 'bad-request');
});

test('a client may set only the initial context the journey lists in startContext', async () => {
  const refused = async (journey, context, paths) => {
    const res = await start(journey, context);
    expectProblem(res, 422, 'invalid-context');
    assert.equal(res.body.detail, `A client may not set: ${paths}`);
  };
  // Who someone is comes from identifying them, never from a client.
  await refused('J-018', { identity: { name: 'Test Testsson' } }, 'identity');
  await refused('J-906', { name: 'Kim', answer: { text: 'yes' } }, 'answer');
  // A path allows what is at it and inside it, and nothing beside or above it.
  await refused('J-018', { mail: { scenario: 'error', signedIn: 'yes' } }, 'mail.signedIn');
  await refused('J-018', { mail: 'error' }, 'mail');
  await refused('J-018', { 'mail': { 'scenario.more': 'error' } }, 'mail.scenario.more');
  expectState(await start('J-018', { mail: { scenario: { any: 'value' } } }), 201, 'inbox');
  // A journey that lists nothing takes nothing.
  await refused('J-014', { client: { name: 'Acme AB' } }, 'client');
  expectState(await start('J-014', {}), 201, 'add-client');
});

test('a step leaves out the sensitive values its view does not name', async () => {
  const context = {
    person: { name: 'Kim', number: '19900101-0017' },
    account: { holder: 'Kim', number: '1234' },
    cards: [{ code: '999' }],
    note: 'hello',
  };
  // Personal values are sent. Of the sensitive ones, only what a field shows is, and copy that needs one has it filled in.
  // A mark inside a list covers all of the list.
  const ask = await start('J-912', context);
  expectState(ask, 201, 'ask');
  assert.equal(ask.body.view.props.title, 'Whose is 19900101-0017?');
  assert.deepEqual(ask.body.context, { person: { name: 'Kim' }, account: { holder: 'Kim' }, note: 'hello' });
  assert.deepEqual((await call('GET', ask.body.links.self.href)).body.context, ask.body.context);

  // A step the app cannot draw shows nothing, so it is sent none of them.
  const fallback = await call('GET', ask.body.links.self.href, { headers: { 'Journey-Components': 'Button@1' } });
  assert.equal(fallback.body.view, null);
  assert.deepEqual(fallback.body.context, { person: { name: 'Kim' }, note: 'hello' });

  // What was left out is still there: the next step shows it.
  const check = await fire(ask.body, 'next', { 'account.holder': 'Robin' });
  expectState(check, 200, 'check');
  assert.deepEqual(check.body.context, { person: context.person, note: 'hello' });
  const done = await fire(check.body, 'finish', {});
  expectState(done, 200, 'done');
  assert.deepEqual(done.body.context, { person: { name: 'Kim' }, note: 'hello' });
});

test('copy is negotiated from Accept-Language', async () => {
  const sv = await start('J-014', undefined, { 'Accept-Language': 'sv-SE, sv;q=0.9, en;q=0.5' });
  assert.equal(sv.headers.get('content-language'), 'sv');
  assert.equal(sv.body.view.props.title, 'Vem är fakturan till?');
  assert.equal(sv.body.view.props.submit.props.label, 'Spara');

  const path = sv.body.links.self.href;
  const byWeight = await call('GET', path, { headers: { 'Accept-Language': 'en;q=0.4, sv;q=0.8' } });
  assert.equal(byWeight.headers.get('content-language'), 'sv');
  const regional = await call('GET', path, { headers: { 'Accept-Language': 'en-GB' } });
  assert.equal(regional.headers.get('content-language'), 'en');
  const unsupported = await call('GET', path, { headers: { 'Accept-Language': 'fi-FI, de;q=0.5' } });
  assert.equal(unsupported.headers.get('content-language'), 'en');
  assert.equal(unsupported.body.view.props.title, 'Who is the invoice for?');
});

test('input is checked against the step fields', async () => {
  const { body: rep } = await start('J-014');
  let res = await fire(rep, 'save', { 'client.email': 'a@b.example' });
  expectProblem(res, 422, 'invalid-input');
  assert.deepEqual(res.body.errors, [{ field: 'client.name', message: 'is required' }]);

  res = await fire(rep, 'save', { ...CLIENT, 'invoice.amount': 5 });
  expectProblem(res, 422, 'invalid-input');
  assert.deepEqual(res.body.errors, [{ field: 'invoice.amount', message: 'is not a field of this step' }]);

  res = await fire(rep, 'save', { 'client.name': 42 });
  expectProblem(res, 422, 'invalid-input');
  assert.deepEqual(res.body.errors, [{ field: 'client.name', message: 'must be a string' }]);

  expectProblem(await fire(rep, 'save', '[1]'), 400, 'bad-request');

  const after = await call('GET', rep.links.self.href);
  expectState(after, 200, 'add-client');
  assert.equal(after.headers.get('etag'), '"v1"');
});

test('a transition with checkRequired false leaves required fields unchecked', async () => {
  const { body: rep } = await start('J-903');
  for (const event of ['next', 'stay']) {
    const res = await fire(rep, event);
    expectProblem(res, 422, 'invalid-input');
    assert.deepEqual(res.body.errors, [{ field: 'name', message: 'is required' }]);
  }

  const back = await fire(rep, 'back');
  expectState(back, 200, 'start');
  assert.equal(back.body.context.name, undefined);

  // Values it is sent are still checked, and saved.
  const ask = await fire(back.body, 'ask');
  expectProblem(await fire(ask.body, 'back', { name: 42 }), 422, 'invalid-input');
  const kept = await fire(ask.body, 'back', { name: 'Ada' });
  expectState(kept, 200, 'start');
  assert.equal(kept.body.context.name, 'Ada');

  // anyState events too.
  const again = await start('J-903');
  const quit = await fire(again.body, 'quit');
  expectState(quit, 200, 'quit');
  assert.equal(quit.body.outcome, 'abandoned');
});

test('a failing guard rejects the event and saves nothing', async () => {
  const { body: rep } = await start('J-014');
  const res = await fire(rep, 'save', { 'client.name': 'Acme AB', 'client.email': 'not-an-email' });
  expectProblem(res, 422, 'guard-failed');
  assert.equal(res.body.guard, 'clientIsValid');
  const after = await call('GET', rep.links.self.href);
  expectState(after, 200, 'add-client');
  assert.deepEqual(after.body.context, {});
});

test('events outside the current state are refused', async () => {
  const { body: rep } = await start('J-014');
  expectProblem(await fire(rep, 'send'), 409, 'event-not-allowed');
  expectProblem(await fire(rep, 'timeout'), 409, 'event-not-allowed');
  expectProblem(await fire(rep, 'no-such-event'), 409, 'event-not-allowed');
});

test('the happy path ends in invoice-sent', async () => {
  const s = await start('J-014', undefined, { 'Journey-Channel': 'web' });
  const c = await fire(s.body, 'save', CLIENT, { 'If-Match': '"v1"', 'Journey-Channel': 'web' });
  expectState(c, 200, 'create-invoice');
  assert.equal(c.headers.get('etag'), '"v2"');
  assert.deepEqual(c.body.context, { client: { name: 'Acme AB', email: 'billing@acme.example' } });
  assert.equal(c.body.view.children[1].component, 'MoneyField@1');
  assert.equal(c.body.view.children[2].props.label, 'Due date');

  const d = await fire(c.body, 'next', INVOICE, { 'If-Match': '"v2"', 'Journey-Channel': 'web' });
  expectState(d, 200, 'confirm-details');
  assert.equal(d.body.context.invoice.dueDate, '2026-12-31');
  assert.deepEqual(Object.keys(d.body.actions).sort(), ['edit', 'edit-client', 'send']);
  assert.equal(d.body.view.props.title, 'Check your invoice');
  assert.equal(d.body.view.props.primaryAction.props.label, 'Send invoice');
  const summary = d.body.view.children[0];
  assert.equal(summary.component, 'SummaryList@2');
  assert.deepEqual(
    summary.children.map((c) => c.props),
    [
      { label: 'Client', value: 'client.name', action: { component: 'Button', props: { label: 'Change client', action: 'edit-client' } } },
      { label: 'Amount', value: 'invoice.amount', format: 'currency', currency: 'SEK' },
      { label: 'Due date', value: 'invoice.dueDate', format: 'date' },
    ],
  );

  const e = await fire(d.body, 'send', {}, { 'If-Match': '"v3"', 'Journey-Channel': 'web' });
  expectState(e, 200, 'invoice-sent');
  assert.equal(e.headers.get('etag'), '"v4"');
  assert.equal(e.body.outcome, 'success');
  assert.deepEqual(e.body.actions, {});
  assert.equal(e.body.context.invoice.status, 'sent');
  assert.equal(e.body.view.props.message, '12500 invoice sent to Acme AB');

  const sv = await call('GET', e.body.links.self.href, { headers: { 'Accept-Language': 'sv' } });
  assert.equal(sv.body.view.props.message, 'Faktura på 12500 skickad till Acme AB');

  expectProblem(await fire(e.body, 'edit'), 409, 'journey-finished');

  const history = await call('GET', e.body.links.history.href);
  assert.equal(history.status, 200);
  assert.deepEqual(
    history.body.entries.map(({ seq, event, from, to, channel }) => ({ seq, event, from, to, channel })),
    [
      { seq: 1, event: 'start', from: null, to: 'add-client', channel: 'web' },
      { seq: 2, event: 'save', from: 'add-client', to: 'create-invoice', channel: 'web' },
      { seq: 3, event: 'next', from: 'create-invoice', to: 'confirm-details', channel: 'web' },
      { seq: 4, event: 'send', from: 'confirm-details', to: 'invoice-sent', channel: 'web' },
    ],
  );
  for (const entry of history.body.entries) assert.ok(!Number.isNaN(Date.parse(entry.at)), entry.at);
});

test('a guard that fails on stored context hides its action', async () => {
  const s = await start('J-014');
  const c = await fire(s.body, 'save', CLIENT);
  const d = await fire(c.body, 'next', { 'invoice.lines': [{ description: 'Design work', amount: 100 }] });
  expectState(d, 200, 'confirm-details');
  assert.deepEqual(Object.keys(d.body.actions).sort(), ['edit', 'edit-client']);
  expectProblem(await fire(d.body, 'send'), 422, 'guard-failed');

  const back = await fire(d.body, 'edit');
  expectState(back, 200, 'create-invoice');
  const again = await fire(back.body, 'next', { 'invoice.amount': 100, 'invoice.dueDate': '2027-01-15' });
  expectState(again, 200, 'confirm-details');
  assert.deepEqual(Object.keys(again.body.actions).sort(), ['edit', 'edit-client', 'send']);
  assert.deepEqual(again.body.context.invoice.lines, [{ description: 'Design work', amount: 100 }]);
});

test('dates are checked', async () => {
  const s = await start('J-014');
  const c = await fire(s.body, 'save', CLIENT);
  for (const bad of ['2026-02-30', '31/12/2026', 20261231]) {
    const res = await fire(c.body, 'next', { ...INVOICE, 'invoice.dueDate': bad });
    expectProblem(res, 422, 'invalid-input');
    assert.deepEqual(res.body.errors, [{ field: 'invoice.dueDate', message: 'must be a date (YYYY-MM-DD)' }]);
  }
});

test('a failed side effect routes to onError, and retry returns', async () => {
  const d = await toConfirm({ 'client.name': 'Bad Co', 'client.email': 'billing@fail.example' });
  const failed = await fire(d.body, 'send');
  expectState(failed, 200, 'send-failed');
  assert.equal(failed.body.view.props.tone, 'critical');
  assert.equal(failed.body.view.props.message, 'We could not send the invoice. Your draft is saved.');
  assert.deepEqual(Object.keys(failed.body.actions), ['retry']);
  assert.equal(failed.body.context.invoice.status, undefined);
  const retried = await fire(failed.body, 'retry');
  expectState(retried, 200, 'confirm-details');
  const history = await call('GET', retried.body.links.history.href);
  assert.deepEqual(history.body.entries.slice(-2).map((e) => [e.event, e.to]), [['send', 'send-failed'], ['retry', 'confirm-details']]);
});

test('a stale If-Match gets 412 and the current step', async () => {
  const { body: rep } = await start('J-014');
  const moved = await fire(rep, 'save', CLIENT, { 'If-Match': '"v1"' });
  expectState(moved, 200, 'create-invoice');
  const stale = await fire(rep, 'save', CLIENT, { 'If-Match': '"v1"' });
  expectState(stale, 412, 'create-invoice');
  assert.equal(stale.headers.get('etag'), '"v2"');
  assert.match(stale.headers.get('content-type'), /^application\/vnd\.journey-atlas\+json/);
  const star = await fire(moved.body, 'next', INVOICE, { 'If-Match': '*' });
  expectState(star, 200, 'confirm-details');
});

test('two channels racing on one version: one wins', async () => {
  const { body: rep } = await start('J-014');
  const results = await Promise.all([
    fire(rep, 'save', CLIENT, { 'If-Match': '"v1"', 'Journey-Channel': 'web' }),
    fire(rep, 'save', CLIENT, { 'If-Match': '"v1"', 'Journey-Channel': 'ios' }),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 412]);
  const history = await call('GET', rep.links.history.href);
  assert.equal(history.body.entries.length, 2);
});

// J-015: BankID against the simulated service, which completes on the third poll.
const QR = /^bankid\.[0-9a-f-]{36}\.(\d+)\.[0-9a-f]{64}$/;

async function toWaiting(event, scenario, headers = {}) {
  const s = await start('J-015', scenario ? { bankid: { scenario } } : undefined, headers);
  expectState(s, 201, 'choose-device');
  return fire(s.body, event, {}, headers);
}

test('BankID on another device: the QR code changes on each poll until the order completes', async () => {
  const w = await toWaiting('other-device', undefined, { 'Accept-Language': 'sv' });
  expectState(w, 200, 'waiting-qr');
  assert.equal(w.body.view.component, 'Waiting@1');
  assert.equal(w.body.view.props.action, 'collect');
  assert.equal(w.body.view.props.interval, 2);
  assert.match(w.body.view.props.message, /^Starta BankID-appen i din mobil/);
  assert.deepEqual(w.body.view.children[0].props, { value: 'bankid.qr', label: 'QR-kod för Mobilt BankID' });
  assert.deepEqual(Object.keys(w.body.actions).sort(), ['cancel', 'collect']);
  assert.equal(w.body.context.bankid.status, 'pending');
  assert.equal(w.body.context.bankid.qr.match(QR)[1], '0');

  const p1 = await fire(w.body, 'collect', {}, { 'Accept-Language': 'sv' });
  expectState(p1, 200, 'waiting-qr');
  assert.equal(p1.body.context.bankid.qr.match(QR)[1], '2');
  const p2 = await fire(p1.body, 'collect', {}, { 'Accept-Language': 'sv' });
  expectState(p2, 200, 'waiting-qr');
  assert.equal(p2.body.context.bankid.hintCode, 'userSign');
  assert.equal(p2.body.view.props.message, 'Skriv in din säkerhetskod i BankID-appen och välj Identifiera eller Skriv under.');
  assert.notEqual(p2.body.context.bankid.qr, p1.body.context.bankid.qr);
  assert.equal(p2.headers.get('etag'), '"v4"');

  const done = await fire(p2.body, 'collect', {}, { 'Accept-Language': 'sv' });
  expectState(done, 200, 'identified');
  assert.equal(done.body.outcome, 'success');
  assert.equal(done.body.view.props.message, 'Du är identifierad som Test Testsson');
  // The personal number is sensitive, and no step shows it.
  assert.deepEqual(done.body.context.identity, { name: 'Test Testsson', givenName: 'Test', surname: 'Testsson' });

  // Decision states never show: each poll is one entry, from the waiting step to where it rests.
  const history = await call('GET', done.body.links.history.href);
  assert.deepEqual(history.body.entries.map((e) => [e.event, e.from, e.to]), [
    ['start', null, 'choose-device'],
    ['other-device', 'choose-device', 'waiting-qr'],
    ['collect', 'waiting-qr', 'waiting-qr'],
    ['collect', 'waiting-qr', 'waiting-qr'],
    ['collect', 'waiting-qr', 'identified'],
  ]);
});

test('identifying with BankID goes on to the mailbox, J-018, with who was identified', async () => {
  const w = await toWaiting('other-device');
  const p1 = await fire(w.body, 'collect');
  const p2 = await fire(p1.body, 'collect');
  const done = await fire(p2.body, 'collect');
  expectState(done, 200, 'identified');
  assert.equal(done.body.outcome, 'success');
  assert.match(done.body.links.next.href, /\/journeys\/J-018\/instances\/[0-9a-f]+$/);
  // Fetching it again gives the same instance: it was started once, when J-015 ended.
  const again = await call('GET', done.body.links.self.href);
  assert.equal(again.body.links.next.href, done.body.links.next.href);

  const mail = await call('GET', done.body.links.next.href, { headers: { 'Accept-Language': 'sv' } });
  expectState(mail, 200, 'inbox');
  assert.equal(mail.body.journey, 'J-018');
  assert.equal(mail.body.view.props.title, 'E-post för Test Testsson');
  assert.deepEqual(mail.body.context.identity, { name: 'Test Testsson', givenName: 'Test', surname: 'Testsson' });
  assert.equal(mail.body.context.bankid, undefined);
  assert.equal(mail.body.context.mail.signedIn, 'yes');
  assert.equal(mail.body.links.next, undefined);
  const history = await call('GET', mail.body.links.history.href);
  assert.deepEqual(history.body.entries.map((e) => [e.event, e.from, e.to]), [['start', null, 'inbox']]);

  // Started on its own, the mailbox belongs to nobody in particular.
  const alone = await start('J-018', undefined, { 'Accept-Language': 'sv' });
  assert.equal(alone.body.view.props.title, 'E-post');
});

test('the BankID QR code is signed with the order secret', async () => {
  const { createHmac } = await import('node:crypto');
  // J-015 keeps the order's reference and token to itself, so J-918, which does not mark them, shows them.
  const w = await toWaiting('other-device');
  assert.equal(w.body.context.bankid.orderRef, undefined);
  assert.equal(w.body.context.bankid.qrStartToken, undefined);
  const order = await fire((await start('J-918')).body, 'finish');
  const { orderRef, qrStartToken, qr } = order.body.context.bankid;
  const hmac = (key, text) => createHmac('sha256', key).update(text).digest('hex');
  assert.equal(qr, `bankid.${qrStartToken}.0.${hmac(hmac('journey-atlas-bankid-simulator', orderRef), '0')}`);
});

test('BankID on this device has no QR code', async () => {
  const w = await toWaiting('this-device');
  expectState(w, 200, 'waiting-app');
  assert.equal(w.body.view.props.message, 'Start your BankID app.');
  assert.equal(w.body.view.children, undefined);
});

for (const [scenario, message] of [
  ['userCancel', 'Action cancelled.'],
  ['expiredTransaction', /^The BankID app is not responding\./],
  ['startFailed', /^The QR code could not be read\./],
  ['certificateErr', /^The BankID you are trying to use is too old or blocked\./],
]) {
  test(`a BankID order that ends in ${scenario} leads to failed, and retry starts over`, async () => {
    const w = await toWaiting('other-device', scenario);
    const p1 = await fire(w.body, 'collect');
    expectState(p1, 200, 'waiting-qr');
    const failed = await fire(p1.body, 'collect');
    expectState(failed, 200, 'failed');
    assert.equal(failed.body.context.bankid.hintCode, scenario);
    assert.equal(failed.body.view.props.tone, 'critical');
    if (typeof message === 'string') assert.equal(failed.body.view.props.message, message);
    else assert.match(failed.body.view.props.message, message);
    assert.deepEqual(Object.keys(failed.body.actions), ['retry']);
    const again = await fire(failed.body, 'retry');
    expectState(again, 200, 'choose-device');
    const restarted = await fire(again.body, 'this-device');
    expectState(restarted, 200, 'waiting-app');
    assert.equal(restarted.body.context.bankid.polls, 0);
    assert.notEqual(restarted.body.context.bankid.qr, w.body.context.bankid.qr);
    assert.equal(restarted.body.context.bankid.scenario, scenario);
  });
}

test('a BankID service error routes to failed with an unknown error', async () => {
  const w = await toWaiting('this-device', 'error');
  const p1 = await fire(w.body, 'collect');
  const failed = await fire(p1.body, 'collect');
  expectState(failed, 200, 'failed');
  assert.equal(failed.body.view.props.message, 'Unknown error. Please try again.');
});

test('a BankID service that does not answer in time routes to failed', async () => {
  const w = await toWaiting('this-device', 'slow');
  const p1 = await fire(w.body, 'collect');
  expectState(p1, 200, 'waiting-app');
  const started = Date.now();
  const failed = await fire(p1.body, 'collect');
  expectState(failed, 200, 'failed');
  assert.ok(Date.now() - started < 5000, 'the engine waited for the service instead of timing out');
  assert.equal(failed.body.view.props.message, 'Unknown error. Please try again.');
  // The instance is free again: the call that timed out holds nothing.
  expectState(await fire(failed.body, 'retry'), 200, 'choose-device');
});

test('cancelling a BankID order goes back to the device choice', async () => {
  const w = await toWaiting('other-device');
  const cancelled = await fire(w.body, 'cancel');
  expectState(cancelled, 200, 'choose-device');
  assert.equal(cancelled.body.context.bankid.status, 'cancelled');
  assert.equal(cancelled.body.context.bankid.qr, null);
  assert.equal(cancelled.body.view.props.secondaryAction.props.label, 'BankID on this device');
  expectProblem(await fire(cancelled.body, 'collect'), 409, 'event-not-allowed');
});

// J-016: customer due diligence against the simulated screening service.
const ABOUT = { 'customer.occupation': 'Graphic designer', 'customer.address': 'Storgatan 1', 'customer.postalCode': '111 22', 'customer.city': 'Stockholm', 'customer.taxCountry': 'Sweden' };
const USAGE = { 'customer.purpose': 'Receive payments from clients', 'customer.monthlyIncoming': 45000, 'customer.sourceOfFunds': 'Income from my business' };

// Starts J-016 and answers every question up to the confirmation.
async function dueDiligenceToConfirm({ usage = USAGE, pepRole, scenario } = {}) {
  const s = await start('J-016', scenario ? { screening: { scenario } } : undefined);
  expectState(s, 201, 'about-you');
  const usageStep = await fire(s.body, 'next', ABOUT);
  expectState(usageStep, 200, 'usage');
  const pep = await fire(usageStep.body, 'next', usage);
  expectState(pep, 200, 'pep');
  if (!pepRole) return fire(pep.body, 'no');
  const details = await fire(pep.body, 'yes');
  expectState(details, 200, 'pep-details');
  return fire(details.body, 'next', { 'customer.pepRole': pepRole });
}

test('customer due diligence: answers that screening clears open the account', async () => {
  const confirm = await dueDiligenceToConfirm();
  expectState(confirm, 200, 'confirm');
  assert.deepEqual(Object.keys(confirm.body.actions).sort(), ['edit', 'submit']);
  const done = await fire(confirm.body, 'submit');
  expectState(done, 200, 'approved');
  assert.equal(done.body.outcome, 'success');
  // What screening found is not sent.
  assert.equal(done.body.context.screening, undefined);
  const history = await call('GET', done.body.links.history.href);
  assert.deepEqual(history.body.entries.map((e) => e.to), ['about-you', 'usage', 'pep', 'confirm', 'approved']);
});

test('customer due diligence: a missing answer keeps the step, and Back needs none', async () => {
  const s = await start('J-016');
  const { 'customer.city': _, ...noCity } = ABOUT;
  expectProblem(await fire(s.body, 'next', noCity), 422, 'invalid-input');
  expectProblem(await fire(s.body, 'next', { ...ABOUT, 'customer.city': ' ' }), 422, 'invalid-input');
  const usage = await fire(s.body, 'next', ABOUT);
  expectState(await fire(usage.body, 'back'), 200, 'about-you');
});

for (const [name, options, state, outcome] of [
  ['a politically exposed person', { pepRole: 'Member of a municipal council' }, 'in-review', 'review'],
  ['large monthly payments', { usage: { ...USAGE, 'customer.monthlyIncoming': 300000 } }, 'in-review', 'review'],
  ['a sanctions list match', { scenario: 'match' }, 'declined', 'declined'],
]) {
  test(`customer due diligence: ${name} ends in ${state}`, async () => {
    const confirm = await dueDiligenceToConfirm(options);
    expectState(confirm, 200, 'confirm');
    const done = await fire(confirm.body, 'submit');
    expectState(done, 200, state);
    assert.equal(done.body.outcome, outcome);
  });
}

test('customer due diligence: a screening service error can be tried again', async () => {
  const confirm = await dueDiligenceToConfirm({ scenario: 'error' });
  const failed = await fire(confirm.body, 'submit');
  expectState(failed, 200, 'screening-failed');
  expectState(await fire(failed.body, 'retry'), 200, 'confirm');
});

// J-017: a flagged payment explained, against the simulated case service.
const TRANSFER = { amount: 180000, date: '2026-12-02', sender: 'Bilhandeln i Norr AB', reference: 'Volvo V60' };

test('source of funds: an explanation is sent and gets a case number', async () => {
  const s = await start('J-017', { transfer: TRANSFER }, { 'Accept-Language': 'sv' });
  expectState(s, 201, 'payment');
  assert.deepEqual(Object.keys(s.body.actions).sort(), ['explain', 'not-mine']);
  const origin = await fire(s.body, 'explain');
  expectState(origin, 200, 'origin');
  expectProblem(await fire(origin.body, 'next', { 'explanation.origin': 'Sale of my car' }), 422, 'invalid-input');
  const review = await fire(origin.body, 'next', { 'explanation.origin': 'Sale of my car', 'explanation.details': 'Sold to a car dealer' });
  expectState(review, 200, 'review');
  const done = await fire(review.body, 'send', {}, { 'Accept-Language': 'sv' });
  expectState(done, 200, 'submitted');
  assert.equal(done.body.outcome, 'success');
  assert.match(done.body.context.amlCase.caseId, /^AML-[0-9A-F]{8}$/);
  assert.equal(done.body.view.props.message, `Tack. Ditt ärendenummer är ${done.body.context.amlCase.caseId}. Vi hör av oss om vi behöver något mer.`);
});

test('source of funds: a payment the customer does not recognise is reported', async () => {
  const s = await start('J-017', { transfer: TRANSFER });
  const done = await fire(s.body, 'not-mine');
  expectState(done, 200, 'reported');
  assert.equal(done.body.outcome, 'reported');
  assert.equal(done.body.context.amlCase.status, 'reported');
});

test('source of funds: a case service error can be tried again', async () => {
  const s = await start('J-017', { transfer: TRANSFER, amlCase: { scenario: 'error' } });
  const origin = await fire(s.body, 'explain');
  const review = await fire(origin.body, 'next', { 'explanation.origin': 'An inheritance', 'explanation.details': 'From my aunt' });
  const failed = await fire(review.body, 'send');
  expectState(failed, 200, 'send-failed');
  expectState(await fire(failed.body, 'retry'), 200, 'review');
});

// J-018: a mailbox against the simulated mail service, on the web only.
const listed = (rep) => rep.body.context.mail.list.map((m) => m.id);
const open = (rep, id) => fire(rep.body, 'open', { 'mail.open': id });
const folder = (rep, name) => fire(rep.body, 'folder', { 'mail.folder': name });

test('mail: the inbox lists its messages newest first, with unread counts', async () => {
  const s = await start('J-018', undefined, { 'Accept-Language': 'sv' });
  expectState(s, 201, 'inbox');
  assert.equal(s.body.stage, 'inbox');
  assert.deepEqual(listed(s), ['m-1', 'm-2', 'm-3', 'm-4']);
  assert.deepEqual(s.body.context.mail.list[0], {
    id: 'm-1', title: 'Ada Lind', subtitle: 'Lunch on Friday?', date: '2026-12-14', unread: true,
    text: 'Hi Kim, Are you free for lunch on Friday? The new place on the square has a vegetarian special. Ada',
  });
  assert.deepEqual(s.body.context.mail.unread, { inbox: 2, sent: 0, archive: 0, trash: 1 });
  assert.deepEqual(Object.keys(s.body.actions).sort(), ['compose', 'folder', 'open', 'sign-out']);
  assert.equal(s.body.view.component, 'SplitView@1');
  assert.deepEqual(s.body.view.props.sidebarAction.props, { label: 'Skriv nytt', action: 'compose', variant: 'primary' });
  // Sign out is at the foot of the sidebar, not among the messages.
  assert.deepEqual(s.body.view.props.sidebarFooter.props, { label: 'Logga ut', action: 'sign-out' });
  assert.deepEqual(s.body.view.children.map((c) => c.component), ['ItemList@1']);
  assert.equal(s.body.view.props.title, 'E-post');
  assert.deepEqual(s.body.view.props.sidebar.children.map((c) => c.props.label), ['Inkorg', 'Skickat', 'Arkiv', 'Papperskorg']);
});

test('mail: choosing a folder lists its messages, and an unknown one the inbox', async () => {
  const s = await start('J-018');
  const sent = await folder(s, 'sent');
  expectState(sent, 200, 'sent');
  assert.equal(sent.body.stage, 'sent');
  assert.equal(sent.body.context.mail.folder, 'sent');
  assert.deepEqual(listed(sent), ['m-5', 'm-6']);
  // In Sent, a message is listed by whom it went to.
  assert.deepEqual(sent.body.context.mail.list.map((m) => m.title), ['Ada Lind', 'Bo Ek']);
  const unknown = await folder(sent, 'spam');
  expectState(unknown, 200, 'inbox');
  assert.equal(unknown.body.context.mail.folder, 'inbox');
  assert.deepEqual(listed(unknown), ['m-1', 'm-2', 'm-3', 'm-4']);
  expectProblem(await fire(unknown.body, 'folder', { 'mail.folder': 3 }), 422, 'invalid-input');
});

test('mail: opening a message shows it and marks it read', async () => {
  const s = await start('J-018');
  const reading = await open(s, 'm-1');
  expectState(reading, 200, 'reading');
  assert.deepEqual(reading.body.context.mail.message, {
    id: 'm-1', folder: 'inbox', from: 'Ada Lind', to: 'Kim Berg', subject: 'Lunch on Friday?', date: '2026-12-14',
    body: 'Hi Kim,\n\nAre you free for lunch on Friday? The new place on the square has a vegetarian special.\n\nAda',
  });
  assert.deepEqual(Object.keys(reading.body.actions).sort(), ['archive', 'back', 'compose', 'delete', 'folder']);
  // The sidebar's counts follow at once.
  assert.deepEqual(reading.body.context.mail.unread, { inbox: 1, sent: 0, archive: 0, trash: 1 });
  const back = await fire(reading.body, 'back');
  expectState(back, 200, 'inbox');
  assert.equal(back.body.context.mail.list[0].unread, false);
  assert.deepEqual(back.body.context.mail.unread, { inbox: 1, sent: 0, archive: 0, trash: 1 });
  // From a message, the sidebar still leads to another folder.
  const archive = await folder(await open(back, 'm-2'), 'archive');
  expectState(archive, 200, 'archive');
  assert.deepEqual(listed(archive), ['m-7', 'm-8']);
  // Going back from a message leads to the folder it was opened in.
  expectState(await fire((await open(archive, 'm-7')).body, 'back'), 200, 'archive');
});

test('mail: archiving moves a message to the archive, where archiving it again keeps it', async () => {
  const s = await start('J-018');
  const archived = await fire((await open(s, 'm-1')).body, 'archive');
  expectState(archived, 200, 'inbox');
  assert.deepEqual(listed(archived), ['m-2', 'm-3', 'm-4']);
  const archive = await folder(archived, 'archive');
  assert.deepEqual(listed(archive), ['m-1', 'm-7', 'm-8']);
  const again = await fire((await open(archive, 'm-1')).body, 'archive');
  assert.deepEqual(listed(again), ['m-1', 'm-7', 'm-8']);
});

test('mail: deleting moves a message to the trash, and deleting it there removes it', async () => {
  const s = await start('J-018');
  const deleted = await fire((await open(s, 'm-3')).body, 'delete');
  expectState(deleted, 200, 'inbox');
  assert.deepEqual(listed(deleted), ['m-1', 'm-2', 'm-4']);
  const trash = await folder(deleted, 'trash');
  assert.deepEqual(listed(trash), ['m-3', 'm-9']);
  const gone = await fire((await open(trash, 'm-3')).body, 'delete');
  assert.deepEqual(listed(gone), ['m-9']);
});

test('mail: a message that is not there shows a notice', async () => {
  const s = await start('J-018');
  const missing = await open(s, 'm-404');
  expectState(missing, 200, 'not-found');
  expectState(await fire(missing.body, 'back'), 200, 'inbox');
});

test('mail: a mail service error can be tried again', async () => {
  const s = await start('J-018', { mail: { scenario: 'error' } });
  const failed = await fire((await open(s, 'm-1')).body, 'archive');
  expectState(failed, 200, 'move-failed');
  expectState(await fire(failed.body, 'back'), 200, 'reading');
});

const DRAFT = { 'mail.draft.to': ' ada.lind@example.com ', 'mail.draft.subject': 'Re: Lunch on Friday?', 'mail.draft.body': 'Hi Ada,\n\nFriday works.\n\nKim' };

// Writing a message is a journey of its own, J-019, which the mailbox calls.
const compose = async (rep, headers) => {
  const waiting = await fire(rep.body, 'compose', {}, headers);
  expectState(waiting, 200, 'composing');
  assert.equal(waiting.body.stage, 'write');
  const writing = await follow(waiting.body, 'call', headers);
  expectState(writing, 200, 'writing');
  return writing;
};

test('mail: a new message is sent from whoever is identified, and filed in Sent', async () => {
  let bankid = await toWaiting('other-device', undefined, { 'Accept-Language': 'sv' });
  for (let i = 0; i < 3; i++) bankid = await fire(bankid.body, 'collect');
  const s = await follow(bankid.body, 'next', { 'Accept-Language': 'sv' });
  const writing = await compose(s, { 'Accept-Language': 'sv' });
  assert.equal(writing.body.journey, 'J-019');
  assert.equal(writing.body.context.mail.list, undefined);
  assert.deepEqual(Object.keys(writing.body.actions).sort(), ['back', 'cancel', 'send']);
  const form = writing.body.view;
  assert.equal(form.component, 'Form@3');
  assert.equal(form.props.title, 'Nytt meddelande');
  assert.deepEqual(form.children.map((c) => [c.props.bind, c.props.label]), [['mail.draft.to', 'Till'], ['mail.draft.subject', 'Ämne'], ['mail.draft.body', 'Meddelande']]);
  assert.equal(form.children[2].props.multiline, true);
  // To and Subject are required.
  expectProblem(await fire(writing.body, 'send', { 'mail.draft.to': 'ada.lind@example.com' }), 422, 'invalid-input');

  const ended = await fire(writing.body, 'send', DRAFT);
  expectState(ended, 200, 'sent');
  assert.equal(ended.body.outcome, 'success');
  const sent = await follow(ended.body, 'return');
  expectState(sent, 200, 'sent');
  assert.equal(sent.body.journey, 'J-018');
  assert.equal(sent.body.context.mail.folder, 'sent');
  assert.deepEqual(listed(sent), ['m-10', 'm-5', 'm-6']);
  const today = new Date().toISOString().slice(0, 10);
  assert.deepEqual(sent.body.context.mail.list[0], {
    id: 'm-10', title: 'ada.lind@example.com', subtitle: 'Re: Lunch on Friday?', date: today, unread: false, text: 'Hi Ada, Friday works. Kim',
  });
  // The whole mailbox is never sent, only what the step shows.
  assert.equal(sent.body.context.mail.messages, undefined);
  assert.deepEqual((await open(sent, 'm-10')).body.context.mail.message, {
    id: 'm-10', folder: 'sent', from: 'Test Testsson', to: 'ada.lind@example.com', subject: 'Re: Lunch on Friday?', date: today,
    body: 'Hi Ada,\n\nFriday works.\n\nKim',
  });
  assert.equal(sent.body.context.mail.draft, undefined);
  // The next one gets the next number; started on its own, it is from the sample mailbox's owner.
  const again = await follow((await fire((await compose(await start('J-018'))).body, 'send', DRAFT)).body, 'return');
  assert.equal((await open(again, 'm-10')).body.context.mail.message.from, 'Kim Berg');
  const third = await follow((await fire((await compose(again)).body, 'send', DRAFT)).body, 'return');
  assert.deepEqual(listed(third).slice(0, 2), ['m-10', 'm-11']);
});

test('mail: a message that fails to send is kept, and cancelling throws it away', async () => {
  const s = await start('J-018', { mail: { scenario: 'error' } });
  const archive = await folder(s, 'archive');
  const writing = await compose(archive);
  const failed = await fire(writing.body, 'send', DRAFT);
  expectState(failed, 200, 'send-failed');
  assert.equal(failed.body.view.props.tone, 'critical');
  const back = await fire(failed.body, 'back');
  expectState(back, 200, 'writing');
  assert.deepEqual(back.body.context.mail.draft, { to: ' ada.lind@example.com ', subject: 'Re: Lunch on Friday?', body: 'Hi Ada,\n\nFriday works.\n\nKim' });
  // Cancelling, or going back, needs no To or Subject, and leads to the folder it was opened from.
  for (const [event, step] of [['cancel', back], ['back', null]]) {
    const left = await fire((step ?? (await compose(archive))).body, event);
    expectState(left, 200, 'cancelled');
    const stayed = await follow(left.body, 'return');
    expectState(stayed, 200, 'archive');
    assert.deepEqual(listed(stayed), ['m-7', 'm-8']);
  }
  // The next message starts empty.
  assert.equal((await compose(archive)).body.context.mail.draft, undefined);
});

test('mail: a message can be written from an open one, and on its own', async () => {
  const reading = await open(await start('J-018'), 'm-3');
  const left = await fire((await compose(reading)).body, 'cancel');
  expectState(await follow(left.body, 'return'), 200, 'inbox');

  const alone = await start('J-019', undefined, { 'Accept-Language': 'en' });
  expectState(alone, 201, 'writing');
  const sent = await fire(alone.body, 'send', DRAFT);
  expectState(sent, 200, 'sent');
  assert.equal(sent.body.view.props.message, 'Your message is sent.');
  assert.equal(sent.body.links.return, undefined);
});

test('mail: signing out asks first, then ends the journey', async () => {
  const s = await start('J-018');
  const archive = await fire(s.body, 'folder', { 'mail.folder': 'archive' });
  const asked = await fire(archive.body, 'sign-out');
  expectState(asked, 200, 'confirm-sign-out');
  assert.equal(asked.body.stage, 'sign-out');
  assert.deepEqual(Object.keys(asked.body.actions).sort(), ['back', 'cancel', 'sign-out']);
  // Cancel goes back to the folder it was asked from.
  const stayed = await fire(asked.body, 'cancel');
  expectState(stayed, 200, 'archive');
  const again = await fire(stayed.body, 'sign-out');
  const done = await fire(again.body, 'sign-out');
  expectState(done, 200, 'signed-out');
  assert.equal(done.body.outcome, 'success');
});

// Calls: J-906 calls J-907, which expires after 2 s, and others; J-908, which expires after 1 s, calls J-906.
const follow = (rep, link, headers) => call('GET', rep.links[link].href, { headers });
const entriesOf = async (rep) => (await follow(rep, 'history')).body.entries.map((e) => [e.event, e.from, e.to]);

test('a call state starts another journey and waits for it', async () => {
  const s = await start('J-906', { name: 'Kim', mode: 'secret' });
  assert.equal(s.body.links.call, undefined);
  const waiting = await fire(s.body, 'ask');
  expectState(waiting, 200, 'asking');
  assert.equal(waiting.body.view, null);
  assert.equal(waiting.body.title, null);
  assert.equal(waiting.body.outcome, undefined);
  assert.deepEqual(waiting.body.actions, {});
  assert.match(waiting.body.links.call.href, /^\/journeys\/J-907\/instances\/[0-9a-f]+$/);
  assert.equal(waiting.body.links.return, undefined);

  const called = await follow(waiting.body, 'call');
  expectState(called, 200, 'ask');
  // Only what the call maps crosses over.
  assert.deepEqual(called.body.context, { asked: { name: 'Kim' } });
  assert.equal(called.body.view.props.title, 'What do you say, Kim?');
  assert.equal(called.body.links.return, undefined);
  assert.deepEqual(await entriesOf(called.body), [['start', null, 'ask']]);

  // While it waits, the caller takes no event, not even one of anyState.
  expectProblem(await fire(waiting.body, 'leave'), 409, 'event-not-allowed');
  expectProblem(await fire(waiting.body, 'return:success'), 409, 'event-not-allowed');
  assert.equal((await follow(waiting.body, 'self')).headers.get('etag'), '"v2"');
});

test('when the called journey ends, its caller goes on by the outcome, with the values it takes', async () => {
  const app = { 'Journey-Channel': 'ios', 'Journey-Client': 'atlas-sample-ios/1.4.0' };
  const waiting = await fire((await start('J-906', { name: 'Kim' })).body, 'ask');
  const called = await follow(waiting.body, 'call');
  const ended = await fire(called.body, 'send', { 'reply.text': 'Yes' }, app);
  expectState(ended, 200, 'sent');
  assert.equal(ended.body.outcome, 'success');
  assert.deepEqual(ended.body.links.return, waiting.body.links.self);
  // It was called, so it goes back instead of on to its `then`.
  assert.equal(ended.body.links.next, undefined);

  const back = await follow(ended.body, 'return');
  expectState(back, 200, 'answered');
  assert.equal(back.headers.get('etag'), '"v3"');
  assert.deepEqual(back.body.context, { name: 'Kim', answer: { text: 'Yes' } });
  assert.equal(back.body.view.props.message, 'The answer is Yes');
  assert.equal(back.body.links.call, undefined);
  const history = await follow(back.body, 'history');
  const { at, ...entry } = history.body.entries.at(-1);
  assert.deepEqual(entry, { seq: 3, event: 'return:success', from: 'asking', to: 'answered', channel: 'ios', client: 'atlas-sample-ios/1.4.0', actor: null });
  assert.ok(!Number.isNaN(Date.parse(at)), at);
  if (process.env.ANALYTICS_FILE) {
    const events = await analyticsOf(back.body.instance);
    assert.deepEqual([events.at(-1).name, events.at(-1).outcome, events.length], ['J-906.asking.return:success', null, 3]);
  }

  // Calling again starts another instance.
  const again = await fire(back.body, 'again');
  expectState(again, 200, 'asking');
  assert.notEqual(again.body.links.call.href, waiting.body.links.call.href);
  await fire((await follow(again.body, 'call')).body, 'cancel');
  const cancelled = await follow(again.body, 'self');
  expectState(cancelled, 200, 'start');
  assert.deepEqual(cancelled.body.context.answer, { text: 'Yes' });

  // Started on its own, the same journey has no caller, and goes on.
  const alone = await fire((await start('J-907')).body, 'send', { 'reply.text': 'me' });
  assert.equal(alone.body.links.return, undefined);
  assert.match(alone.body.links.next.href, /^\/journeys\/J-900\/instances\//);
});

test('a journey that cannot start leads its caller to onError', async () => {
  const s = await start('J-906', { mode: 'fail-start' });
  const failed = await fire(s.body, 'broken');
  expectState(failed, 200, 'no-answer');
  assert.equal(failed.body.links.call, undefined);
  assert.deepEqual(await entriesOf(failed.body), [['start', null, 'start'], ['broken', 'start', 'no-answer']]);
  expectState(await fire(failed.body, 'back'), 200, 'start');
});

test('a called journey that ends as it starts moves its caller on at once', async () => {
  const done = await fire((await start('J-906', { mode: 'fail' })).body, 'instant');
  expectState(done, 200, 'answered');
  assert.deepEqual(await entriesOf(done.body), [['start', null, 'start'], ['instant', 'start', 'calling-instant'], ['return:refused', 'calling-instant', 'answered']]);
});

test('calls nest, and each caller goes on when the one it called ends', async () => {
  const outer = await fire((await start('J-908', { name: 'Kim' })).body, 'ask');
  const middle = await fire((await follow(outer.body, 'call')).body, 'ask');
  expectState(middle, 200, 'asking');
  await fire((await follow(middle.body, 'call')).body, 'send', { 'reply.text': 'Yes' });
  const answered = await follow(middle.body, 'self');
  const finished = await fire(answered.body, 'finish');
  expectState(finished, 200, 'finished');
  const back = await follow(finished.body, 'return');
  expectState(back, 200, 'finished');
  assert.equal(back.body.context.answer, 'Yes');
});

test('a called journey that times out returns to its caller', async () => {
  const waiting = await fire((await start('J-906')).body, 'ask');
  let current;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 150));
    current = await follow(waiting.body, 'self');
    if (current.body.state !== 'asking') break;
  }
  expectState(current, 200, 'start');
  const last = (await follow(waiting.body, 'history')).body.entries.at(-1);
  assert.deepEqual([last.event, last.channel, last.client], ['return:abandoned', 'system', null]);
});

test('a caller whose own timer fires goes on without the journey it called', async () => {
  const waiting = await fire((await start('J-908')).body, 'ask');
  await new Promise((r) => setTimeout(r, 1700));
  const expired = await follow(waiting.body, 'self');
  expectState(expired, 200, 'expired');
  assert.equal(expired.body.links.call, undefined);
  // The called journey is still there. When it ends, the caller stays as it was.
  const called = await call('GET', waiting.body.links.call.href);
  expectState(called, 200, 'start');
  const left = await fire(called.body, 'leave');
  assert.deepEqual(left.body.links.return, waiting.body.links.self);
  assert.equal((await follow(left.body, 'return')).headers.get('etag'), expired.headers.get('etag'));
});

test('a caller that cannot go on keeps waiting, and its timer still runs', async () => {
  const waiting = await fire((await start('J-906')).body, 'strict');
  // The state it would go to loads data that fails, with no onLoadError.
  const ended = await fire((await follow(waiting.body, 'call')).body, 'send', { 'reply.text': 'fail' });
  expectState(ended, 200, 'sent');
  const stuck = await follow(ended.body, 'return');
  expectState(stuck, 200, 'asking-strictly');
  assert.equal(stuck.headers.get('etag'), '"v2"');
  assert.deepEqual(stuck.body.links.call, ended.body.links.self);
  let current;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    current = await follow(waiting.body, 'self');
    if (current.body.state === 'expired') break;
  }
  expectState(current, 200, 'expired');
});

test('health counts a call\'s returns, its onError and its timers, but no anyState events', async () => {
  const res = await call('GET', '/health', { headers: { Accept: 'application/json' } });
  assert.deepEqual(res.body.journeys.find((j) => j.id === 'J-908').untested, [
    { from: 'asking', event: 'return:abandoned', to: 'start' },
    { from: 'asking', event: 'return:success', to: 'finished' },
    { from: 'asking', event: 'timeout', to: 'expired' },
    { from: 'start', event: 'ask', to: 'asking' },
    { from: 'start', event: 'ask', to: 'start' },
    { from: 'start', event: 'timeout', to: 'expired' },
  ]);
});

test('a call state\'s definition has its transitions in object form, and its preview no view or actions', async () => {
  const def = await call('GET', '/journeys/J-906/definition');
  assert.deepEqual(def.body.machine.states.asking.call.on, {
    success: { target: 'choose', context: { 'answer.text': 'reply.text' } }, abandoned: { target: 'start' },
  });
  const p = await call('POST', '/journeys/J-906/states/asking/preview', { body: {} });
  assert.equal(p.status, 200);
  assert.equal(p.body.view, null);
  assert.deepEqual(p.body.actions, {});
});

test('channel variants of copy', async () => {
  const d = await toConfirm(CLIENT, { 'Journey-Channel': 'voice' });
  assert.equal(d.body.view.props.primaryAction.props.label, 'Say send to send the invoice');
  const sv = await call('GET', d.body.links.self.href, { headers: { 'Journey-Channel': 'voice', 'Accept-Language': 'sv' } });
  assert.equal(sv.body.view.props.primaryAction.props.label, 'Skicka faktura');
  const web = await call('GET', d.body.links.self.href, { headers: { 'Journey-Channel': 'web' } });
  assert.equal(web.body.view.props.primaryAction.props.label, 'Send invoice');
});

test('ICU plural and select messages', async () => {
  const cases = [
    [{ count: 0, who: 'me' }, 'en', 'You have no items'],
    [{ count: 1, who: 'me' }, 'en', 'You have 1 item'],
    [{ count: 5, who: 'Kim' }, 'en', 'Kim has 5 items'],
    [{ count: 1, who: 'Kim' }, 'sv', 'Kim har 1 sak'],
    [{ count: 3, who: 'me' }, 'sv', 'Du har 3 saker'],
    [{ who: 'me' }, 'en', 'You have {count}'],
  ];
  for (const [context, lang, expected] of cases) {
    const res = await start('J-900', context, { 'Accept-Language': lang });
    assert.equal(res.body.view.props.message, expected, JSON.stringify(context));
  }
  const done = await fire((await start('J-900', { count: 1 })).body, 'finish');
  expectState(done, 200, 'done');
  assert.equal(done.body.view.props.message, "It's done");
});

test('a state loads its providers each time an instance comes to rest in it', async () => {
  const started = await start('J-902', {});
  expectState(started, 201, 'start');
  assert.deepEqual(started.body.context.loaded, { count: 1 });
  assert.equal(started.body.view.props.message, 'Loaded 1 time');
  const ready = await fire(started.body, 'next');
  expectState(ready, 200, 'ready');
  assert.deepEqual(ready.body.context.loaded, { count: 2, checked: true });
  // Coming back to the same state loads again.
  const again = await fire(ready.body, 'again');
  expectState(again, 200, 'ready');
  assert.equal(again.body.view.props.message, 'Loaded 3 times');
  const history = await call('GET', started.body.links.history.href);
  assert.deepEqual(history.body.entries.map((e) => e.to), ['start', 'ready', 'ready']);
});

test('a failing provider moves the instance to onLoadError, keeping nothing the state loaded', async () => {
  const { body: rep } = await start('J-902', { mode: 'fail' });
  const unavailable = await fire(rep, 'next');
  expectState(unavailable, 200, 'unavailable');
  assert.deepEqual(unavailable.body.context.loaded, { count: 1 });
  assert.equal(unavailable.headers.get('etag'), '"v2"');
  const history = await call('GET', rep.links.history.href);
  assert.deepEqual(history.body.entries.at(-1), { ...history.body.entries.at(-1), event: 'next', from: 'start', to: 'unavailable' });
  const ready = await fire(unavailable.body, 'retry', { mode: 'ok' });
  expectState(ready, 200, 'ready');
  assert.deepEqual(ready.body.context.loaded, { count: 2, checked: true });
});

test('a failing provider without onLoadError fails the transition and saves nothing', async () => {
  expectProblem(await start('J-902', { mode: 'fail-start' }), 502, 'invoke-failed');
  const { body: rep } = await start('J-902', { mode: 'fail' });
  const failed = await fire(rep, 'strict');
  expectProblem(failed, 502, 'invoke-failed');
  assert.match(failed.body.detail, /^conformance\.check: the check failed/);
  const current = await call('GET', rep.links.self.href);
  expectState(current, 200, 'start');
  assert.equal(current.headers.get('etag'), '"v1"');
});

test('the anyState timer abandons an idle instance', async () => {
  const { body: rep } = await start('J-900', { count: 1, who: 'me' });
  let current;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    current = await call('GET', rep.links.self.href);
    if (current.body.state === 'expired') break;
  }
  expectState(current, 200, 'expired');
  assert.equal(current.body.outcome, 'abandoned');
  assert.equal(current.body.view, null);
  assert.deepEqual(current.body.actions, {});
  assert.equal(current.headers.get('etag'), '"v2"');
  const history = await call('GET', rep.links.history.href);
  assert.deepEqual(history.body.entries.at(-1).event, 'timeout');
  assert.deepEqual(history.body.entries.at(-1).channel, 'system');
  assert.equal(history.body.entries.at(-1).actor, 'system');
  expectProblem(await fire(rep, 'finish'), 409, 'journey-finished');
});

test('a transition resets the timer', async () => {
  // J-900 expires after 2 s of inactivity. A ping at 1.2 s moves the deadline to 3.2 s.
  const { body: rep } = await start('J-900', { count: 1 });
  await new Promise((r) => setTimeout(r, 1200));
  expectState(await fire(rep, 'ping'), 200, 'waiting');
  await new Promise((r) => setTimeout(r, 1500));
  expectState(await call('GET', rep.links.self.href), 200, 'waiting');
  await new Promise((r) => setTimeout(r, 1500));
  expectState(await call('GET', rep.links.self.href), 200, 'expired');
});

// Opens an instance's change stream. next() resolves with the next event's type and data, and
// rejects if none arrives in time; comments() counts the comment lines seen so far.
async function changes(rep, headers = {}) {
  const controller = new AbortController();
  const res = await fetch(`${BASE}/journeys/${rep.journey}/instances/${rep.instance}/changes`, {
    headers: { Accept: 'text/event-stream', ...headers },
    signal: controller.signal,
  });
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let comments = 0;
  const events = [];
  const next = async (ms = 3000) => {
    const deadline = Date.now() + ms;
    for (;;) {
      const end = buffer.indexOf('\n\n');
      if (end >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const lines = block.split('\n');
        comments += lines.filter((l) => l.startsWith(':')).length;
        const fields = lines.filter((l) => !l.startsWith(':'));
        if (!fields.length) continue;
        const field = (name) => fields.filter((l) => l.startsWith(`${name}:`)).map((l) => l.slice(name.length + 1).replace(/^ /, '')).join('\n');
        const event = { type: field('event') || 'message', data: JSON.parse(field('data')) };
        events.push(event);
        return event;
      }
      const left = deadline - Date.now();
      if (left <= 0) throw new Error('no event in time');
      let timer;
      const chunk = await Promise.race([
        reader.read(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('no event in time')), left); }),
      ]).finally(() => clearTimeout(timer));
      if (chunk.done) throw new Error('the stream ended');
      buffer += chunk.value.replaceAll('\r\n', '\n');
    }
  };
  return { res, next, comments: () => comments, close: () => controller.abort() };
}

test('the change stream starts with the current version', async () => {
  const { body: rep } = await start('J-014');
  const stream = await changes(rep);
  try {
    assert.equal(stream.res.status, 200);
    assert.match(stream.res.headers.get('content-type'), /^text\/event-stream/);
    assert.deepEqual(await stream.next(), { type: 'change', data: { etag: '"v1"' } });
  } finally {
    stream.close();
  }
});

test('the change stream follows every transition, from any client', async () => {
  const { body: rep } = await start('J-014');
  const stream = await changes(rep);
  try {
    assert.deepEqual((await stream.next()).data, { etag: '"v1"' });
    const created = await fire(rep, 'save', CLIENT);
    expectState(created, 200, 'create-invoice');
    assert.deepEqual(await stream.next(), { type: 'change', data: { etag: created.headers.get('etag') } });
    const confirm = await fire(created.body, 'next', INVOICE);
    assert.deepEqual((await stream.next()).data, { etag: confirm.headers.get('etag') });
    // A refused event saves nothing, so the stream stays quiet.
    expectProblem(await fire(confirm.body, 'save', CLIENT), 409, 'event-not-allowed');
    await assert.rejects(stream.next(500), /no event in time/);
  } finally {
    stream.close();
  }
});

test('two streams on one instance both see a change', async () => {
  const { body: rep } = await start('J-014');
  const a = await changes(rep);
  const b = await changes(rep);
  try {
    await a.next();
    await b.next();
    const created = await fire(rep, 'save', CLIENT);
    assert.equal((await a.next()).data.etag, created.headers.get('etag'));
    assert.equal((await b.next()).data.etag, created.headers.get('etag'));
  } finally {
    a.close();
    b.close();
  }
});

test('the change stream reports a fired timer', async () => {
  const { body: rep } = await start('J-900', { count: 1 });
  const stream = await changes(rep);
  try {
    assert.deepEqual((await stream.next()).data, { etag: '"v1"' });
    // J-900 expires after 2 s without events.
    assert.deepEqual((await stream.next(5000)).data, { etag: '"v2"' });
    expectState(await call('GET', rep.links.self.href), 200, 'expired');
  } finally {
    stream.close();
  }
});

test('the change stream negotiates and checks the instance', async () => {
  const { body: rep } = await start('J-014');
  for (const accept of ['*/*', 'text/*', 'text/event-stream;q=0.5, application/json']) {
    const stream = await changes(rep, { Accept: accept });
    stream.close();
    assert.equal(stream.res.status, 200, accept);
  }
  const plain = await fetch(`${BASE}/journeys/J-014/instances/${rep.instance}/changes`);
  assert.equal(plain.status, 200);
  await plain.body.cancel();
  expectProblem(await call('GET', `/journeys/J-014/instances/${rep.instance}/changes`), 406, 'not-acceptable');
  const missing = (path) => call('GET', path, { headers: { Accept: 'text/event-stream' } });
  expectProblem(await missing('/journeys/J-014/instances/nope/changes'), 404, 'not-found');
  expectProblem(await missing(`/journeys/J-900/instances/${rep.instance}/changes`), 404, 'not-found');
  expectProblem(await call('POST', `/journeys/J-014/instances/${rep.instance}/changes`, { body: {} }), 405, 'method-not-allowed');
});

const analyticsOf = async (instance) => {
  const { readFileSync } = await import('node:fs');
  return readFileSync(process.env.ANALYTICS_FILE, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((e) => e.instance === instance);
};

test('one analytics event per transition', { skip: !process.env.ANALYTICS_FILE && 'ANALYTICS_FILE not set' }, async () => {
  const app = { 'Journey-Channel': 'ios', 'Journey-Client': 'atlas-sample-ios/1.4.0' };
  const d = await toConfirm(CLIENT, app);
  await fire(d.body, 'send', {}, app);
  const events = await analyticsOf(d.body.instance);
  assert.deepEqual(
    events.map(({ name, journey, journeyVersion, event, from, to, outcome, channel, client }) => ({ name, journey, journeyVersion, event, from, to, outcome, channel, client })),
    [
      { name: 'J-014.add-client.start', journey: 'J-014', journeyVersion: 12, event: 'start', from: null, to: 'add-client', outcome: null, channel: 'ios', client: 'atlas-sample-ios/1.4.0' },
      { name: 'J-014.add-client.save', journey: 'J-014', journeyVersion: 12, event: 'save', from: 'add-client', to: 'create-invoice', outcome: null, channel: 'ios', client: 'atlas-sample-ios/1.4.0' },
      { name: 'J-014.create-invoice.next', journey: 'J-014', journeyVersion: 12, event: 'next', from: 'create-invoice', to: 'confirm-details', outcome: null, channel: 'ios', client: 'atlas-sample-ios/1.4.0' },
      { name: 'J-014.confirm-details.send', journey: 'J-014', journeyVersion: 12, event: 'send', from: 'confirm-details', to: 'invoice-sent', outcome: 'success', channel: 'ios', client: 'atlas-sample-ios/1.4.0' },
    ],
  );
  for (const e of events) assert.ok(!Number.isNaN(Date.parse(e.at)), e.at);
});

test('Journey-Client is recorded as client on history entries, and is null without it', async () => {
  const s = await start('J-014', undefined, { 'Journey-Client': 'atlas-sample-android/2.0.1' });
  await fire(s.body, 'save', CLIENT);
  const history = await call('GET', s.body.links.history.href);
  assert.deepEqual(history.body.entries.map((e) => [e.event, e.client]), [['start', 'atlas-sample-android/2.0.1'], ['save', null]]);
  // Without sessions the engine is not told who acts.
  assert.deepEqual(history.body.entries.map((e) => e.actor), [null, null]);
});

test('a step that becomes a fallback is one analytics event, until it is drawn again', { skip: !process.env.ANALYTICS_FILE && 'ANALYTICS_FILE not set' }, async () => {
  const app = { 'Journey-Components': 'Notice@1', 'Journey-Channel': 'ios', 'Journey-Client': 'atlas-sample-ios/1.3.0' };
  const { body: rep } = await start('J-900', { count: 1, who: 'me' });
  // Read twice as a fallback, then drawn in the browser, then a fallback again: two events.
  await call('GET', rep.links.self.href, { headers: app });
  await call('GET', rep.links.self.href, { headers: app });
  await call('GET', rep.links.self.href);
  await call('GET', rep.links.self.href, { headers: app });
  const fallbacks = (await analyticsOf(rep.instance)).filter((e) => e.event === 'fallback');
  assert.equal(fallbacks.length, 2);
  const [first] = fallbacks;
  assert.match(first.components[0], /^Button@\d+$/);
  assert.deepEqual(first, {
    name: 'J-900.waiting.fallback', journey: 'J-900', journeyVersion: first.journeyVersion, instance: rep.instance,
    event: 'fallback', state: 'waiting', components: first.components, channel: 'ios', client: 'atlas-sample-ios/1.3.0', at: first.at,
  });
  assert.ok(!Number.isNaN(Date.parse(first.at)), first.at);
  // It is not a transition: the history is still the start.
  assert.equal((await call('GET', rep.links.history.href)).body.entries.length, 1);
});

// The health dashboard, on J-901, which only this test uses. Coverage comes from
// conformance/coverage-fixture.ndjson: start, finish and detour on version 1.
test('the health dashboard rates journeys from their instances and the test coverage', async () => {
  const run = async (channel, event) => {
    const s = await start('J-901', undefined, { 'Journey-Channel': channel });
    if (event) expectState(await fire(s.body, event, {}, { 'Journey-Channel': channel }), 200, event === 'finish' ? 'done' : 'quit');
  };
  await run('web', 'finish');
  await run('web', 'finish');
  await run('web');
  await run('ios', 'finish');
  await run('ios', 'quit');
  // On an app that cannot draw step a: four finish after a 1.2 s fallback, and one quits.
  const OLD = { 'Journey-Channel': 'ios', 'Journey-Components': 'Notice@1' };
  const behind = async (event) => {
    const s = await start('J-901', undefined, OLD);
    assert.ok((await call('GET', s.body.links.self.href, { headers: OLD })).body.fallback);
    await new Promise((r) => setTimeout(r, 1200));
    expectState(await fire(s.body, event, {}, OLD), 200, event === 'finish' ? 'done' : 'quit');
  };
  await Promise.all([behind('finish'), behind('finish'), behind('finish'), behind('finish'), behind('quit')]);

  const res = await call('GET', '/health?min=1', { headers: { Accept: 'application/json' } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^application\/json/);
  assert.equal(res.body.days, 28);
  assert.equal(res.body.minSample, 1);
  assert.equal(res.body.coverageEvents, 5);
  assert.equal(Date.parse(res.body.until) - Date.parse(res.body.since), 28 * 86_400_000);
  const ids = res.body.journeys.map((j) => j.id);
  assert.deepEqual(ids, [...ids].sort());

  const j = res.body.journeys.find((x) => x.id === 'J-901');
  assert.deepEqual(
    { id: j.id, name: j.name, version: j.version, tier: j.tier, overall: j.overall, rated: j.rated },
    { id: 'J-901', name: 'Health fixture', version: 1, tier: 'supporting', overall: 'red', rated: 3 },
  );
  const [effectiveness, efficiency, satisfaction, coverage, inclusion] = j.dimensions;
  assert.deepEqual(effectiveness, {
    dimension: 'effectiveness', metric: 'success_rate', better: 'higher', green: 0.8, amber: 0.5,
    value: 0.875, status: 'green', counts: { started: 10, finished: 8, succeeded: 7 },
  });
  assert.equal(efficiency.metric, 'median_minutes_to_final');
  assert.equal(efficiency.better, 'lower');
  // Four of seven took 1.2 s on a fallback step, which is left out: counted, the median would be 0.02.
  assert.ok(efficiency.value >= 0 && efficiency.value < 0.01, `minutes: ${efficiency.value}`);
  assert.equal(efficiency.status, 'green');
  assert.deepEqual(efficiency.counts, { succeeded: 7 });
  assert.deepEqual(satisfaction, {
    dimension: 'satisfaction', metric: 'task_csat', better: 'higher', green: 4.2, amber: 3.8, value: null, status: 'no data', counts: {},
  });
  assert.deepEqual(coverage, {
    dimension: 'coverage', metric: 'transitions_tested', better: 'higher', green: 1, amber: 0.8,
    value: 0.6, status: 'red', counts: { tested: 3, total: 5 },
  });
  assert.equal(inclusion.status, 'no data');
  assert.deepEqual(j.untested, [
    { from: 'a', event: 'quit', to: 'quit' },
    { from: 'b', event: 'back', to: 'a' },
  ]);
  // The one that quit after a fallback is left behind by the app: counted apart, not rated.
  assert.deepEqual(j.channels, [
    { channel: 'ios', started: 7, finished: 6, succeeded: 5 },
    { channel: 'web', started: 3, finished: 2, succeeded: 2 },
  ]);
  assert.deepEqual(j.fallbacks, { instances: 5, stranded: 1 });

  // Below the sample size, effectiveness and efficiency are not rated.
  const few = await call('GET', '/health', { headers: { Accept: 'application/json' } });
  const j2 = few.body.journeys.find((x) => x.id === 'J-901');
  assert.equal(few.body.minSample, 20);
  assert.deepEqual(j2.dimensions.map((d) => d.status), ['too few', 'too few', 'no data', 'red', 'no data']);
  assert.equal(j2.rated, 1);

  // J-014 has no coverage events here, and J-900 no health block.
  const j014 = few.body.journeys.find((x) => x.id === 'J-014');
  assert.equal(j014.dimensions[3].value, null);
  assert.deepEqual(j014.untested, []);
  const j900 = few.body.journeys.find((x) => x.id === 'J-900');
  assert.deepEqual(j900.dimensions.map((d) => [d.metric, d.status]), Array(5).fill([null, 'no data']));
  assert.equal(j900.overall, 'no data');
});

test('the health dashboard is an HTML table for browsers', async () => {
  const res = await fetch(`${BASE}/health?days=7`, { headers: { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/html/);
  const html = await res.text();
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /<table/);
  for (const id of ['J-014', 'J-015', 'J-901']) assert.ok(html.includes(id), id);
  assert.ok(html.includes('transitions_tested'));
  const plain = await fetch(`${BASE}/health`);
  assert.match(plain.headers.get('content-type'), /^text\/html/);
});

test('the health dashboard checks its parameters', async () => {
  for (const q of ['days=0', 'days=x', 'min=0', 'min=1.5']) {
    expectProblem(await call('GET', `/health?${q}`, { headers: { Accept: 'application/json' } }), 400, 'bad-request');
  }
  expectProblem(await call('POST', '/health', { headers: { Accept: 'application/json' } }), 405, 'method-not-allowed');
});

// The inspector's endpoints; run.sh starts the engine with INSPECTOR=true. See "Inspector" in engines/README.md.
const preview = (journey, state, body, headers) => call('POST', `/journeys/${journey}/states/${state}/preview`, { body, headers });

// A journey file as the definition endpoint gives it back: every transition in object form.
async function fileDefinition(path) {
  const { readFileSync } = await import('node:fs');
  const def = JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));
  const asTransition = (t) => (typeof t === 'string' ? { target: t } : t);
  for (const state of Object.values(def.machine.states)) {
    if (state.on) for (const event of Object.keys(state.on)) state.on[event] = asTransition(state.on[event]);
    if (state.always) state.always = state.always.map(asTransition);
  }
  for (const event of Object.keys(def.machine.anyState ?? {})) def.machine.anyState[event] = asTransition(def.machine.anyState[event]);
  return def;
}

test('the definition is the journey file, with every transition in object form', async () => {
  for (const [id, path] of [['J-014', 'journeys/J-014.json'], ['J-015', 'journeys/J-015.json'], ['J-902', 'conformance/journeys/J-902.json'], ['J-903', 'conformance/journeys/J-903.json']]) {
    const res = await call('GET', `/journeys/${id}/definition`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.match(res.headers.get('content-type'), /^application\/vnd\.journey-atlas\+json/);
    assert.deepEqual(res.body, await fileDefinition(path));
  }
  const j015 = (await call('GET', '/journeys/J-015/definition')).body;
  assert.deepEqual(j015.machine.states.failed.on.retry, { target: 'choose-device' });
  assert.deepEqual(j015.examples['cancelled-in-app'].bankid.hintCode, 'userCancel');
  // A state's own examples come with the state.
  assert.deepEqual(j015.machine.states.failed.examples.expired.bankid.hintCode, 'expiredTransaction');
  assert.equal(j015.examples.expired, undefined);
  expectProblem(await call('GET', '/journeys/J-404/definition'), 404, 'not-found');
  expectProblem(await call('POST', '/journeys/J-014/definition', { body: {} }), 405, 'method-not-allowed');
});

test('a preview draws a step on the context given, in the language asked for', async () => {
  const { examples } = (await call('GET', '/journeys/J-014/definition')).body;
  const res = await preview('J-014', 'confirm-details', examples['filled-in'], { 'Accept-Language': 'sv' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.match(res.headers.get('content-type'), /^application\/vnd\.journey-atlas\+json/);
  assert.equal(res.headers.get('content-language'), 'sv');
  assert.match(res.headers.get('vary'), /Accept-Language/i);
  assert.equal(res.headers.get('etag'), null);
  const p = res.body;
  assert.equal(p.journey, 'J-014');
  assert.equal(p.version, 12);
  assert.equal(p.state, 'confirm-details');
  assert.equal(p.outcome, undefined);
  assert.equal(p.instance, undefined);
  assert.equal(p.view.component, 'ReviewAndConfirm@2');
  assert.equal(p.view.props.title, 'Kontrollera din faktura');
  assert.equal(p.view.props.primaryAction.props.label, 'Skicka faktura');
  assert.deepEqual(p.context, examples['filled-in']);
  assert.deepEqual(p.actions, {
    send: { target: 'invoice-sent', guard: 'invoiceIsComplete', passes: true },
    edit: { target: 'create-invoice', guard: null, passes: true },
    'edit-client': { target: 'add-client', guard: null, passes: true },
  });
  assert.equal(p.always, undefined);
  assert.equal(p.next, undefined);
  assert.deepEqual(p.links, { journey: { href: '/journeys/J-014' }, definition: { href: '/journeys/J-014/definition' } });
});

test('a preview lists every action, with whether its guard holds', async () => {
  const empty = await preview('J-014', 'confirm-details');
  assert.equal(empty.status, 200, JSON.stringify(empty.body));
  assert.deepEqual(empty.body.context, {});
  assert.deepEqual(empty.body.actions.send, { target: 'invoice-sent', guard: 'invoiceIsComplete', passes: false });
  // anyState events are actions of every step that does not have its own.
  const ask = await preview('J-903', 'ask');
  assert.deepEqual(ask.body.actions, {
    next: { target: 'done', guard: null, passes: true },
    back: { target: 'start', guard: null, passes: true },
    stay: { target: 'ask', guard: null, passes: true },
    quit: { target: 'quit', guard: null, passes: true },
  });
  const voice = await preview('J-014', 'confirm-details', {}, { 'Journey-Channel': 'voice' });
  assert.equal(voice.body.view.props.primaryAction.props.label, 'Say send to send the invoice');
});

test('views may use any kept major version of a component, each with its own props', async () => {
  // Stamp@1 and Stamp@2 have a text label, Stamp@3 a text heading; Stamp alone is the latest.
  const drawn = {};
  for (const state of ['first', 'second', 'third', 'latest']) {
    const res = await preview('J-904', state, {}, { 'Accept-Language': 'sv' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    drawn[state] = res.body.view;
  }
  assert.deepEqual(drawn.first, { component: 'Stamp@1', props: { label: 'Stämplad med en etikett', action: 'next' } });
  assert.deepEqual(drawn.second, { component: 'Stamp@2', props: { label: 'Stämplad med en etikett', tone: 'bold', action: 'next' } });
  assert.deepEqual(drawn.third, { component: 'Stamp@3', props: { heading: 'Stämplad med en rubrik', tone: 'loud', action: 'next' } });
  assert.deepEqual(drawn.latest, { component: 'Stamp', props: { heading: 'Stämplad med en rubrik', action: 'next' } });

  // An instance goes through every version the same way.
  let { body: rep } = await start('J-904');
  for (const state of ['first', 'second', 'third', 'latest', 'badged']) {
    assert.equal(rep.state, state);
    rep = (await fire(rep, 'next')).body;
  }
  assert.equal(rep.state, 'done');
});

test('a step is drawn in the component versions the app has, stepping down with each schema\'s downgrade', async () => {
  const draw = async (state, components) => {
    const res = await preview('J-904', state, {}, { 'Accept-Language': 'en', ...(components ? { 'Journey-Components': components } : {}) });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.match(res.headers.get('vary') ?? '', /Journey-Components/);
    return res.body.fallback ? { fallback: res.body.fallback, view: res.body.view } : res.body.view;
  };
  const fallback = (...components) => ({ fallback: { reason: 'update', components }, view: null });
  // Stamp@3 steps down to 2, renaming heading to label, with the heading's copy, and mapping loud
  // to bold, and on to 1, dropping tone.
  const third = { component: 'Stamp@3', props: { heading: 'Stamped with a heading', tone: 'loud', action: 'next' } };
  assert.deepEqual(await draw('third', 'Button@1, Stamp@2'), { component: 'Stamp@2', props: { label: 'Stamped with a heading', tone: 'bold', action: 'next' } });
  assert.deepEqual(await draw('third', 'Stamp@1'), { component: 'Stamp@1', props: { label: 'Stamped with a heading', action: 'next' } });
  // The highest version the app has is used, and the latest is named so.
  assert.deepEqual(await draw('third', 'Stamp@1, Stamp@3'), third);
  assert.deepEqual(await draw('latest', 'Stamp@2'), { component: 'Stamp@2', props: { label: 'Stamped with a heading', action: 'next' } });
  // Without the header the step is as written. An app without the component at all gets a fallback.
  assert.deepEqual(await draw('third'), third);
  assert.deepEqual(await draw('third', 'Button@1'), fallback('Stamp@3'));
  // Version 2 has no badge, and the downgrade does not drop it: the result would not be a valid
  // Stamp@2, so the step cannot reach the app, which gets a fallback.
  assert.deepEqual(await draw('badged', 'Stamp@2'), fallback('Stamp@3'));

  // An instance is drawn the same way, with the same version and ETag for every app.
  let rep = (await start('J-904')).body;
  rep = (await fire(rep, 'next')).body;
  rep = (await fire(rep, 'next')).body;
  assert.equal(rep.state, 'third');
  const plain = await call('GET', rep.links.self.href);
  const old = await call('GET', rep.links.self.href, { headers: { 'Journey-Components': 'Stamp@1' } });
  assert.equal(old.headers.get('etag'), plain.headers.get('etag'));
  assert.match(old.headers.get('vary'), /Journey-Components/);
  assert.equal(old.body.view.component, 'Stamp@1');
  assert.equal(plain.body.view.component, 'Stamp@3');
});

test('a step the app cannot draw is a fallback, with no actions, and changes nothing', async () => {
  const { body: rep } = await start('J-900', { count: 1, who: 'me' });
  const plain = await call('GET', rep.links.self.href);
  // J-900's step is a Notice holding a Button: an app with only the Notice lacks the Button.
  const old = await call('GET', rep.links.self.href, { headers: { 'Journey-Components': 'Notice@1' } });
  expectState(old, 200, 'waiting');
  assert.equal(old.body.view, null);
  assert.equal(old.body.fallback.reason, 'update');
  assert.equal(old.body.fallback.components.length, 1);
  assert.match(old.body.fallback.components[0], /^Button@\d+$/);
  assert.deepEqual(old.body.actions, {});
  assert.deepEqual(old.body.links, plain.body.links);
  assert.equal(old.headers.get('etag'), plain.headers.get('etag'));
  assert.equal(plain.body.fallback, undefined);
  assert.ok(plain.body.actions.finish);
  // Nothing was saved: the history is still the start, and the browser can go on.
  assert.equal((await call('GET', rep.links.history.href)).body.entries.length, 1);
  expectState(await fire(rep, 'finish'), 200, 'done');
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OLD_APP = { headers: { 'Journey-Components': 'Notice@1' } };

// Retention, looked for every 200 ms here. J-913 keeps finished instances for 2 s and abandoned ones for 1 s.
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const goneWithin = async (rep, ms) => {
  for (const until = Date.now() + ms; Date.now() < until; await pause(100)) {
    if ((await call('GET', rep.links.self.href)).status === 404) return;
  }
  assert.fail(`${rep.links.self.href} was still there after ${ms} ms`);
};
const startedOf = async (journey) =>
  (await call('GET', '/health?days=1', { headers: { Accept: 'application/json' } })).body.journeys.find((j) => j.id === journey).dimensions[0].counts;

test('finished and abandoned instances go when their retention is over, and health still counts them', async () => {
  const before = await startedOf('J-913');
  const finished = await fire((await start('J-913', { name: 'Kim' })).body, 'finish');
  expectState(finished, 200, 'done');
  const quit = await fire((await start('J-913', { name: 'Kim' })).body, 'quit');
  const idle = await start('J-913', { name: 'Kim' });
  await Promise.all([goneWithin(quit.body, 3000), goneWithin(idle.body, 3000)]);
  // Finished ones are kept for longer than abandoned ones.
  expectState(await call('GET', finished.body.links.self.href), 200, 'done');
  await goneWithin(finished.body, 3000);
  for (const { body } of [finished, idle]) {
    expectProblem(await call('GET', body.links.history.href), 404, 'not-found');
    expectProblem(await call('POST', `${body.links.self.href}/events/finish`, { body: {} }), 404, 'not-found');
  }
  const after = await startedOf('J-913');
  assert.deepEqual([after.started - before.started, after.finished - before.finished, after.succeeded - before.succeeded], [3, 2, 1]);
});

test('an instance whose timer is still to come is not abandoned', async () => {
  // It times out after 3 s, and is kept for 1 s once nothing more will happen to it.
  const { body } = await start('J-914');
  await pause(2200);
  expectState(await call('GET', body.links.self.href), 200, 'ask');
  await goneWithin(body, 4500);
});

test('a caller whose called instance is abandoned goes on by onError', async () => {
  const waiting = await fire((await start('J-915')).body, 'call');
  expectState(waiting, 200, 'calling');
  let current;
  for (let i = 0; i < 40; i++) {
    await pause(100);
    current = await call('GET', waiting.body.links.self.href);
    if (current.body.state !== 'calling') break;
  }
  expectState(current, 200, 'lost');
  assert.equal(current.body.links.call, undefined);
  const last = (await call('GET', current.body.links.history.href)).body.entries.at(-1);
  assert.deepEqual([last.event, last.from, last.to, last.channel, last.actor], ['return:removed', 'calling', 'lost', 'system', 'system']);
});

test('a change stream hears that its instance is gone', async () => {
  const { body } = await start('J-913');
  const stream = await changes(body);
  try {
    assert.deepEqual(await stream.next(), { type: 'change', data: { etag: '"v1"' } });
    assert.deepEqual(await stream.next(5000), { type: 'change', data: { etag: '"v2"' } });
  } finally {
    stream.close();
  }
  expectProblem(await call('GET', body.links.self.href), 404, 'not-found');
});

// Erasure is for a host's own code, so J-916 erases the instance its context names from a side effect.
const erase = async (instance) => {
  const res = await fire((await start('J-916', { instance })).body, 'erase');
  expectState(res, 200, 'ask');
  return res.body.context.result;
};

test('an erased instance goes at once, with those linked to it by call and then', async () => {
  const before = await startedOf('J-906');
  const calling = (await fire((await start('J-906', { name: 'Kim' })).body, 'ask')).body;
  const called = (await call('GET', calling.links.call.href)).body;
  const other = (await start('J-906')).body;
  assert.deepEqual(await erase(called.instance), { erased: 2, postponed: [] });
  for (const rep of [calling, called]) {
    expectProblem(await call('GET', rep.links.self.href), 404, 'not-found');
    expectProblem(await call('GET', rep.links.history.href), 404, 'not-found');
    expectProblem(await call('POST', `${rep.links.self.href}/events/finish`, { body: {} }), 404, 'not-found');
  }
  expectState(await call('GET', other.links.self.href), 200, 'start');
  // One that had not ended counts as started, not as finished without success.
  const after = await startedOf('J-906');
  assert.deepEqual([after.started - before.started, after.finished - before.finished], [2, 0]);
  assert.deepEqual(await erase(called.instance), { erased: 0, postponed: [] });
});

test('a finished instance that must be kept is erased once its time has passed, and an unfinished one at once', async () => {
  const running = (await start('J-917', { name: 'Kim' })).body;
  assert.deepEqual(await erase(running.instance), { erased: 1, postponed: [] });
  expectProblem(await call('GET', running.links.self.href), 404, 'not-found');

  const { body } = await start('J-917', { name: 'Kim' });
  expectState(await fire(body, 'finish'), 200, 'done');
  const { erased, postponed } = await erase(body.instance);
  assert.equal(erased, 0);
  assert.deepEqual(postponed.map(({ until: _until, ...p }) => p), [{ journey: 'J-917', instance: body.instance, reason: 'Accounting law' }]);
  const left = Date.parse(postponed[0].until) - Date.now();
  assert.ok(left > 0 && left <= 3000, postponed[0].until);
  await pause(1500);
  expectState(await call('GET', body.links.self.href), 200, 'done');
  await goneWithin(body, 3500);
});

test('an instance\'s id is 16 hexadecimal digits, by which the apps know a journey\'s address', async () => {
  for (const id of ['J-900', 'J-014']) assert.match((await start(id)).body.instance, /^[0-9a-f]{16}$/);
});

// Changing a share is for a host's own code, so J-921 does it from a side effect.
const release = async (share, by = 'kim', reason = 'A test') => fire((await start('J-921', { journey: 'J-919', share, by, reason })).body, 'release');

test('new instances start on a candidate only once it has a share, and those on it run on when it is stopped', async () => {
  const before = await start('J-919', { name: 'Kim' });
  assert.equal(before.body.version, 1);
  assert.equal(before.body.links.journey.href, '/journeys/J-919');
  // What a client may set is for the version it gets to say.
  expectProblem(await start('J-919', { note: 'x' }), 422, 'invalid-context');

  const all = await release(100, 'kim', 'Everyone');
  expectState(all, 200, 'ask');
  const { changes, ...now } = all.body.context.result;
  assert.deepEqual(now, { journey: 'J-919', current: 1, candidate: 2, share: 100 });
  assert.deepEqual(changes[0], { share: 100, by: 'kim', reason: 'Everyone' });
  const on = await start('J-919', { note: 'x' });
  assert.equal(on.body.version, 2);
  // An instance that started before stays on its version.
  expectState(await fire(before.body, 'finish'), 200, 'done');

  const stopped = await release(0, 'robin', 'Enough');
  assert.deepEqual(stopped.body.context.result.changes.slice(0, 2), [{ share: 0, by: 'robin', reason: 'Enough' }, { share: 100, by: 'kim', reason: 'Everyone' }]);
  assert.equal((await start('J-919')).body.version, 1);
  const running = await fire(on.body, 'finish');
  expectState(running, 200, 'check');
  assert.equal(running.body.version, 2);
});

test('an instance on another version than the current one links to that version of its journey', async () => {
  await release(100);
  const { body } = await start('J-919');
  await release(0);
  assert.equal(body.links.journey.href, '/journeys/J-919?version=2');
  const theirs = await call('GET', body.links.journey.href);
  assert.equal(theirs.body.version, 2);
  assert.deepEqual(theirs.body.stages.map((s) => s.id), ['ask', 'check']);
  const current = await call('GET', '/journeys/J-919');
  assert.equal(current.body.version, 1);
  assert.deepEqual(current.body.stages.map((s) => s.id), ['ask']);
  assert.deepEqual((await call('GET', '/journeys/J-919?version=1')).body, current.body);
  expectProblem(await call('GET', '/journeys/J-919?version=9'), 404, 'not-found');
  for (const version of ['0', 'x', '-1', '']) expectProblem(await call('GET', `/journeys/J-919?version=${version}`), 400, 'bad-request');
});

test('without a session or a key, a share is left to chance', async () => {
  await release(50);
  const started = await Promise.all(Array.from({ length: 60 }, () => start('J-919')));
  await release(0);
  const candidates = started.filter((s) => s.body.version === 2).length;
  // Outside this once in more than a million runs.
  assert.ok(candidates > 10 && candidates < 50, `${candidates} of 60`);
});

test('health shows a candidate beside the current version, measured since it was first released', async () => {
  const healthOf = async (id) =>
    (await call('GET', '/health?min=1', { headers: { Accept: 'application/json' } })).body.journeys.find((j) => j.id === id);
  await release(100);
  const before = (await healthOf('J-919')).release;
  // One finishes on the candidate, and one is left at its extra step.
  for (const events of [['finish', 'finish'], ['finish']]) {
    let { body } = await start('J-919');
    for (const event of events) body = (await fire(body, event)).body;
  }
  await release(0);
  expectState(await fire((await start('J-919')).body, 'finish'), 200, 'done');

  const j = await healthOf('J-919');
  assert.equal(j.version, 1);
  const { candidate, share, since, versions } = j.release;
  assert.deepEqual({ candidate, share, since, versions: versions.map((v) => v.version) }, { candidate: 2, share: 0, since: before.since, versions: [1, 2] });
  assert.match(since, /^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
  const added = versions.map((v, i) => {
    const [now, then] = [v, before.versions[i]].map((x) => x.dimensions[0].counts);
    return [now.started - then.started, now.finished - then.finished, now.succeeded - then.succeeded];
  });
  assert.deepEqual(added, [[1, 1, 1], [2, 1, 1]]);
  // Both are rated against the current version's thresholds; the candidate's own are lower.
  for (const v of versions) {
    assert.deepEqual([v.dimensions[0].green, v.dimensions[0].value, v.dimensions[0].status, v.overall], [0.8, 1, 'green', 'green']);
    assert.deepEqual(Object.keys(v).sort(), ['channels', 'dimensions', 'fallbacks', 'overall', 'rated', 'untested', 'version']);
  }
  // The journey's own figures are over every version, and a journey without a candidate has no comparison.
  assert.ok(j.dimensions[0].counts.started >= versions[0].dimensions[0].counts.started + versions[1].dimensions[0].counts.started);
  assert.equal((await healthOf('J-901')).release, null);
  const html = await (await fetch(`${BASE}/health`)).text();
  assert.match(html, /J-919 v1 <small>current, since /);
  assert.match(html, /J-919 v2 <small>candidate, 0 % of new instances, since /);
});

test('the inspector can show the candidate, or any version by its number', async () => {
  const list = (await call('GET', '/journeys')).body.journeys;
  assert.equal(list.find((j) => j.id === 'J-919').candidate, 2);
  assert.equal(list.find((j) => j.id === 'J-901').candidate, null);

  const states = async (query) => Object.keys((await call('GET', `/journeys/J-919/definition${query}`)).body.machine.states).sort();
  assert.deepEqual(await states(''), ['ask', 'done']);
  assert.deepEqual(await states('?version=2'), ['ask', 'check', 'done']);
  expectProblem(await call('GET', '/journeys/J-919/definition?version=9'), 404, 'not-found');
  expectProblem(await call('GET', '/journeys/J-919/definition?version=x'), 400, 'bad-request');

  const preview = await call('POST', '/journeys/J-919/states/check/preview?version=2', { body: {} });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.version, 2);
  assert.deepEqual(preview.body.links, {
    journey: { href: '/journeys/J-919?version=2' }, definition: { href: '/journeys/J-919/definition?version=2' },
  });
  expectProblem(await call('POST', '/journeys/J-919/states/check/preview', { body: {} }), 404, 'not-found');
});

test('a share is a percentage with at most two decimals, and its change needs a name and a reason', async () => {
  for (const [share, by, reason] of [[101], [-1], [0.123], [5, ''], [5, 'kim', ' ']]) {
    expectProblem(await release(share, by, reason), 502, 'invoke-failed');
  }
  assert.equal((await release(0.25)).body.context.result.share, 0.25);
  assert.equal((await release(0)).body.context.result.share, 0);
  expectProblem(await fire((await start('J-921', { journey: 'J-900', share: 5, by: 'kim', reason: 'x' })).body, 'release'), 502, 'invoke-failed');
});

test('a fallback step pauses the timer for at most FALLBACK_PAUSE_MAX_MS', async () => {
  // J-900 expires after 2 s. Paused at once, it would expire 4 s (the suite's limit) plus 2 s later.
  const t0 = Date.now();
  const { body: rep } = await start('J-900', { count: 1 });
  expectState(await call('GET', rep.links.self.href, OLD_APP), 200, 'waiting');
  await sleep(2700);
  expectState(await call('GET', rep.links.self.href, OLD_APP), 200, 'waiting');
  let current;
  for (let i = 0; i < 40; i++) {
    await sleep(200);
    current = await call('GET', rep.links.history.href);
    if (current.body.entries.at(-1).event === 'timeout') break;
  }
  const elapsed = Date.now() - t0;
  assert.equal(current.body.entries.at(-1).event, 'timeout');
  assert.ok(elapsed >= 5500 && elapsed <= 8000, `expired after ${elapsed} ms`);
});

test('a step drawn without a fallback resumes the paused timer with the time it had left', async () => {
  // Paused at 0 with 2 s left and resumed at 1.5 s, J-900 expires at about 3.5 s, not 2 s or 6 s.
  const { body: rep } = await start('J-900', { count: 1 });
  await call('GET', rep.links.self.href, OLD_APP);
  await sleep(1500);
  expectState(await call('GET', rep.links.self.href), 200, 'waiting');
  await sleep(1200);
  expectState(await call('GET', rep.links.self.href), 200, 'waiting');
  await sleep(1900);
  expectState(await call('GET', rep.links.self.href), 200, 'expired');
});

test('a timer with pausesOnFallback false runs on through a fallback step', async () => {
  const { body: rep } = await start('J-905', { count: 1 });
  expectState(await call('GET', rep.links.self.href, OLD_APP), 200, 'waiting');
  await sleep(2800);
  expectState(await call('GET', rep.links.self.href, OLD_APP), 200, 'expired');
});

test('a preview of a final step has its outcome and no actions', async () => {
  const { examples } = (await call('GET', '/journeys/J-014/definition')).body;
  const sent = await preview('J-014', 'invoice-sent', examples['filled-in']);
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal(sent.body.outcome, 'success');
  assert.deepEqual(sent.body.actions, {});
  assert.equal(sent.body.view.component, 'Confirmation@1');
  assert.match(sent.body.view.props.message, /Acme AB/);
  const abandoned = await preview('J-014', 'abandoned');
  assert.equal(abandoned.body.outcome, 'abandoned');
  assert.equal(abandoned.body.view, null);
});

test('a preview of a decision state shows where each entry leads and which is taken', async () => {
  const { examples } = (await call('GET', '/journeys/J-015/definition')).body;
  const done = await preview('J-015', 'check-qr', examples.identified);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.view, null);
  assert.deepEqual(done.body.actions, {});
  assert.deepEqual(done.body.always, [
    { target: 'identified', guard: 'bankidComplete', passes: true },
    { target: 'failed', guard: 'bankidFailed', passes: false },
    { target: 'waiting-qr', guard: null, passes: true },
  ]);
  assert.equal(done.body.next, 'identified');
  assert.equal((await preview('J-015', 'check-qr', examples['scan-qr'])).body.next, 'waiting-qr');
  assert.equal((await preview('J-015', 'check-app', examples['cancelled-in-app'])).body.next, 'failed');
});

test('a preview saves nothing and runs no side effect or provider', { skip: !process.env.ANALYTICS_FILE && 'ANALYTICS_FILE not set' }, async () => {
  const { readFileSync } = await import('node:fs');
  const lines = () => readFileSync(process.env.ANALYTICS_FILE, 'utf8').split('\n').filter(Boolean).length;
  const before = lines();
  // ready loads conformance.count and conformance.check whenever an instance comes to rest there.
  const ready = await preview('J-902', 'ready');
  assert.equal(ready.status, 200, JSON.stringify(ready.body));
  assert.deepEqual(ready.body.context, {});
  await preview('J-014', 'confirm-details', { client: { email: 'x@fail.example' } });
  assert.equal(lines(), before);
});

test('a journey\'s summary lists its stages, each with the event that enters it when it has one', async () => {
  const mail = await call('GET', '/journeys/J-018');
  assert.equal(mail.status, 200);
  assert.deepEqual(mail.body.stages.find((s) => s.id === 'archive'), { id: 'archive', states: ['archive'], enter: { event: 'folder', values: { 'mail.folder': 'archive' } } });
  assert.deepEqual(mail.body.stages.find((s) => s.id === 'write').enter, { event: 'compose', values: {} });
  assert.deepEqual(mail.body.stages.find((s) => s.id === 'read'), { id: 'read', states: ['reading', 'not-found', 'move-failed'] });
  assert.deepEqual(mail.body.stages.map((s) => s.id), ['inbox', 'sent', 'archive', 'trash', 'read', 'write', 'sign-out', 'done']);
  // Found by its path as by its id.
  assert.deepEqual((await call('GET', '/journeys/mail')).body.stages, mail.body.stages);
});

test('a state\'s title is its copy in the step\'s language, in instances and previews, and null without one', async () => {
  const s = await start('J-018', undefined, { 'Accept-Language': 'sv' });
  assert.equal(s.body.title, 'Inkorg');
  const sent = await fire(s.body, 'folder', { 'mail.folder': 'sent' });
  assert.equal(sent.body.title, 'Sent');
  // A title reads the context, as a view's text does.
  const reading = await fire(sent.body, 'open', { 'mail.open': 'm-5' });
  assert.equal(reading.body.title, reading.body.context.mail.message.subject);
  assert.ok(reading.body.title.length > 0);
  // A state without a title has none.
  const other = await start('J-014');
  assert.ok('title' in other.body);
  assert.equal(other.body.title, null);
  // A preview has the state's title too, and a decision state, which is never shown, none.
  assert.equal((await preview('J-018', 'trash', {}, { 'Accept-Language': 'sv' })).body.title, 'Papperskorg');
  assert.equal((await preview('J-018', 'choose-folder', {})).body.title, null);
});

test('a preview checks its journey, state and context', async () => {
  expectProblem(await preview('J-404', 'add-client'), 404, 'not-found');
  expectProblem(await preview('J-014', 'nowhere'), 404, 'not-found');
  expectProblem(await preview('J-014', 'add-client', { secret: true }), 422, 'invalid-context');
  expectProblem(await preview('J-014', 'add-client', [1, 2]), 400, 'bad-request');
  expectProblem(await preview('J-014', 'add-client', '{not json'), 400, 'bad-request');
  expectProblem(await call('GET', '/journeys/J-014/states/add-client/preview'), 405, 'method-not-allowed');
  expectProblem(await preview('J-014', 'add-client', {}, { Accept: 'text/html' }), 406, 'not-acceptable');
});

// The journey editor's endpoints, served with the inspector. See "Authoring" in engines/README.md.
const readRepoFile = async (path) => (await import('node:fs')).readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const draft = (kind, body, headers) => call('POST', `/drafts/${kind}`, { body, headers });

test('the source of a journey is its file, byte for byte, with its path from the base folder', async () => {
  for (const [id, path] of [['J-014', 'journeys/J-014.json'], ['J-016', 'journeys/J-016.json'], ['J-902', 'conformance/journeys/J-902.json']]) {
    const res = await call('GET', `/journeys/${id}/source`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.path, path);
    assert.equal(res.body.text, await readRepoFile(path));
  }
  expectProblem(await call('GET', '/journeys/J-404/source'), 404, 'not-found');
  expectProblem(await call('POST', '/journeys/J-014/source', { body: {} }), 405, 'method-not-allowed');
});

test('the copy source is every copy file, in merge order, byte for byte', async () => {
  const res = await call('GET', '/copy/source');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.files.map((f) => f.path), ['copy/catalog.json', 'conformance/copy.json']);
  for (const file of res.body.files) assert.equal(file.text, await readRepoFile(file.path));
});

test('authoring lists the components, handlers and context schemas a draft may use', async () => {
  const res = await call('GET', '/authoring');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const names = res.body.components.map((c) => `${c.component}@${c.version.split('.')[0]}`);
  for (const name of ['Form@3', 'Button@1', 'Stamp@1', 'Stamp@2', 'Stamp@3']) assert.ok(names.includes(name), `${name} in ${names}`);
  for (const guard of ['clientIsValid', 'bankidComplete', 'screeningCleared']) assert.ok(res.body.guards.includes(guard), guard);
  assert.ok(res.body.services.includes('invoices.send'));
  assert.ok(res.body.providers.includes('conformance.count'));
  assert.deepEqual(res.body.guards, [...res.body.guards].sort());
  assert.ok(res.body.contextRefs.includes('schemas/context/invoice.json'));
  assert.deepEqual(res.body.contextRefs, [...new Set(res.body.contextRefs)].sort());
  assert.deepEqual(Object.keys(res.body.supported.platforms).sort(), ['android', 'ios']);
});

test('a draft validates as the engine validates journeys at startup', async () => {
  const { readdirSync } = await import('node:fs');
  for (const path of ['journeys/J-014.json', 'journeys/J-016.json', 'conformance/journeys/J-904.json']) {
    const res = await draft('validate', { journey: JSON.parse(await readRepoFile(path)) });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body, { errors: [] }, path);
  }
  for (const name of readdirSync(new URL('invalid/', import.meta.url))) {
    const journey = JSON.parse(await readRepoFile(`conformance/invalid/${name}`));
    const res = await draft('validate', { journey });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.errors.some((e) => e.includes(journey.$expect)), `${name}: ${JSON.stringify(res.body.errors)} has no "${journey.$expect}"`);
  }
});

test('a draft\'s copy entries add to the loaded catalog, and are checked with it', async () => {
  const journey = JSON.parse(await readRepoFile('journeys/J-014.json'));
  journey.machine.states['add-client'].view.props.title = { key: 'j014.add-client.draft-title' };
  const missing = await draft('validate', { journey });
  assert.ok(missing.body.errors.some((e) => e.includes('j014.add-client.draft-title')), JSON.stringify(missing.body));
  // J-014 is golden, so a key needs text in every locale.
  const english = await draft('validate', { journey, copy: { 'j014.add-client.draft-title': { en: 'Who is it for?' } } });
  assert.ok(english.body.errors.some((e) => e.includes('"sv"')), JSON.stringify(english.body));
  const both = await draft('validate', { journey, copy: { 'j014.add-client.draft-title': { en: 'Who is it for?', sv: 'Vem är den till?' } } });
  assert.deepEqual(both.body, { errors: [] });
  const broken = await draft('validate', { journey, copy: { 'j014.add-client.draft-title': { en: '{unclosed', sv: 'Vem?' } } });
  assert.ok(broken.body.errors.some((e) => e.includes('j014.add-client.draft-title')), JSON.stringify(broken.body));
});

test('a draft preview draws a state of the draft as a loaded journey\'s preview draws it', async () => {
  const journey = JSON.parse(await readRepoFile('journeys/J-014.json'));
  const context = journey.examples['filled-in'];
  for (const state of ['add-client', 'confirm-details', 'invoice-sent']) {
    const loaded = await preview('J-014', state, context, { 'Accept-Language': 'sv' });
    const drafted = await draft('preview', { journey, state, context }, { 'Accept-Language': 'sv' });
    assert.equal(drafted.status, 200, JSON.stringify(drafted.body));
    assert.equal(drafted.headers.get('content-language'), 'sv');
    assert.deepEqual(drafted.body, loaded.body, state);
  }
  journey.machine.states['add-client'].view.props.title = { key: 'j014.add-client.draft-title' };
  const changed = await draft('preview', { journey, state: 'add-client', copy: { 'j014.add-client.draft-title': { en: 'Who is it for?', sv: 'Vem är den till?' } } });
  assert.equal(changed.body.view.props.title, 'Who is it for?');
  // Nothing is loaded: the journey still has its own title.
  assert.notEqual((await preview('J-014', 'add-client')).body.view.props.title, 'Who is it for?');
});

test('a draft preview of a draft that does not validate is a 422 with its errors', async () => {
  const journey = JSON.parse(await readRepoFile('journeys/J-014.json'));
  journey.machine.states['add-client'].on.save.target = 'nowhere';
  const res = await draft('preview', { journey, state: 'add-client' });
  expectProblem(res, 422, 'invalid-journey');
  assert.ok(res.body.errors.some((e) => e.includes('nowhere')), JSON.stringify(res.body));
});

test('a draft\'s path must not be another journey\'s path or id', async () => {
  const journey = JSON.parse(await readRepoFile('journeys/J-014.json'));
  assert.deepEqual((await draft('validate', { journey })).body, { errors: [] });
  for (const [path, says] of [['mail', '"mail" is also J-018\'s path'], ['J-015', 'path must be lower-case'], ['inspector', 'path "inspector" is reserved']]) {
    const res = await draft('validate', { journey: { ...journey, path } });
    assert.ok(res.body.errors.some((e) => e.includes(says)), `${path}: ${JSON.stringify(res.body)}`);
  }
});

test('drafts check their body', async () => {
  const journey = JSON.parse(await readRepoFile('journeys/J-014.json'));
  expectProblem(await draft('validate', [1]), 400, 'bad-request');
  expectProblem(await draft('validate', {}), 400, 'bad-request');
  expectProblem(await draft('validate', { journey, copy: [1] }), 400, 'bad-request');
  expectProblem(await draft('preview', { journey }), 400, 'bad-request');
  expectProblem(await draft('preview', { journey, state: 'nowhere' }), 404, 'not-found');
  expectProblem(await draft('preview', { journey, state: 'add-client', context: { secret: true } }), 422, 'invalid-context');
  expectProblem(await call('GET', '/drafts/validate'), 405, 'method-not-allowed');
});
