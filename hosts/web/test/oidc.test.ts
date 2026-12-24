// Signing in with OpenID Connect, end to end: a browser, this web front end, the test provider in
// dev/provider.ts, and the Node engine trusting the front end's signed header.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createProvider } from '../dev/provider.ts';
import { renderer } from '../src/main.ts';
import { createLogin } from '../src/oidc.ts';
import { createDatabase, dropDatabase, startEngine } from './support.ts';

const ENGINE_PORT = 4197;
const ENGINE = `http://localhost:${ENGINE_PORT}`;
const database = `atlas_oidc_e2e_${process.pid}`;
const client = { clientId: 'web', clientSecret: 'client-secret', sessionSecret: 'shared-with-the-engine' };
const servers: Server[] = [];
const logs: string[] = [];
let engine: ChildProcess;
let web: string;
let provider: string;

/** Listens on a free port first, so the two servers can be told each other's URL. */
async function listen(): Promise<{ server: Server; url: string }> {
  const server = createServer();
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, r));
  return { server, url: `http://localhost:${(server.address() as AddressInfo).port}` };
}

async function front(issuer: string, extra: { clientSecret?: string } = {}): Promise<{ server: Server; url: string }> {
  const { server, url } = await listen();
  const login = createLogin({ ...client, ...extra, issuer, publicUrl: url, log: (l) => logs.push(l) });
  server.on('request', renderer(ENGINE, () => {}, { login }));
  return { server, url };
}

before(async () => {
  createDatabase(database);
  engine = await startEngine(database, ENGINE_PORT, { SESSIONS: 'gateway', SESSION_SECRET: client.sessionSecret, ANALYTICS_LOG: '-' });
  const idp = await listen();
  provider = idp.url;
  web = (await front(provider)).url;
  idp.server.on('request', (await createProvider({ ...client, issuer: provider, publicUrl: web })).listeners('request')[0] as () => void);
});

after(() => {
  for (const s of servers) {
    s.close();
    s.closeAllConnections();
  }
  engine?.kill();
  dropDatabase(database);
});

/** A browser: it keeps the web front end's cookies, and follows no redirect on its own. */
function browser(site = web) {
  const jar = new Map<string, string>();
  const go = async (path: string, init: RequestInit = {}) => {
    const url = new URL(path, site);
    const cookie = url.origin === site ? [...jar].map(([k, v]) => `${k}=${v}`).join('; ') : '';
    const res = await fetch(url, { redirect: 'manual', ...init, headers: { 'Accept-Language': 'en', ...(cookie ? { Cookie: cookie } : {}), ...init.headers } });
    for (const set of res.headers.getSetCookie()) {
      assert.match(set, /^__Host-web-(session|login)=[\w-]*; Path=\/; Max-Age=\d+; HttpOnly; SameSite=Lax; Secure$/);
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(set)!;
      if (set.includes('Max-Age=0;')) jar.delete(name!);
      else jar.set(name!, value!);
    }
    return { status: res.status, html: await res.text(), to: res.headers.get('location') ?? '' };
  };
  const post = (path: string, form: Record<string, string> = {}, headers: Record<string, string> = {}) => go(path, { method: 'POST', body: new URLSearchParams(form), headers });
  /** Goes to the provider and picks someone there: the address it sends the browser back to. */
  const choose = async (as: string, back = '/') => (await go(`${(await post('/sign-in', { return: back })).to}&as=${as}`)).to;
  const signIn = async (as: string, back = '/') => go(await choose(as, back));
  const start = async () => (await post('/journeys/J-014/instances')).to;
  return { jar, go, post, choose, signIn, start };
}

test('someone who is not let in signs in at the provider and comes back to the page', async () => {
  const laptop = browser();
  const address = await laptop.start();
  assert.match(address, /^\/send-first-invoice\//);
  assert.equal((await laptop.go(address)).status, 200, 'an anonymous session has its own journeys');
  await laptop.signIn('kim');
  assert.equal((await laptop.go(address)).status, 200, 'and keeps them after signing in');

  const phone = browser();
  const refused = await phone.go(address);
  assert.equal(refused.status, 401);
  assert.ok(refused.html.includes('You need to sign in to continue.') && refused.html.includes('action="/sign-in"'));
  assert.equal(phone.jar.size, 0, 'looking starts no session');
  const to = new URL((await phone.post('/sign-in', { return: address })).to);
  assert.equal(to.origin, provider);
  assert.equal(to.searchParams.get('code_challenge_method'), 'S256');
  assert.ok((await phone.go(to.href)).html.includes('Kim Berg'));
  assert.equal((await phone.signIn('kim', address)).to, address);
  assert.equal((await phone.go(address)).status, 200);
  assert.ok((await phone.go('/')).html.includes('action="/sign-out"'));

  // History says which session acted, never who or with what secret.
  const other = browser();
  await other.signIn('robin');
  const page = await other.go(address);
  assert.equal(page.status, 404);
  assert.ok(page.html.includes('action="/sign-out"'));
});

test('signing in replaces the cookie, and someone else gets a session of their own', async () => {
  const me = browser();
  const address = await me.start();
  const planted = me.jar.get('__Host-web-session')!;
  await me.signIn('kim');
  const attacker = browser();
  attacker.jar.set('__Host-web-session', planted);
  assert.equal((await attacker.go(address)).status, 401);
  // Robin signs in where Kim still was: none of Kim's journeys are Robin's.
  await me.signIn('robin');
  assert.equal((await me.go(address)).status, 404);
  assert.equal((await me.go(await me.start())).status, 200);
});

test('signing out ends the session here and at the provider', async () => {
  const me = browser();
  await me.signIn('kim');
  const address = await me.start();
  const cookie = me.jar.get('__Host-web-session')!;
  const { status, to } = await me.post('/sign-out');
  assert.equal(status, 303);
  assert.ok(to.startsWith(`${provider}/sign-out?`));
  assert.equal((await me.go(to)).to, `${web}/`);
  assert.equal(me.jar.size, 0);
  me.jar.set('__Host-web-session', cookie);
  assert.equal((await me.go(address)).status, 401);
  assert.equal((await browser().post('/sign-out')).to, '/', 'without a session there is nothing to end');
});

test('an answer the browser did not ask for signs no one in', async () => {
  // Someone else's answer, given to a browser that started no sign-in, and to one that started its own.
  const stolen = await browser().choose('kim');
  const victim = browser();
  assert.equal((await victim.go(stolen)).to, '/');
  assert.equal(victim.jar.size, 0);
  await victim.post('/sign-in');
  assert.equal((await victim.go(stolen)).status, 502);
  assert.equal(victim.jar.size, 0);
  // An answer works once.
  const me = browser();
  const answer = await me.choose('kim');
  const login = me.jar.get('__Host-web-login')!;
  assert.equal((await me.go(answer)).status, 303);
  me.jar.clear();
  me.jar.set('__Host-web-login', login);
  assert.equal((await me.go(answer)).to, '/');
  assert.equal(me.jar.size, 0);
  // A code of someone else's, with this browser's own state: the provider sees another verifier.
  const theirs = new URL(await browser().choose('robin'));
  const mixed = new URL(await me.choose('kim'));
  mixed.searchParams.set('code', theirs.searchParams.get('code')!);
  assert.equal((await me.go(mixed.href)).status, 502);
  assert.equal(me.jar.size, 0);
});

test('someone who cancels comes back as they were, and only to this site', async () => {
  const me = browser();
  const address = await me.start();
  const before = new Map(me.jar);
  assert.equal((await me.signIn('', address)).to, address);
  assert.deepEqual(me.jar, before);
  for (const bad of ['//evil.example', '/\\evil.example', 'https://evil.example', '']) {
    assert.equal((await me.signIn('kim', bad)).to, '/', bad);
  }
  for (const path of ['/sign-in', '/sign-out']) {
    assert.equal((await me.post(path, {}, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  }
  assert.ok((await me.go('/')).html.includes('action="/sign-out"'), 'still signed in');
});

test('when signing in fails, the person is told and the log says why, without secrets', async () => {
  const gone = browser((await front('http://localhost:1')).url);
  const down = await gone.post('/sign-in', { return: '/journeys/J-014/instances/x' });
  assert.equal(down.status, 502);
  assert.ok(down.html.includes("We couldn't sign you in.") && down.html.includes('href="/journeys/J-014/instances/x"'));
  assert.ok((await gone.post('/sign-in', {}, { 'Accept-Language': 'sv-SE' })).html.includes('Vi kunde inte logga in dig.'));
  assert.ok(logs.some((l) => l.startsWith('error: signing in failed')));
  assert.ok(!logs.some((l) => l.includes(client.clientSecret) || l.includes('code=')));
  // Plain HTTP is only for this computer.
  assert.equal((await browser((await front('http://login.example.com')).url).post('/sign-in')).status, 502);
});
