import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatMessage, parseMessage } from '../src/icu.ts';
import { negotiateLocale } from '../src/copy.ts';
import { parseDuration } from '../src/util.ts';
import { loadConfig } from '../src/config.ts';
import { loadJourneys } from '../src/main.ts';

test('ICU subset', () => {
  const msg = parseMessage('{n, plural, =0 {none} one {# file} other {# files}} for {who}');
  assert.equal(formatMessage(msg, { n: 0, who: 'Kim' }), 'none for Kim');
  assert.equal(formatMessage(msg, { n: 1, who: 'Kim' }), '1 file for Kim');
  assert.equal(formatMessage(msg, { n: 2.5 }), '2.5 files for {who}');
  assert.equal(formatMessage(parseMessage("It's {x, select, a {A} other {B}}"), { x: 'a' }), "It's A");
  assert.throws(() => parseMessage('{n, plural, one {x}}'), /needs an "other" case/);
  assert.throws(() => parseMessage('{n, number}'), /unsupported argument type/);
  assert.throws(() => parseMessage('{n'), /expected/);
});

test('locale negotiation', () => {
  assert.equal(negotiateLocale('sv-SE, sv;q=0.9, en;q=0.5', ['en', 'sv'], 'en'), 'sv');
  assert.equal(negotiateLocale('fi, *;q=0.1', ['en', 'sv'], 'en'), 'en');
  assert.equal(negotiateLocale(undefined, ['sv'], 'en'), 'sv');
  assert.equal(negotiateLocale('en;q=0, sv', ['en', 'sv'], 'en'), 'sv');
});

test('durations', () => {
  assert.equal(parseDuration('P30D'), 30 * 86400000);
  assert.equal(parseDuration('PT1.5S'), 1500);
  assert.equal(parseDuration('P1WT2H'), 7 * 86400000 + 7200000);
  for (const bad of ['P1M', 'P1Y', 'P', 'PT', '30D', 7]) assert.equal(parseDuration(bad), null, String(bad));
});

test('the repository journeys compile', () => {
  const { journeys, errors } = loadJourneys(loadConfig({}));
  assert.deepEqual(errors, []);
  const j = journeys.get('J-014')!;
  assert.equal(j.initial, 'add-client');
  assert.deepEqual(j.timers, [{ event: 'timeout', after: 30 * 86400000, target: 'abandoned' }]);
  assert.deepEqual(j.states['add-client']!.inputs.map((i) => i.bind), ['client.name', 'client.email']);
});
