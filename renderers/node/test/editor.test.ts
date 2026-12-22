// The journey editor: the draft's operations as functions, and an edit session against a fake
// engine that serves a journey's file and checks drafts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { apply, forDownload, hashText, journeyText, lineDiff, newJourney, OperationRefused, referencesTo, startDraft } from '../src/draft.ts';
import type { JsonObject } from '../src/draft.ts';
import { nextJourneyId, stateOfError, toDefinition } from '../src/editor.ts';
import { catalogOf, Components, keysIn } from '../src/editor-view.ts';
import type { ComponentSchema } from '../src/engine.ts';
import { createRenderer, EngineClient } from '../src/index.ts';
import { formatJson } from '../src/json-layout.ts';
import { DESIGN_SYSTEM } from './fixture.ts';

const ROOT = join(import.meta.dirname, '../../..');
const J014 = readFileSync(join(ROOT, 'journeys/J-014.json'), 'utf8');
const j014 = () => JSON.parse(J014) as JsonObject;
type States = Record<string, JsonObject & { on?: Record<string, unknown>; always?: unknown[] }>;
const statesOf = (j: JsonObject) => (j.machine as JsonObject).states as unknown as States;
const actionProps = (component: string) => (component.startsWith('Button') ? ['action'] : component.startsWith('SummaryItem') ? ['action'] : []);

test('a draft of an unchanged journey downloads as its file, byte for byte', () => {
  const draft = startDraft('journeys/J-014.json', J014);
  assert.equal(journeyText(draft), J014);
  assert.equal(draft.base, hashText(J014));
  assert.equal(draft.id, 'J-014');
});

test('renaming a state renames it everywhere, keeping each transition in the form it is written in', () => {
  const before = j014();
  const { journey } = apply(before, { op: 'state.rename', state: 'send-failed', to: 'sending-failed' });
  const states = statesOf(journey);
  assert.equal(states['send-failed'], undefined);
  assert.ok(states['sending-failed']);
  assert.deepEqual(Object.keys(states), Object.keys(statesOf(before)).map((n) => (n === 'send-failed' ? 'sending-failed' : n)));
  assert.equal((states['confirm-details']!.on as Record<string, JsonObject>).send!.onError, 'sending-failed');
  assert.ok(((journey.stages as JsonObject[])[1]!.states as string[]).includes('sending-failed'));
  // Nothing else changed: the diff is the renamed lines.
  const diff = lineDiff(J014, formatJson(journey)).filter((l) => l && l.kind !== ' ');
  assert.ok(diff.every((l) => /send(ing)?-failed/.test(l!.text)), JSON.stringify(diff));
  // The journey given is not changed.
  assert.ok(statesOf(before)['send-failed']);
});

test('the initial state is renamed too, and renaming to a state that exists is refused', () => {
  const { journey } = apply(j014(), { op: 'state.rename', state: 'add-client', to: 'who' });
  assert.equal((journey.machine as JsonObject).initial, 'who');
  assert.throws(() => apply(j014(), { op: 'state.rename', state: 'add-client', to: 'abandoned' }), OperationRefused);
  assert.throws(() => apply(j014(), { op: 'state.rename', state: 'add-client', to: '1-bad' }), /must start with a letter/);
});

test('a state something leads to cannot be deleted, and the refusal says from where', () => {
  assert.deepEqual(referencesTo(j014(), 'send-failed'), ['confirm-details: send, on error']);
  assert.throws(() => apply(j014(), { op: 'state.delete', state: 'send-failed' }), /confirm-details: send, on error/);
  const added = apply(j014(), { op: 'state.add', name: 'spare', kind: 'step', stage: 'invoice' }).journey;
  const { journey } = apply(added, { op: 'state.delete', state: 'spare' });
  assert.equal(statesOf(journey).spare, undefined);
  assert.ok(!((journey.stages as JsonObject[])[1]!.states as string[]).includes('spare'));
});

test('renaming an event renames the view\'s actions that fire it', () => {
  const { journey, notes } = apply(j014(), { op: 'transition.set', state: 'add-client', from: 'save', event: 'next', target: 'create-invoice', guard: 'clientIsValid' }, actionProps);
  const s = statesOf(journey)['add-client']!;
  assert.deepEqual(Object.keys(s.on!), ['next']);
  assert.equal(((s.view as JsonObject).props as JsonObject & { submit: JsonObject }).submit.props && (((s.view as JsonObject).props as { submit: { props: JsonObject } }).submit.props.action), 'next');
  assert.equal(notes.length, 1);
});

test('a transition with only a target is written as a state name; one with more as an object', () => {
  const { journey } = apply(j014(), { op: 'transition.set', state: 'create-invoice', event: 'skip', target: 'confirm-details' });
  assert.equal(statesOf(journey)['create-invoice']!.on!.skip, 'confirm-details');
  const guarded = apply(journey, { op: 'transition.set', state: 'create-invoice', from: 'skip', event: 'skip', target: 'confirm-details', guard: 'invoiceHasLines', checkRequired: 'false' }).journey;
  assert.deepEqual(statesOf(guarded)['create-invoice']!.on!.skip, { target: 'confirm-details', guard: 'invoiceHasLines', checkRequired: false });
  const removed = apply(guarded, { op: 'transition.delete', state: 'create-invoice', event: 'skip' }).journey;
  assert.equal(statesOf(removed)['create-invoice']!.on!.skip, undefined);
});

test('a decision\'s branches are added, changed, moved and removed in order', () => {
  let j = apply(j014(), { op: 'state.add', name: 'route', kind: 'decision' }).journey;
  j = apply(j, { op: 'branch.set', state: 'route', target: 'invoice-sent', guard: 'invoiceIsComplete' }).journey;
  j = apply(j, { op: 'branch.set', state: 'route', target: 'create-invoice' }).journey;
  assert.deepEqual(statesOf(j).route!.always, [{ target: 'invoice-sent', guard: 'invoiceIsComplete' }, 'create-invoice']);
  j = apply(j, { op: 'branch.move', state: 'route', index: '1', direction: 'up' }).journey;
  assert.deepEqual(statesOf(j).route!.always, ['create-invoice', { target: 'invoice-sent', guard: 'invoiceIsComplete' }]);
  j = apply(j, { op: 'branch.delete', state: 'route', index: '0' }).journey;
  assert.equal(statesOf(j).route!.always!.length, 1);
});

test('stages, the record, timers and guards', () => {
  let j = apply(j014(), { op: 'stage.add', stage: 'review' }).journey;
  j = apply(j, { op: 'state.stage', state: 'send-failed', stage: 'review' }).journey;
  assert.deepEqual((j.stages as JsonObject[]).at(-1), { id: 'review', states: ['send-failed'] });
  assert.throws(() => apply(j, { op: 'stage.delete', stage: 'review' }), /still has states/);
  j = apply(j, { op: 'record.set', field: 'locales', value: 'en, sv, fi' }).journey;
  assert.deepEqual(j.locales, ['en', 'sv', 'fi']);
  j = apply(j, { op: 'record.set', field: 'trio.owner', value: 'pm-new' }).journey;
  assert.equal((j.trio as JsonObject).owner, 'pm-new');
  j = apply(j, { op: 'anyState.set', event: 'timeout', target: 'abandoned', after: 'P14D' }).journey;
  assert.deepEqual(((j.machine as JsonObject).anyState as JsonObject).timeout, { target: 'abandoned', after: 'P14D' });
  j = apply(j, { op: 'guard.declare', guard: 'isFriday', description: 'It is Friday' }).journey;
  assert.equal(((j.machine as JsonObject).guards as JsonObject).isFriday, 'It is Friday');
  assert.throws(() => apply(j, { op: 'nonsense' }), /Unknown operation/);
});

test('a download bumps the version and puts a history entry at the top', () => {
  const j = forDownload(j014(), { author: 'designer-invoicing', reason: 'Clearer title', date: '2026-12-12' });
  assert.equal(j.version, 12);
  assert.deepEqual((j.history as JsonObject[])[0], { version: 12, date: '2026-12-12', author: 'designer-invoicing', reason: 'Clearer title' });
  assert.deepEqual(Object.keys(j), Object.keys(j014()));
});

test('a line diff shows the changed lines with a little context, and gaps between', () => {
  const before = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n');
  const after = before.replace('line 3', 'line three').replace('line 25', 'line twenty-five');
  const diff = lineDiff(before, after, 1);
  assert.deepEqual(diff.map((l) => (l ? `${l.kind}${l.text}` : '…')), [
    ' line 2', '-line 3', '+line three', ' line 4', '…', ' line 24', '-line 25', '+line twenty-five', ' line 26',
  ]);
});

test('a validation error points to the state it is about', () => {
  assert.equal(stateOfError('machine.states.add-client.on.save: target "x" is not a state'), 'add-client');
  assert.equal(stateOfError('machine.initial "x" is not a state'), null);
  const def = toDefinition(j014());
  assert.deepEqual(def.machine.states['create-invoice']!.on!.next, { target: 'confirm-details', guard: 'invoiceHasLines' });
  // A transition written as a state name becomes an object.
  assert.deepEqual(def.machine.states['send-failed']!.on!.retry, { target: 'confirm-details' });
});

const SCHEMAS = ['Form', 'Button', 'TextField', 'Notice', 'ReviewAndConfirm', 'SummaryList', 'SummaryItem'].map(
  (name) => JSON.parse(readFileSync(join(ROOT, `schemas/components/${name}.json`), 'utf8')) as ComponentSchema,
);
const viewOf = (j: JsonObject, state: string) => statesOf(j)[state]!.view as JsonObject & { props: JsonObject; children: JsonObject[] };

test('a view\'s props are set by kind, in the schema\'s order, and removed when empty', () => {
  const order = 'title,description,submit,secondaryAction';
  let j = apply(j014(), { op: 'view.prop', state: 'add-client', path: '', prop: 'description', kind: 'text', value: 'j014.add-client.description', order }).journey;
  assert.deepEqual(Object.keys(viewOf(j, 'add-client').props), ['title', 'description', 'submit']);
  assert.deepEqual(viewOf(j, 'add-client').props.description, { key: 'j014.add-client.description' });
  j = apply(j, { op: 'view.prop', state: 'add-client', path: 'props/submit', prop: 'variant', kind: 'string', value: 'primary' }).journey;
  assert.equal(((viewOf(j, 'add-client').props.submit as JsonObject).props as JsonObject).variant, 'primary');
  j = apply(j, { op: 'view.prop', state: 'add-client', path: 'children/0', prop: 'required', kind: 'boolean', value: 'false' }).journey;
  assert.equal((viewOf(j, 'add-client').children[0]!.props as JsonObject).required, false);
  j = apply(j, { op: 'view.prop', state: 'add-client', path: '', prop: 'description', kind: 'text', value: '' }).journey;
  assert.equal(viewOf(j, 'add-client').props.description, undefined);
  assert.throws(() => apply(j, { op: 'view.prop', state: 'add-client', path: 'children/9', prop: 'x', value: 'y' }), /not there any more/);
});

test('a view\'s nested components and children are added, moved and removed', () => {
  let j = apply(j014(), { op: 'view.nest', state: 'add-client', path: '', prop: 'secondaryAction', component: 'Button' }).journey;
  assert.deepEqual(viewOf(j, 'add-client').props.secondaryAction, { component: 'Button' });
  j = apply(j, { op: 'view.nest', state: 'add-client', path: '', prop: 'secondaryAction', component: '' }).journey;
  assert.equal(viewOf(j, 'add-client').props.secondaryAction, undefined);
  const first = viewOf(j, 'add-client').children[0];
  j = apply(j, { op: 'view.child.add', state: 'add-client', path: '', component: 'Notice@1' }).journey;
  const n = viewOf(j, 'add-client').children.length;
  assert.deepEqual(viewOf(j, 'add-client').children[n - 1], { component: 'Notice@1' });
  j = apply(j, { op: 'view.child.move', state: 'add-client', path: 'children/0', direction: 'down' }).journey;
  assert.deepEqual(viewOf(j, 'add-client').children[1], first);
  j = apply(j, { op: 'view.child.delete', state: 'add-client', path: `children/${n - 1}` }).journey;
  assert.equal(viewOf(j, 'add-client').children.length, n - 1);
});

test('changing a component keeps the props the new one has, and says which it left out', () => {
  const components = new Components(SCHEMAS);
  const { journey, notes } = apply(j014(), { op: 'view.component', state: 'send-failed', path: '', component: 'Form@3' }, undefined, components.shapeOf);
  const view = viewOf(journey, 'send-failed');
  assert.equal(view.component, 'Form@3');
  assert.ok(notes[0]!.includes('Form@3 has no'), notes.join());
  assert.ok(!('tone' in (view.props ?? {})));
  // A state with no view gets one; an empty component removes it.
  const added = apply(j014(), { op: 'view.component', state: 'abandoned', path: '', component: 'Notice@1' }).journey;
  assert.deepEqual(viewOf(added, 'abandoned'), { component: 'Notice@1' });
  assert.equal(viewOf(apply(added, { op: 'view.component', state: 'abandoned', path: '', component: '' }).journey, 'abandoned'), undefined);
});

test('the schemas by name and major version, and the copy keys a journey uses', () => {
  const components = new Components(SCHEMAS);
  assert.equal(components.schemaOf('Form')?.component, 'Form');
  assert.equal(components.schemaOf('Form@3')?.version.split('.')[0], '3');
  assert.equal(components.schemaOf('Form@9'), null);
  assert.deepEqual(components.choices(['Button']), ['Button@1']);
  assert.deepEqual(components.shapeOf('SummaryItem'), { props: Object.keys(SCHEMAS.find((c) => c.component === 'SummaryItem')!.props!), children: false });
  assert.deepEqual(keysIn(j014()).get('common.save'), ['add-client']);
  const catalog = catalogOf([{ path: 'a.json', text: '{"k": {"en": "A"}, "j": {"en": "J"}}' }, { path: 'b.json', text: '{"k": {"en": "B"}}' }], { n: { file: 'a.json', entry: { en: 'N' } } });
  assert.deepEqual([...catalog].map(([k, c]) => `${k}:${c.file}:${c.entry.en}`).sort(), ['j:a.json:J', 'k:b.json:B', 'n:a.json:N']);
});

test('examples are added, changed in place, renamed and removed, the journey\'s and a state\'s', () => {
  assert.throws(() => apply(j014(), { op: 'examples.set', state: '', name: 'empty', json: '{}' }), /already an example "empty"/);
  let j = apply(j014(), { op: 'examples.set', state: '', name: 'spare', json: '{}' }).journey;
  assert.deepEqual(Object.keys(j.examples as JsonObject), ['filled-in', 'empty', 'spare']);
  // Changed and renamed in place.
  j = apply(j, { op: 'examples.set', state: '', from: 'filled-in', name: 'kim', json: '{ "client": { "name": "Kim" } }' }).journey;
  assert.deepEqual(Object.keys(j.examples as JsonObject), ['kim', 'empty', 'spare']);
  assert.deepEqual((j.examples as JsonObject).kim, { client: { name: 'Kim' } });
  assert.throws(() => apply(j, { op: 'examples.set', state: '', name: 'x', json: '[1]' }), /JSON object/);
  assert.throws(() => apply(j, { op: 'examples.set', state: '', name: 'x', json: '{' }), /not JSON/);
  j = apply(j, { op: 'examples.set', state: 'send-failed', name: 'down', json: '{}' }).journey;
  assert.deepEqual(statesOf(j)['send-failed']!.examples, { down: {} });
  j = apply(j, { op: 'examples.delete', state: 'send-failed', name: 'down' }).journey;
  assert.equal(statesOf(j)['send-failed']!.examples, undefined);
  // A journey's first examples go after its context.
  const bare = j014();
  delete bare.examples;
  const keys = Object.keys(apply(bare, { op: 'examples.set', state: '', name: 'a', json: '{}' }).journey);
  assert.equal(keys[keys.indexOf('context') + 1], 'examples');
});

test('a new journey starts from a template, with the next free id', () => {
  assert.equal(nextJourneyId(['J-014', 'J-017', 'J-015']), 'J-018');
  assert.equal(nextJourneyId([]), 'J-001');
  assert.equal(nextJourneyId(['X-9']), 'X-10');
  const j = newJourney({ id: 'J-018', name: 'New', schema: 'https://atlas.example.com/schemas/journey/1.json' });
  assert.equal((j.machine as JsonObject).initial, 'start');
  assert.deepEqual(Object.keys(statesOf(j)), ['start', 'done']);
  assert.equal(forDownload(j, { author: 'a', reason: 'b', date: '2026-12-12' }).version, 1);
  assert.equal(formatJson(JSON.parse(formatJson(j))), formatJson(j));
});

// An engine with J-014's file, copy and authoring, that checks drafts only for targets that are not states.
function fakeEngine(): EngineClient {
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  return new EngineClient('http://engine.test', async (input, init) => {
    const path = new URL(String(input)).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (path === '/journeys') return json(200, { journeys: [{ id: 'J-014', name: 'First invoice sent', version: 10 }] });
    if (path === '/journeys/J-014/definition') return json(200, toDefinition(j014()));
    if (path === '/journeys/J-014/source') return json(200, { path: 'journeys/J-014.json', text: J014 });
    if (path === '/copy/source') return json(200, { files: [{ path: 'copy/catalog.json', text: '{\n  "common.save": { "en": "Save", "sv": "Spara" }\n}\n' }] });
    if (path === '/authoring') {
      return json(200, {
        components: SCHEMAS, guards: ['clientIsValid'], services: ['invoices.send'], providers: [], contextRefs: [],
        // The oldest iOS app has no Notice: send-failed would be a fallback there.
        supported: { platforms: { ios: { oldest: '1.0.0', components: ['Form@3', 'Button@1', 'TextField@2', 'ReviewAndConfirm@2', 'SummaryList@2', 'SummaryItem@1'] } } },
      });
    }
    const errors = (j: JsonObject) =>
      Object.entries(statesOf(j)).flatMap(([name, s]) =>
        Object.entries(s.on ?? {}).flatMap(([event, t]) => {
          const target = typeof t === 'string' ? t : (t as JsonObject).target;
          return statesOf(j)[target as string] ? [] : [`machine.states.${name}.on.${event}: target "${target}" is not a state`];
        }));
    if (path === '/drafts/validate') return json(200, { errors: errors(body.journey) });
    if (path === '/drafts/preview') {
      const components = new Headers(init?.headers).get('journey-components');
      const view = statesOf(body.journey)[body.state]?.view as JsonObject | undefined;
      const lacks = components && view && !components.includes(String(view.component)) ? [String(view.component)] : null;
      return json(200, { journey: 'J-014', version: 10, state: body.state, view: null, context: {}, actions: {}, ...(lacks ? { fallback: { reason: 'update', components: lacks } } : {}) });
    }
    return json(404, { status: 404 });
  });
}

async function serve() {
  const handler = createRenderer({ engine: fakeEngine(), designSystem: DESIGN_SYSTEM, inspector: true, editor: true, log: () => {} });
  const server = createServer((req, res) => handler(req, res));
  await new Promise<void>((r) => server.listen(0, r));
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const post = async (body: unknown) => {
    const res = await fetch(`${base}/inspector/journeys/J-014/edit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(res.status, 200);
    return (await res.json()) as { html: string; draft: ReturnType<typeof startDraft>; select: string };
  };
  return { base, post, close: () => server.close() };
}

test('an edit session: the page, a change, a refused change, and the download', async () => {
  const app = await serve();
  try {
    const page = await (await fetch(`${app.base}/inspector/journeys/J-014/edit`)).text();
    assert.match(page, /editor\.js/);
    assert.match(page, /id="atlas-draft"/);
    assert.match(page, /<svg/);
    // The journey's page links to the editor.
    assert.match(await (await fetch(`${app.base}/inspector/journeys/J-014`)).text(), /href="\/inspector\/journeys\/J-014\/edit"/);

    const start = await app.post({ select: 'journey' });
    assert.equal(start.draft.id, 'J-014');
    const renamed = await app.post({ draft: start.draft, select: 'state=send-failed', op: { op: 'state.rename', state: 'send-failed', to: 'sending-failed' } });
    assert.equal(renamed.select, 'state=sending-failed');
    assert.ok(statesOf(renamed.draft.journey)['sending-failed']);
    assert.match(renamed.html, /Problems \(0\)/);

    const refused = await app.post({ draft: renamed.draft, select: 'state=sending-failed', op: { op: 'state.delete', state: 'sending-failed' } });
    assert.match(refused.html, /is still led to from confirm-details: send, on error/);
    assert.deepEqual(refused.draft, renamed.draft);

    const broken = await app.post({ draft: renamed.draft, op: { op: 'transition.set', state: 'add-client', from: 'save', event: 'save', target: 'nowhere', guard: 'clientIsValid' } });
    assert.match(broken.html, /Problems \(1\)/);
    assert.match(broken.html, /target &quot;nowhere&quot; is not a state/);

    const asked = await app.post({ draft: renamed.draft, op: { op: 'download', author: 'designer-invoicing', reason: 'Clearer name' } });
    asked.html = asked.html.replaceAll('&quot;', '"');
    assert.equal(asked.select, 'download');
    assert.match(asked.html, /download="J-014\.json"/);
    assert.match(asked.html, /version 12/);
    assert.match(asked.html, /data-diff="add">\+ +"onError": "sending-failed"/);
    assert.match(asked.html, /data-diff="add">\+ +"reason": "Clearer name"/);
    assert.match(asked.html, /data-diff="remove">- +"version": 11,/);
    // A draft that does not validate cannot be downloaded.
    assert.match((await app.post({ draft: broken.draft, op: { op: 'download', author: 'a', reason: 'b' } })).html, /Fix these problems before downloading/);
  } finally {
    app.close();
  }
});

test('a text\'s copy: an existing key keeps its file and gains the text typed, and both files download', async () => {
  const app = await serve();
  try {
    const start = await app.post({ select: 'state=add-client' });
    assert.match(start.html, /data-op="view\.text"/);
    assert.match(start.html, /This key is also used in|add-client/);
    const edited = await app.post({
      draft: start.draft, select: 'state=add-client',
      op: { op: 'view.text', state: 'add-client', path: 'props/submit', prop: 'label', key: 'common.save', file: 'copy/catalog.json', 'text.en': 'Save client', 'text.sv': 'Spara' },
    });
    assert.deepEqual(edited.draft.copy, { 'common.save': { file: 'copy/catalog.json', entry: { en: 'Save client', sv: 'Spara' } } });
    assert.equal(JSON.stringify(edited.draft.journey), JSON.stringify(start.draft.journey));
    const refused = await app.post({ draft: start.draft, select: 'state=add-client', op: { op: 'view.text', state: 'add-client', path: '', prop: 'title', key: 'no spaces' } });
    assert.match(refused.html, /A copy key is letters/);
    const asked = await app.post({ draft: edited.draft, op: { op: 'download', author: 'a', reason: 'b' } });
    assert.match(asked.html, /download="catalog\.json"/);
    assert.match(asked.html.replaceAll('&quot;', '"'), /data-diff="add">\+ [^<]*"common\.save": \{ "en": "Save client", "sv": "Spara" \}/);
  } finally {
    app.close();
  }
});

test('release order: a step the oldest app on a platform the journey is offered on cannot draw is warned about', async () => {
  const app = await serve();
  try {
    const problems = await app.post({ select: 'problems' });
    assert.match(problems.html, /ios: send-failed needs Notice@1/);
    assert.doesNotMatch(problems.html, /ios: add-client/);
    assert.match((await app.post({ select: 'state=send-failed' })).html, /ios: send-failed needs Notice@1/);
    // Not offered on iOS: no warning.
    const webOnly = await app.post({ draft: problems.draft, select: 'problems', op: { op: 'record.set', field: 'channels', value: 'web' } });
    assert.doesNotMatch(webOnly.html, /needs Notice/);
  } finally {
    app.close();
  }
});

test('the editor is off unless the host turns it on', async () => {
  const handler = createRenderer({ engine: fakeEngine(), designSystem: DESIGN_SYSTEM, inspector: true, log: () => {} });
  const server = createServer((req, res) => handler(req, res));
  await new Promise<void>((r) => server.listen(0, r));
  try {
    const base = `http://localhost:${(server.address() as AddressInfo).port}`;
    assert.equal((await fetch(`${base}/inspector/journeys/J-014/edit`)).status, 404);
    assert.doesNotMatch(await (await fetch(`${base}/inspector/journeys/J-014`)).text(), /\/edit"/);
  } finally {
    server.close();
  }
});

test('renaming and deleting a state follow the calls that lead to it', () => {
  let j = apply(j014(), { op: 'state.add', name: 'called', kind: 'step' }).journey;
  j = apply(j, { op: 'state.add', name: 'after', kind: 'final' }).journey;
  statesOf(j).called = { call: { journey: 'J-016', on: { success: 'after', abandoned: { target: 'after' } }, onError: 'after' } } as never;
  assert.throws(() => apply(j, { op: 'state.delete', state: 'after' }), /called: call, success; called: call, abandoned; called: call, on error/);
  const renamed = apply(j, { op: 'state.rename', state: 'after', to: 'later' }).journey;
  assert.deepEqual(statesOf(renamed).called, { call: { journey: 'J-016', on: { success: 'later', abandoned: { target: 'later' } }, onError: 'later' } });
  assert.deepEqual(toDefinition(renamed).machine.states.called!.call!.on, { success: { target: 'later' }, abandoned: { target: 'later' } });
});
