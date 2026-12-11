import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile } from '@journey-atlas/engine';
import { loadConfig } from '../src/config.ts';
import { definitions } from '../src/main.ts';

test('the repository journeys compile', () => {
  const config = loadConfig({});
  const { journeys, errors } = compile(definitions(config), config);
  assert.deepEqual(errors, []);
  const j = journeys.get('J-014')!;
  assert.equal(j.initial, 'add-client');
  assert.deepEqual(j.timers, [{ event: 'timeout', after: 30 * 86400000, target: 'abandoned' }]);
  assert.deepEqual(j.states['add-client']!.inputs.map((i) => i.bind), ['client.name', 'client.email']);
});
