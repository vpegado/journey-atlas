import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile } from '@journey-atlas/engine';
import { loadConfig } from '../src/config.ts';
import { definitions } from '../src/main.ts';
import { readSupported, releaseOrder } from '../src/release-order.ts';

test('the repository journeys compile', () => {
  const config = loadConfig({});
  const { journeys, errors } = compile(definitions(config), config);
  assert.deepEqual(errors, []);
  const j = journeys.get('J-014')!;
  assert.equal(j.initial, 'add-client');
  assert.deepEqual(j.timers, [{ event: 'timeout', after: 30 * 86400000, target: 'abandoned', pausesOnFallback: true }]);
  // J-015's ten minutes follow the BankID order's own expiry, so a fallback step does not pause them.
  assert.equal(journeys.get('J-015')!.timers[0]!.pausesOnFallback, false);
  assert.deepEqual(j.states['add-client']!.inputs.map((i) => i.bind), ['client.name', 'client.email']);
});

test('the oldest supported apps can draw every step, and an older one would hold a journey back', () => {
  const config = loadConfig({});
  const compiled = compile(definitions(config), config);
  const supported = readSupported(config.supportedApps);
  assert.deepEqual(releaseOrder(compiled, supported), []);

  // An app with no Form: every step with a form in a journey for that platform is held back; J-015 is web only.
  const old = { platforms: { ios: { oldest: '0.9.0', components: supported.platforms.ios!.components.filter((c) => !c.startsWith('Form@')) } } };
  const errors = releaseOrder(compiled, old);
  assert.ok(errors.length > 0);
  assert.ok(errors.every((e) => /^J-01[4679] /.test(e) && e.includes(' on ios: the oldest supported app (0.9.0) cannot draw Form@3')), errors.join('\n'));
  assert.ok(errors.some((e) => e.startsWith('J-014 add-client on ios')), errors.join('\n'));
  // Accepting a step's fallback lets it through.
  const accepted = releaseOrder(compiled, { ...old, accepted: { 'J-014.add-client': 'shown on the web until 1.2' } });
  assert.equal(accepted.length, errors.length - 1);
});
