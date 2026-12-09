import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AnalyticsEvent } from '../src/analytics.ts';
import { readEvents } from '../src/analytics.ts';
import { edgeKey, transitions } from '../src/journeys.ts';
import type { JourneyFile } from '../src/journeys.ts';
import { checkHealth, rate, METRICS } from '../src/metrics.ts';
import { journeyHealth } from '../src/report.ts';
import { main } from '../src/main.ts';

const HEALTH = {
  effectiveness: { metric: 'success_rate', green: 0.8, amber: 0.5 },
  efficiency: { metric: 'median_minutes_to_final', green: 5, amber: 10 },
  satisfaction: { metric: 'task_csat', green: 4.2, amber: 3.8 },
  coverage: { metric: 'transitions_tested', green: 1, amber: 0.8 },
  inclusion: { metric: 'max_completion_gap_between_groups', green: 0.05, amber: 0.1 },
};

// ask → (check: done | ask), with a timeout to gone.
const raw = {
  id: 'X-1',
  name: 'Example',
  version: 2,
  tier: 'core',
  health: HEALTH,
  machine: {
    initial: 'ask',
    anyState: { timeout: { after: 'PT10M', target: 'gone' } },
    states: {
      ask: { on: { answer: { target: 'check', invoke: 'x', onError: 'ask' } } },
      check: { always: [{ target: 'done', guard: 'ok' }, { target: 'ask' }] },
      done: { type: 'final', outcome: 'success' },
      gone: { type: 'final', outcome: 'abandoned' },
    },
  },
};
const journey: JourneyFile = { id: 'X-1', name: 'Example', version: 2, tier: 'core', health: HEALTH, raw };

const T0 = Date.parse('2026-12-01T10:00:00Z');
let seq = 0;
function run(outcome: 'success' | 'abandoned' | null, minutes: number, channel = 'web', startAt = T0): AnalyticsEvent[] {
  const instance = `i${++seq}`;
  const base = { journey: 'X-1', journeyVersion: 2, instance, channel, outcome: null };
  const events: AnalyticsEvent[] = [{ ...base, event: 'start', from: null, to: 'ask', at: new Date(startAt).toISOString() }];
  if (outcome) {
    events.push({
      ...base,
      event: outcome === 'success' ? 'answer' : 'timeout',
      from: 'ask',
      to: outcome === 'success' ? 'done' : 'gone',
      outcome,
      at: new Date(startAt + minutes * 60_000).toISOString(),
    });
  }
  return events;
}
const opts = { since: T0 - 86_400_000, until: T0 + 86_400_000, minSample: 1 };

test('transitions follow decision states to where they rest, and include timers and errors', () => {
  const keys = transitions(journey).map(edgeKey).sort();
  assert.deepEqual(keys, ['ask|answer|ask', 'ask|answer|done', 'ask|timeout|gone', '|start|ask']);
});

test('the metric catalogue knows which way is better', () => {
  assert.equal(rate(0.9, METRICS.success_rate!, 0.8, 0.5), 'green');
  assert.equal(rate(0.6, METRICS.success_rate!, 0.8, 0.5), 'amber');
  assert.equal(rate(0.4, METRICS.success_rate!, 0.8, 0.5), 'red');
  assert.equal(rate(4, METRICS.median_minutes_to_final!, 5, 10), 'green');
  assert.equal(rate(11, METRICS.median_minutes_to_final!, 5, 10), 'red');
});

test('health blocks are checked against the catalogue', () => {
  const { errors } = checkHealth(
    {
      effectiveness: { metric: 'success_rate', green: 0.5, amber: 0.8 },
      efficiency: { metric: 'task_csat', green: 1, amber: 2 },
      coverage: { metric: 'lines_covered', green: 1, amber: 0.8 },
      speed: { metric: 'success_rate', green: 1, amber: 0 },
    },
    'X.health',
  );
  assert.deepEqual(errors, [
    'X.health.effectiveness: higher is better for success_rate, so green must be at least amber',
    'X.health.efficiency.metric: task_csat measures satisfaction, not efficiency',
    'X.health.coverage.metric: "lines_covered" is not in the metric catalogue',
    'X.health.speed: not a health dimension; use effectiveness, efficiency, satisfaction, coverage, inclusion',
    'X.health: no threshold for satisfaction',
    'X.health: no threshold for inclusion',
  ]);
});

test('effectiveness and efficiency come from finished instances started in the period', () => {
  const usage = [
    ...run('success', 2),
    ...run('success', 4, 'ios'),
    ...run('success', 30),
    ...run('abandoned', 10),
    ...run(null, 0),
    ...run('success', 1, 'web', T0 - 5 * 86_400_000), // started before the period
    { journey: 'X-9', journeyVersion: 1, instance: 'other', event: 'start', from: null, to: 'a', outcome: null, channel: 'web', at: new Date(T0).toISOString() },
  ];
  const h = journeyHealth(journey, usage, null, opts);
  const [effectiveness, efficiency, satisfaction, coverage, inclusion] = h.dimensions;
  assert.equal(effectiveness!.value, 0.75);
  assert.equal(effectiveness!.status, 'amber');
  assert.equal(effectiveness!.basis, '3 of 4 finished instances succeeded; 1 still in progress');
  assert.equal(efficiency!.value, 4, 'the median of 2, 4 and 30 minutes; the abandoned one is left out');
  assert.equal(efficiency!.status, 'green');
  assert.equal(satisfaction!.status, 'no data');
  assert.equal(satisfaction!.basis, 'nothing collects task_csat yet');
  assert.equal(coverage!.status, 'no data');
  assert.equal(inclusion!.status, 'no data');
  assert.equal(h.overall, 'amber', 'the worst of the rated dimensions');
  assert.equal(h.rated, 2);
  assert.deepEqual(h.channels, [
    { channel: 'web', started: 4, finished: 3, succeeded: 2 },
    { channel: 'ios', started: 1, finished: 1, succeeded: 1 },
  ]);
  assert.deepEqual(h.errors, []);
});

test('too few finished instances are not rated', () => {
  const h = journeyHealth(journey, [...run('abandoned', 1)], null, { ...opts, minSample: 20 });
  assert.equal(h.dimensions[0]!.value, 0);
  assert.equal(h.dimensions[0]!.status, 'too few');
  assert.equal(h.overall, 'no data');
});

test('coverage counts the transitions the test runs made, on the current version only', () => {
  const ev = (from: string | null, event: string, to: string, journeyVersion = 2): AnalyticsEvent => ({
    journey: 'X-1', journeyVersion, instance: 't', event, from, to, outcome: null, channel: 'unknown', at: new Date(T0).toISOString(),
  });
  const tests = [ev(null, 'start', 'ask'), ev('ask', 'answer', 'ask'), ev('ask', 'answer', 'done'), ev('ask', 'timeout', 'gone', 1)];
  const coverage = journeyHealth(journey, [], tests, opts).dimensions[3]!;
  assert.equal(coverage.value, 0.75);
  assert.equal(coverage.status, 'red');
  assert.equal(coverage.basis, '3 of 4 transitions tested');
  assert.deepEqual(coverage.untested, [{ from: 'ask', event: 'timeout', to: 'gone' }]);
});

test('the command reads files, skips bad lines, and exits by its flags', () => {
  const dir = mkdtempSync(join(tmpdir(), 'health-'));
  try {
    mkdirSync(join(dir, 'journeys'));
    writeFileSync(join(dir, 'journeys', 'X-1.json'), JSON.stringify(raw));
    const usage = [...run('abandoned', 1), ...run('abandoned', 2)];
    writeFileSync(join(dir, 'usage.ndjson'), `${usage.map((e) => JSON.stringify(e)).join('\n')}\nnot json\n`);
    assert.equal(readEvents([join(dir, 'usage.ndjson')]).skipped, 1);

    const args = ['--journeys', join(dir, 'journeys'), '--analytics', join(dir, 'usage.ndjson'), '--now', '2026-12-02T00:00:00Z', '--min-sample', '1'];
    const log = console.log;
    let printed = '';
    console.log = (s: string) => (printed += s);
    try {
      assert.equal(main([...args, '--json']), 0);
      const report = JSON.parse(printed) as { journeys: { overall: string }[] };
      assert.equal(report.journeys[0]!.overall, 'red');
      assert.equal(main([...args, '--fail-on-red']), 1);
    } finally {
      console.log = log;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
