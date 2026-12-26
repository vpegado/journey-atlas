// The files that let the apps open this site's journey addresses, and the settings they come from.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { appLinksFrom } from '../src/app-links.ts';
import { renderer } from '../src/main.ts';

const FINGERPRINT = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0')).join(':');
const SETTINGS = { IOS_APP_IDS: 'ABCDE12345.com.example.app, ABCDE12345.com.example.beta', ANDROID_PACKAGE: 'com.example.app', ANDROID_CERT_FINGERPRINTS: FINGERPRINT };

/** The site with these settings, in front of no engine: neither file needs one. */
async function site(env: Record<string, string>, fn: (get: (path: string, init?: RequestInit) => Promise<Response>) => Promise<void>) {
  const server = createServer(renderer('http://localhost:1', () => {}, { apps: appLinksFrom(env) }));
  await new Promise<void>((r) => server.listen(0, r));
  try {
    await fn((path, init) => fetch(`http://localhost:${(server.address() as AddressInfo).port}${path}`, { redirect: 'manual', ...init }));
  } finally {
    server.close();
  }
}

const APPLE = '/.well-known/apple-app-site-association';
const ANDROID = '/.well-known/assetlinks.json';

/** Whether Apple's components open a path: the first that matches decides. `*` also matches slashes. */
function opens(components: { '/': string; exclude?: boolean }[], path: string): boolean {
  const matches = (pattern: string) =>
    new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('?', '.').replaceAll('*', '.*')}$`).test(path);
  const first = components.find((c) => matches(c['/']));
  return first !== undefined && !first.exclude;
}

test('both files are served as JSON, without a redirect', async () => {
  await site(SETTINGS, async (get) => {
    for (const path of [APPLE, ANDROID]) {
      const res = await get(path);
      assert.equal(res.status, 200, path);
      assert.equal(res.headers.get('content-type'), 'application/json', path);
      const head = await get(path, { method: 'HEAD' });
      assert.equal(head.status, 200, path);
      assert.equal(head.headers.get('content-length'), String((await res.text()).length));
    }
    assert.deepEqual(await (await get(ANDROID)).json(), [{
      relation: ['delegate_permission/common.handle_all_urls'],
      target: { namespace: 'android_app', package_name: 'com.example.app', sha256_cert_fingerprints: [FINGERPRINT.toUpperCase()] },
    }]);
  });
});

test('the iOS apps open journey addresses and nothing else', async () => {
  await site(SETTINGS, async (get) => {
    const { applinks } = (await (await get(APPLE)).json()) as { applinks: { details: { appIDs: string[]; components: { '/': string; exclude?: boolean }[] }[] } };
    assert.equal(applinks.details.length, 1);
    const { appIDs, components } = applinks.details[0]!;
    assert.deepEqual(appIDs, ['ABCDE12345.com.example.app', 'ABCDE12345.com.example.beta']);
    for (const path of ['/send-first-invoice/3f2a90c1d4e5b678/set-up', '/identify-with-bankid/3f2a90c1d4e5b678', '/J-900/3f2a90c1d4e5b678/a']) {
      assert.ok(opens(components, path), path);
    }
    for (const path of ['/', '/healthz', '/sign-in/callback', '/assets/renderer/journey.js', '/inspector/', '/inspector/journeys/J-014/states/confirm-details', '/journeys/J-014/instances/3f2a90c1d4e5b678', '/send-first-invoice']) {
      assert.ok(!opens(components, path), path);
    }
  });
});

test('a file is there only when its app is set', async () => {
  await site({ IOS_APP_IDS: 'ABCDE12345.com.example.app' }, async (get) => {
    assert.equal((await get(APPLE)).status, 200);
    assert.notEqual((await get(ANDROID)).status, 200);
  });
  assert.deepEqual(appLinksFrom({}), { ios: [], android: null });
});

test('a setting in the wrong form is refused', () => {
  for (const [env, message] of [
    [{ IOS_APP_IDS: 'com.example.app' }, /IOS_APP_IDS/],
    [{ ANDROID_PACKAGE: 'com.example.app' }, /go together/],
    [{ ANDROID_CERT_FINGERPRINTS: FINGERPRINT }, /go together/],
    [{ ANDROID_PACKAGE: 'com.example.app', ANDROID_CERT_FINGERPRINTS: 'AA:BB' }, /32 pairs/],
  ] as const) assert.throws(() => appLinksFrom(env), message);
});
