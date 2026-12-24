// Runs the Node engine on a throwaway database on the local Postgres (engines/postgres.sh), puts the
// renderer in front of it, and walks J-014
// the way htmx does: HX-Request, JSON bodies, and If-Match from the step's hx-headers.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { renderer } from '../src/main.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const ENGINE_PORT = 4199;
const work = mkdtempSync(join(tmpdir(), 'renderer-e2e-'));
// With POSTGRES_URL=postgres://user@host:port, as in CI, the database is made on that server with psql.
const postgresUrl = process.env.POSTGRES_URL;
const sql = (statement: string) => spawnSync('psql', [`${postgresUrl}/postgres`, '-qXc', statement], { stdio: ['ignore', 'ignore', 'inherit'] });
const postgres = (...args: string[]) => {
  if (!postgresUrl) return spawnSync(join(root, 'engines/postgres.sh'), args, { stdio: ['ignore', 'ignore', 'inherit'] });
  if (args[0] === 'start') return { status: 0 };
  return sql(args[0] === 'createdb' ? `CREATE DATABASE ${args[1]}` : `DROP DATABASE IF EXISTS ${args.at(-1)} WITH (FORCE)`);
};
const database = `atlas_renderer_e2e_${process.pid}`;
let engine: ChildProcess;
let server: Server;
let base: string;
// The same again, in front of an engine whose host issues session tokens.
let guarded: ChildProcess;
let guardedServer: Server;
let guardedBase: string;
const logs: string[] = [];

async function startEngine(port: number, env: Record<string, string>): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['--conditions=source', 'src/main.ts'], {
    cwd: join(root, 'hosts/node'),
    env: {
      ...process.env,
      PORT: String(port),
      WORKERS: '1',
      DATABASE_URL: postgresUrl
        ? `${postgresUrl}/${database}`
        : `postgres://atlas@localhost:${process.env.PGPORT ?? 5432}/${database}?host=${encodeURIComponent(join(root, 'engines/.postgres'))}`,
      ANALYTICS_LOG: join(work, 'analytics.ndjson'),
      INSPECTOR: 'true',
      ...env,
    },
    stdio: 'ignore',
  });
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(`http://localhost:${port}/journeys`, { headers: { Accept: 'application/json' } })).ok) return child;
    } catch {
      if (i > 100) throw new Error('engine did not start');
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

before(async () => {
  assert.equal(postgres('start').status, 0, 'engines/postgres.sh start failed');
  assert.equal(postgres('createdb', database).status, 0, `createdb ${database} failed`);
  engine = await startEngine(ENGINE_PORT, { SESSIONS: 'open' });
  guarded = await startEngine(ENGINE_PORT + 1, { SESSIONS: 'tokens' });
  server = createServer(renderer(`http://localhost:${ENGINE_PORT}`, (l) => logs.push(l), { inspector: true, editor: true }));
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
  guardedServer = createServer(renderer(`http://localhost:${ENGINE_PORT + 1}`, (l) => logs.push(l)));
  await new Promise<void>((r) => guardedServer.listen(0, r));
  guardedBase = `http://localhost:${(guardedServer.address() as AddressInfo).port}`;
});

after(() => {
  server?.close();
  guardedServer?.close();
  engine?.kill();
  guarded?.kill();
  // With ANALYTICS_OUT set, the run's analytics feed the health dashboard's coverage; see conformance/coverage.sh.
  const analytics = join(work, 'analytics.ndjson');
  if (process.env.ANALYTICS_OUT && existsSync(analytics)) appendFileSync(process.env.ANALYTICS_OUT, readFileSync(analytics));
  rmSync(work, { recursive: true, force: true });
  postgres('dropdb', '--force', '--if-exists', database);
});

const ifMatch = (html: string) => JSON.parse(decode(html.match(/hx-headers="([^"]*)"/)![1]!))['If-Match'] as string;
const actions = (html: string) => JSON.parse(decode(html.match(/data-actions="([^"]*)"/)![1]!)) as Record<string, string>;
const decode = (s: string) => s.replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

/** Starts J-014: the page at the instance's address, and the instance's URL on the engine. */
async function start(lang: string): Promise<{ path: string; self: string; html: string }> {
  const res = await fetch(`${base}/journeys/J-014/instances`, { method: 'POST', redirect: 'manual', headers: { 'Accept-Language': lang } });
  assert.equal(res.status, 303);
  const path = res.headers.get('location')!;
  assert.match(path, /^\/send-first-invoice\/[0-9a-f]+\/set-up$/);
  const page = await fetch(`${base}${path}`, { headers: { 'Accept-Language': lang } });
  assert.equal(page.status, 200);
  return { path, self: `/journeys/J-014/instances/${path.split('/')[2]}`, html: await page.text() };
}

async function act(html: string, action: string, values: object, lang: string, etag = ifMatch(html)) {
  const href = actions(html)[action];
  assert.ok(href, `action ${action} is offered`);
  const res = await fetch(`${base}${href}`, {
    method: 'POST',
    headers: { 'HX-Request': 'true', 'Content-Type': 'application/json', 'If-Match': etag, 'Accept-Language': lang },
    body: JSON.stringify(values),
  });
  return { status: res.status, html: await res.text(), headers: res.headers };
}

test('the start page lists the journeys, and serves the assets', async () => {
  const res = await fetch(base, { headers: { 'Accept-Language': 'sv' } });
  const html = await res.text();
  assert.equal(res.status, 200);
  assert.match(html, /<html lang="sv">/);
  assert.ok(html.includes('action="/journeys/J-014/instances"'));
  for (const name of ['tokens.css', 'ds.js', 'atlas-theme.css', 'renderer/htmx.min.js', 'renderer/idiomorph-ext.min.js', 'renderer/journey.js', 'renderer/renderer.css']) {
    const asset = await fetch(`${base}/assets/${name}`);
    assert.equal(asset.status, 200, name);
    assert.match(asset.headers.get('content-type')!, name.endsWith('.css') ? /text\/css/ : /text\/javascript/);
  }
  assert.equal((await fetch(`${base}/assets/../package.json`)).status, 404);
  assert.equal((await fetch(`${base}/assets/renderer/../../package.json`)).status, 404);
});

test('J-014 from start to sent, in Swedish', async () => {
  const lang = 'sv-SE';
  const { path, self, html: first } = await start(lang);
  assert.match(first, /<!doctype html>/);
  assert.match(first, /<title>[^<]+<\/title>/);
  assert.ok(first.includes('data-state="add-client"'));
  assert.ok(first.includes('<ds-text-field name="client.name"'));
  assert.ok(first.includes('slot="submit" action="save"'));

  const created = await act(first, 'save', { 'client.name': 'Acme AB', 'client.email': 'billing@acme.example' }, lang);
  assert.equal(created.status, 200);
  assert.ok(!created.html.startsWith('<!doctype'), 'htmx gets the section alone');
  // The address follows the instance into its next stage.
  const invoice = path.replace(/\/set-up$/, '/invoice');
  assert.ok(created.html.includes(`data-address="${invoice}"`));
  for (const old of [path, self, path.replace(/\/set-up$/, '')]) {
    const moved = await fetch(`${base}${old}`, { redirect: 'manual' });
    assert.equal(moved.status, 302, old);
    assert.equal(moved.headers.get('location'), invoice, old);
  }
  assert.ok(created.html.includes('data-state="create-invoice"'));
  assert.ok(created.html.includes('add-label="Lägg till rad"'));

  const lines = [{ description: 'Design, november', amount: 12500 }];
  const confirm = await act(created.html, 'next', { 'invoice.lines': lines, 'invoice.amount': 12500, 'invoice.dueDate': '2026-12-31' }, lang);
  assert.ok(confirm.html.includes('data-state="confirm-details"'));
  assert.ok(confirm.html.includes('<ds-summary-item label="Belopp">12 500 kr</ds-summary-item>'));
  assert.ok(confirm.html.includes('<ds-summary-item label="Förfallodag">31 december 2026</ds-summary-item>'));

  // Change client leads back to the first step, with the client as entered.
  assert.ok(confirm.html.includes('<ds-summary-item label="Kund">Acme AB<ds-button slot="action" action="edit-client" data-action="edit-client">Ändra kund</ds-button></ds-summary-item>'));
  const client = await act(confirm.html, 'edit-client', {}, lang);
  assert.ok(client.html.includes('data-state="add-client"'));
  assert.ok(client.html.includes('value="billing@acme.example"'));
  const changed = await act(client.html, 'save', { 'client.name': 'Acme AB', 'client.email': 'invoices@acme.example' }, lang);
  assert.ok(changed.html.includes('data-state="create-invoice"'));
  assert.ok(changed.html.includes('value="12500"'), 'the invoice is kept');
  const back = await act(changed.html, 'next', {}, lang);
  assert.ok(back.html.includes('data-state="confirm-details"'));

  // Going back to edit shows the values entered before.
  const edit = await act(back.html, 'edit', {}, lang);
  assert.ok(edit.html.includes('value="12500"'));
  assert.ok(edit.html.includes('value="2026-12-31"'));
  const again = await act(edit.html, 'next', {}, lang);

  const sent = await act(again.html, 'send', {}, lang);
  assert.ok(sent.html.includes('data-outcome'));
  assert.ok(sent.html.includes('<ds-confirmation data-step>'));
  assert.equal(Object.keys(actions(sent.html)).length, 0);

  // A full page load of the finished instance still works.
  const reload = await fetch(`${base}${path}`);
  assert.ok((await reload.text()).includes('<ds-confirmation data-step>'));
});

test('invalid input shows the step again with field errors and the values entered', async () => {
  const { html } = await start('en');
  const res = await act(html, 'save', { 'client.name': '', 'client.email': 'not-an-email' }, 'en');
  assert.equal(res.status, 200);
  assert.ok(res.html.includes('data-state="add-client"'));
  assert.ok(res.html.includes('<ds-notice data-renderer-notice tone="critical">Check the highlighted fields.</ds-notice>'));
  assert.match(res.html, /<ds-text-field name="client\.name"[^>]* error="Fill in this field\."/);
  assert.ok(res.html.includes('value="not-an-email"'));
});

test('a failed guard keeps the values and says why', async () => {
  const { html } = await start('en');
  const res = await act(html, 'save', { 'client.name': 'Acme AB', 'client.email': 'not-an-email' }, 'en');
  assert.ok(res.html.includes('data-renderer-notice tone="critical">Some details are missing or not valid.'));
  assert.ok(res.html.includes('value="Acme AB"'));
});

test('a stale ETag shows the current step with a conflict notice', async () => {
  const { html } = await start('en');
  const moved = await act(html, 'save', { 'client.name': 'Acme AB', 'client.email': 'a@b.example' }, 'en');
  assert.ok(moved.html.includes('data-state="create-invoice"'));
  // The first tab still shows add-client and posts with its old ETag.
  const stale = await act(html, 'save', { 'client.name': 'Other', 'client.email': 'o@b.example' }, 'en');
  assert.equal(stale.status, 200);
  assert.ok(stale.html.includes('data-state="create-invoice"'));
  assert.ok(stale.html.includes('changed in another window or tab'));
  assert.notEqual(ifMatch(stale.html), ifMatch(html));
});

test('a failed send leads to the retry step', async () => {
  let { html } = await start('en');
  html = (await act(html, 'save', { 'client.name': 'Acme AB', 'client.email': 'x@fail.example' }, 'en')).html;
  html = (await act(html, 'next', { 'invoice.lines': [{ description: 'Work', amount: 10 }], 'invoice.amount': 10, 'invoice.dueDate': '2026-12-31' }, 'en')).html;
  html = (await act(html, 'send', {}, 'en')).html;
  assert.ok(html.includes('data-state="send-failed"'));
  assert.ok(html.includes('<ds-notice data-step tone="critical">'));
  assert.ok(html.includes('slot="action" action="retry"'));
});

test('J-015: BankID on another device, polled until identified, in Swedish', async () => {
  const lang = 'sv';
  const res = await fetch(`${base}/journeys/J-015/instances`, { method: 'POST', redirect: 'manual', headers: { 'Accept-Language': lang } });
  const path = res.headers.get('location')!;
  const first = await (await fetch(`${base}${path}`, { headers: { 'Accept-Language': lang } })).text();
  assert.ok(first.includes('data-state="choose-device"'));
  assert.ok(first.includes('slot="secondary-action" action="this-device" data-action="this-device">BankID på den här enheten</ds-button>'));

  const waiting = await act(first, 'other-device', {}, lang);
  assert.ok(waiting.html.includes('data-state="waiting-qr"'));
  assert.match(waiting.html, /<ds-waiting data-step heading="Identifiera dig med BankID" message="Starta BankID-appen i din mobil[^"]*" action="collect" interval="2">/);
  const qr = (html: string) => html.match(/<ds-qr-code value="(bankid\.[^"]+)"/)![1]!;
  assert.match(qr(waiting.html), /^bankid\.[0-9a-f-]{36}\.0\.[0-9a-f]{64}$/);
  assert.ok(waiting.html.includes('slot="cancel" action="cancel" data-action="cancel">Avbryt</ds-button>'));

  const poll1 = await act(waiting.html, 'collect', {}, lang);
  assert.ok(poll1.html.includes('data-state="waiting-qr"'));
  assert.notEqual(qr(poll1.html), qr(waiting.html));
  const poll2 = await act(poll1.html, 'collect', {}, lang);
  assert.ok(poll2.html.includes('message="Skriv in din säkerhetskod i BankID-appen och välj Identifiera eller Skriv under."'));
  // Identified, J-015 goes on to the mailbox, J-018, and the browser follows.
  const done = await act(poll2.html, 'collect', {}, lang);
  const mailbox = done.headers.get('hx-redirect')!;
  assert.match(mailbox, /^\/mail\/[0-9a-f]+\/inbox$/);
  const identified = await fetch(`${base}${path}`, { redirect: 'manual' });
  assert.equal(identified.status, 303);
  assert.equal(identified.headers.get('location'), mailbox);
  const mail = await (await fetch(`${base}${mailbox}`, { headers: { 'Accept-Language': lang } })).text();
  assert.ok(mail.includes('data-state="inbox"'));
  assert.ok(mail.includes('<ds-split-view data-step data-layout="wide" heading="E-post för Test Testsson"'));
});

test('J-018: Compose leads to J-019 and back, and so do Cancel and the browser\'s back button', async () => {
  const lang = 'en';
  const get = (path: string) => fetch(`${base}${path}`, { redirect: 'manual', headers: { 'Accept-Language': lang } });
  const started = await fetch(`${base}/journeys/J-018/instances`, { method: 'POST', redirect: 'manual' });
  const inbox = started.headers.get('location')!;
  const mail = inbox.replace(/\/inbox$/, '');
  const compose = async (from: string) => {
    const to = (await act(await (await get(from)).text(), 'compose', {}, lang)).headers.get('hx-redirect')!;
    assert.match(to, /^\/compose\/[0-9a-f]+\/write$/);
    return { to, html: await (await get(to)).text() };
  };

  const first = await compose(inbox);
  assert.ok(first.html.includes('data-state="writing"'));
  // Another window on the mailbox, or its address, leads to the message being written.
  assert.equal((await get(`${mail}/write`)).headers.get('location'), first.to);
  const cancelled = await act(first.html, 'cancel', {}, lang);
  assert.equal(cancelled.headers.get('hx-redirect'), inbox);

  // Back in the browser asks for the mailbox's old address, which leaves the message.
  const second = await compose(inbox);
  const back = await get(inbox);
  assert.equal(back.status, 200);
  assert.ok((await back.text()).includes('data-state="inbox"'));
  assert.equal((await get(second.to)).headers.get('location'), inbox);

  // The mailbox's address for writing starts a message too.
  const third = await get(`${mail}/write`);
  assert.equal(third.status, 303);
  const writing = await (await get(third.headers.get('location')!)).text();
  const sent = await act(writing, 'send', { 'mail.draft.to': 'ada.lind@example.com', 'mail.draft.subject': 'Hi' }, lang);
  assert.equal(sent.headers.get('hx-redirect'), `${mail}/sent`);
  assert.ok((await (await get(`${mail}/sent`)).text()).includes('ada.lind@example.com'));
});

test('J-015: cancelling goes back to the device choice', async () => {
  const res = await fetch(`${base}/journeys/J-015/instances`, { method: 'POST', redirect: 'manual' });
  const first = await (await fetch(`${base}${res.headers.get('location')}`)).text();
  const waiting = await act(first, 'this-device', {}, 'en');
  assert.ok(waiting.html.includes('message="Start your BankID app."'));
  assert.ok(!waiting.html.includes('<ds-qr-code'));
  const back = await act(waiting.html, 'cancel', {}, 'en');
  assert.ok(back.html.includes('data-state="choose-device"'));
});

test('the change stream passes the engine versions on to the browser', async () => {
  const { self, html } = await start('en');
  const controller = new AbortController();
  const res = await fetch(`${base}${self}/changes`, { signal: controller.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type')!, /^text\/event-stream/);
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  const until = async (etag: string) => {
    while (!text.includes(JSON.stringify({ etag }))) {
      const chunk = await reader.read();
      assert.ok(!chunk.done, `the stream ended before ${etag}`);
      text += chunk.value;
    }
  };
  try {
    await until('"v1"');
    // Another browser, through another renderer: an event straight to the engine.
    const engineRes = await fetch(`http://localhost:${ENGINE_PORT}${actions(html).save}`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'If-Match': ifMatch(html), 'Journey-Channel': 'web' },
      body: JSON.stringify({ 'client.name': 'Acme AB', 'client.email': 'billing@acme.example' }),
    });
    assert.equal(engineRes.status, 200);
    await until('"v2"');
    assert.match(text, /event: ?change/);
  } finally {
    controller.abort();
  }
  const missing = await fetch(`${base}/journeys/J-014/instances/nope/changes`);
  assert.equal(missing.status, 404);
});

test('unknown pages and instances get a not-found page', async () => {
  const res = await fetch(`${base}/journeys/J-014/instances/nope`, { headers: { 'Accept-Language': 'sv' } });
  assert.equal(res.status, 404);
  assert.ok((await res.text()).includes('Vi hittade inte sidan.'));
  assert.equal((await fetch(`${base}/nothing-here`)).status, 404);
  const htmx = await fetch(`${base}/journeys/J-014/instances/nope`, { headers: { 'HX-Request': 'true' } });
  assert.equal(htmx.status, 200);
  assert.equal(htmx.headers.get('hx-retarget'), '#journey');
});

test('the renderer is recorded as the web channel', async () => {
  // The engine writes analytics as it goes; give the last transitions a moment.
  await new Promise((r) => setTimeout(r, 50));
  const lines = readFileSync(join(work, 'analytics.ndjson'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { channel: string });
  assert.ok(lines.length > 10);
  assert.deepEqual([...new Set(lines.map((l) => l.channel))], ['web']);
});

test('the inspector shows every state of J-014 to J-019 with the design system, without starting an instance', async () => {
  const analytics = join(work, 'analytics.ndjson');
  const before = existsSync(analytics) ? readFileSync(analytics, 'utf8') : '';
  const get = async (path: string) => {
    const res = await fetch(`${base}${path}`, { headers: { 'Accept-Language': 'en' } });
    assert.equal(res.status, 200, path);
    return res.text();
  };

  const list = await get('/inspector/');
  assert.ok(list.includes('<a href="/inspector/journeys/J-014">First invoice sent</a>'));
  assert.ok(list.includes('<a href="/inspector/journeys/J-015">'));

  for (const id of ['J-014', 'J-015', 'J-016', 'J-017', 'J-018', 'J-019']) {
    const journey = await get(`/inspector/journeys/${id}`);
    assert.ok(journey.includes('<svg class="flow-chart"'), id);
    const states = [...journey.matchAll(/<tr><th scope="row"><a href="([^"]*)">/g)].map((m) => decode(m[1]!));
    assert.ok(states.length >= 5, `${id} lists its states`);
    for (const state of states) {
      for (const locale of ['en', 'sv']) {
        const page = await get(`${state}?locale=${locale}`);
        const frame = /<iframe class="inspector-frame"[^>]* src="([^"]*)"/.exec(page);
        // Every state with a view is drawn by the design system in its frame.
        if (frame) assert.match(await get(decode(frame[1]!)), /<ds-[a-z-]+ data-step|data-step/, state);
      }
    }
  }

  const confirm = await get('/inspector/journeys/J-014/states/confirm-details/frame?locale=sv&example=filled-in');
  assert.ok(confirm.includes('heading="Kontrollera din faktura"'));
  assert.ok(confirm.includes('12'), 'the example amount is shown');
  // J-018's inbox: the example's messages reach the list, and the opened one the article.
  const inbox = await get('/inspector/journeys/J-018/states/inbox/frame?locale=sv&example=inbox');
  assert.match(inbox, /<ds-split-view data-step data-layout="wide" heading="E-post">/);
  assert.match(inbox, /<ds-nav-item value="inbox" count="2">Inkorg<\/ds-nav-item>/);
  assert.match(inbox, /<ds-item-list items="\[\{&quot;id&quot;:&quot;m-1&quot;/);
  const reading = await get('/inspector/journeys/J-018/states/reading/frame?locale=en&example=reading');
  assert.match(reading, /<ds-article heading="Lunch on Friday\?" byline="Ada Lind" date="2026-12-14" body="Hi Kim,/);
  assert.match(reading, /<ds-button action="archive" data-action="archive">Archive<\/ds-button>/);
  assert.match(inbox, /<ds-button slot="sidebar-footer" action="sign-out" data-action="sign-out">Logga ut<\/ds-button>/);
  assert.match(inbox, /<ds-button slot="sidebar-action" action="compose" variant="primary" data-action="compose">Skriv nytt<\/ds-button>/);
  const writing = await get('/inspector/journeys/J-019/states/writing/frame?locale=en&example=reply');
  assert.match(writing, /<ds-form data-step heading="New message">/);
  assert.match(writing, /<ds-text-field name="mail.draft.body" label="Message" multiline value="Hi Ada,/);
  const composing = await get('/inspector/journeys/J-018/states/composing?locale=en');
  assert.ok(composing.includes('<a href="/inspector/journeys/J-019">J-019</a>'));
  const decision = await get('/inspector/journeys/J-015/states/check-qr?example=identified');
  assert.ok(decision.includes('an instance moves on to <a href="/inspector/journeys/J-015/states/identified?locale=en&amp;example=identified">identified</a>'));

  // Nothing the inspector does reaches an instance: no transition is recorded.
  assert.equal(existsSync(analytics) ? readFileSync(analytics, 'utf8') : '', before);
});

test('the editor: J-014 with a changed title validates, previews with the new text, and downloads as that change', async () => {
  const edit = async (body: unknown) => {
    const res = await fetch(`${base}/inspector/journeys/J-014/edit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept-Language': 'en' },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 200);
    return (await res.json()) as { html: string; draft: unknown; select: string };
  };
  const page = await (await fetch(`${base}/inspector/journeys/J-014/edit`)).text();
  assert.ok(page.includes('id="atlas-draft"'));

  const start = await edit({ select: 'state=add-client' });
  const changed = await edit({
    draft: start.draft,
    select: 'state=add-client',
    op: { op: 'view.text', state: 'add-client', path: '', prop: 'title', key: 'j014.add-client.title', file: 'copy/catalog.json', 'text.en': 'Who are you sending it to?', 'text.sv': 'Vem är fakturan till?' },
  });
  assert.match(changed.html, /Problems \(0\)/);
  // The preview is drawn by the engine from the draft, with the new text.
  assert.ok(decode(changed.html).includes('Who are you sending it to?'), 'the preview shows the new title');

  const asked = await edit({ draft: changed.draft, op: { op: 'download', author: 'designer-invoicing', reason: 'A friendlier title' } });
  const lines = [...decode(asked.html).matchAll(/data-diff="(?:add|remove)">([^<]*)/g)].map((m) => m[1]!.replace(/^([-+])\s+/, '$1 '));
  // The journey file: the version and a history entry, and nothing else. The catalog: the one title.
  assert.deepEqual(lines, [
    '- "version": 11,',
    '+ "version": 12,',
    '+ {',
    '+ "version": 12,',
    `+ "date": "${new Date().toISOString().slice(0, 10)}",`,
    '+ "author": "designer-invoicing",',
    '+ "reason": "A friendlier title"',
    '+ },',
    '- "j014.add-client.title": { "en": "Who is the invoice for?", "sv": "Vem är fakturan till?" },',
    '+ "j014.add-client.title": { "en": "Who are you sending it to?", "sv": "Vem är fakturan till?" },',
  ]);
});

/** A browser: it keeps cookies, and follows no redirect on its own. */
function browser() {
  const jar = new Map<string, string>();
  const go = async (path: string, init: RequestInit = {}) => {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(guardedBase + path, { redirect: 'manual', ...init, headers: { 'Accept-Language': 'en', ...(cookie ? { Cookie: cookie } : {}), ...init.headers } });
    for (const set of res.headers.getSetCookie()) {
      assert.match(set, /^__Host-journey-(session|return)=[^;]*; Path=\/; Max-Age=\d+; HttpOnly; SameSite=Lax; Secure$/);
      const [, name, value, age] = /^([^=]+)=([^;]*);.*Max-Age=(\d+)/.exec(set)!;
      if (age === '0') jar.delete(name!);
      else jar.set(name!, value!);
    }
    return { status: res.status, headers: res.headers, html: await res.text(), to: res.headers.get('location') ?? res.headers.get('hx-redirect') };
  };
  const post = (path: string, form: Record<string, string> = {}) => go(path, { method: 'POST', body: new URLSearchParams(form) });
  const fire = (html: string, action: string) =>
    go(actions(html)[action]!, { method: 'POST', body: '{}', headers: { 'HX-Request': 'true', 'Content-Type': 'application/json', 'If-Match': ifMatch(html) } });
  /** Identifies with BankID from J-015's first step: where the last check leads. */
  const identify = async (address: string) => {
    let at = await fire((await go(address)).html, 'other-device');
    for (let i = 0; i < 2; i++) at = await fire(at.html, 'collect');
    return (await fire(at.html, 'collect')).to!;
  };
  return { jar, go, post, fire, identify, token: () => jar.get('__Host-journey-session') };
}

test('with sessions, a journey is its starter\'s, and anyone else is asked to sign in', async () => {
  const me = browser();
  const { status, to: address } = await me.post('/journeys/J-014/instances');
  assert.equal(status, 303);
  assert.match(me.token()!, /^0\.[\w-]{43}$/);
  const mine = await me.go(address!);
  assert.equal(mine.status, 200);
  assert.ok(!mine.html.includes(me.token()!.slice(2)), 'no script can read the token');
  assert.ok(!(await me.go('/')).html.includes('Sign out'));

  const self = `/journeys/J-014/instances/${address!.split('/')[2]}`;
  const stranger = browser();
  for (const path of [address!, self]) {
    const refused = await stranger.go(path);
    assert.equal(refused.status, 401);
    assert.ok(refused.html.includes('You need to sign in to continue.'));
    assert.ok(refused.html.includes(`name="return" value="${path}"`));
    assert.ok(!refused.html.includes('data-etag'));
  }
  assert.equal((await stranger.go(`${self}/changes`)).status, 401);
  assert.equal(stranger.jar.size, 0, 'looking starts no session');

  // Someone with a session of their own gets the page for one that does not exist, and may sign in.
  await stranger.post('/journeys/J-014/instances');
  const [other, missing] = [await stranger.go(address!), await stranger.go('/send-first-invoice/nope/set-up')];
  for (const page of [other, missing]) {
    assert.equal(page.status, 404);
    assert.ok(page.html.includes('If it is yours, sign in to see it.'));
  }
  assert.equal(other.html.replaceAll(address!, ''), missing.html.replaceAll('/send-first-invoice/nope/set-up', ''));
  // A page that belongs to no journey is just not found.
  assert.ok(!(await stranger.go('/no-such-journey/1')).html.includes('sign in'));
});

test('signing in brings a person back to where they were, and out ends the session', async () => {
  const laptop = browser();
  const { to: address } = await laptop.post('/journeys/J-014/instances');
  const before = laptop.token();
  const { to: identifying } = await laptop.post('/journeys/J-015/instances');
  // Not asked to sign in to see a page, so it goes on to the mailbox as the journey says.
  assert.match(await laptop.identify(identifying!), /^\/mail\/|^\/[\w-]+\/[0-9a-f]+/);
  assert.match(laptop.token()!, /^1\./);
  assert.notEqual(laptop.token()!.slice(2), before!.slice(2));
  assert.equal((await laptop.go(address!)).status, 200);

  const phone = browser();
  const refused = await phone.go(address!);
  const { status, to } = await phone.post('/sign-in', { return: /name="return" value="([^"]*)"/.exec(refused.html)![1]! });
  assert.equal(status, 303);
  assert.equal(await phone.identify(to!), address);
  assert.equal((await phone.go(address!)).status, 200);
  assert.equal(phone.jar.size, 1, 'where to go back to is forgotten');

  const page = await phone.go('/');
  assert.ok(page.html.includes('action="/sign-out"'));
  const token = phone.token()!;
  assert.deepEqual(await phone.post('/sign-out').then((r) => [r.status, r.to]), [303, '/']);
  assert.equal(phone.jar.size, 0);
  phone.jar.set('__Host-journey-session', token);
  assert.equal((await phone.go(address!)).status, 401, 'the token is worth nothing after');
  assert.equal((await laptop.go(address!)).status, 200);
  // With a session that has ended, starting a journey starts another.
  assert.equal((await phone.post('/journeys/J-014/instances')).status, 303);
  assert.notEqual(phone.token(), token);
});

test('an event whose session has ended shows the way to sign in in the step\'s place', async () => {
  const me = browser();
  const page = (await me.go((await me.post('/journeys/J-014/instances')).to!)).html;
  const token = me.token()!;
  await me.post('/sign-out');
  me.jar.set('__Host-journey-session', token);
  const refused = await me.fire(page, 'save');
  assert.equal(refused.status, 200);
  assert.equal(refused.headers.get('hx-retarget'), '#journey');
  assert.ok(refused.html.startsWith('<section id="journey"') && refused.html.includes('action="/sign-in"'));
});

test('no rendering warnings for any journey', () => {
  assert.deepEqual(logs.filter((l) => l.startsWith('warning')), []);
});
