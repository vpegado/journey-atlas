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
  assert.equal(j.body.version, 10);
  assert.equal(j.body.initial, 'add-client');
  assert.deepEqual([...j.body.states].sort(), ['abandoned', 'add-client', 'confirm-details', 'create-invoice', 'invoice-sent', 'send-failed']);
  assert.deepEqual(j.body.links.instances, { href: '/journeys/J-014/instances', method: 'POST' });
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
  assert.equal(rep.version, 10);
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

test('one analytics event per transition', { skip: !process.env.ANALYTICS_FILE && 'ANALYTICS_FILE not set' }, async () => {
  const { readFileSync } = await import('node:fs');
  const d = await toConfirm(CLIENT, { 'Journey-Channel': 'ios' });
  await fire(d.body, 'send', {}, { 'Journey-Channel': 'ios' });
  const events = readFileSync(process.env.ANALYTICS_FILE, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((e) => e.instance === d.body.instance);
  assert.deepEqual(
    events.map(({ name, journey, journeyVersion, event, from, to, outcome, channel }) => ({ name, journey, journeyVersion, event, from, to, outcome, channel })),
    [
      { name: 'J-014.add-client.start', journey: 'J-014', journeyVersion: 10, event: 'start', from: null, to: 'add-client', outcome: null, channel: 'ios' },
      { name: 'J-014.add-client.save', journey: 'J-014', journeyVersion: 10, event: 'save', from: 'add-client', to: 'create-invoice', outcome: null, channel: 'ios' },
      { name: 'J-014.create-invoice.next', journey: 'J-014', journeyVersion: 10, event: 'next', from: 'create-invoice', to: 'confirm-details', outcome: null, channel: 'ios' },
      { name: 'J-014.confirm-details.send', journey: 'J-014', journeyVersion: 10, event: 'send', from: 'confirm-details', to: 'invoice-sent', outcome: 'success', channel: 'ios' },
    ],
  );
  for (const e of events) assert.ok(!Number.isNaN(Date.parse(e.at)), e.at);
});
