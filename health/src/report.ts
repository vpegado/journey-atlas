// Computes each journey's health: one result per dimension, and the overall rating, which is the
// worst of the dimensions that could be rated. See "Measurement" in docs/design/Operating model.md.
import type { AnalyticsEvent } from './analytics.ts';
import { edgeKey, transitions } from './journeys.ts';
import type { Edge, JourneyFile } from './journeys.ts';
import { checkHealth, DIMENSIONS, METRICS, rate } from './metrics.ts';
import type { Dimension, Rating } from './metrics.ts';

export type Status = Rating | 'no data' | 'too few';

export interface DimensionResult {
  dimension: Dimension;
  metric: string | null;
  better: 'higher' | 'lower' | null;
  green: number | null;
  amber: number | null;
  value: number | null;
  status: Status;
  /** How many instances or transitions the value is based on. */
  basis: string;
  untested?: Edge[];
}

export interface ChannelUsage {
  channel: string;
  started: number;
  finished: number;
  succeeded: number;
}

export interface JourneyHealth {
  id: string;
  name: string;
  version: number;
  tier: string | null;
  overall: Rating | 'no data';
  rated: number;
  dimensions: DimensionResult[];
  channels: ChannelUsage[];
  errors: string[];
}

export interface Options {
  since: number;
  until: number;
  /** Fewer finished instances than this, and effectiveness and efficiency are not rated. */
  minSample: number;
}

const ORDER: Rating[] = ['green', 'amber', 'red'];
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

interface Run {
  start: AnalyticsEvent | undefined;
  end: AnalyticsEvent | undefined;
}

/** Each instance of the journey started in the period, with its start and its final event. */
function runs(journey: JourneyFile, usage: AnalyticsEvent[], opts: Options): Map<string, Run> {
  const all = new Map<string, Run>();
  for (const e of usage) {
    if (e.journey !== journey.id) continue;
    const run = all.get(e.instance) ?? { start: undefined, end: undefined };
    if (e.event === 'start' && e.from === null) run.start = e;
    if (e.outcome !== null && e.outcome !== undefined) run.end = e;
    all.set(e.instance, run);
  }
  const inPeriod = new Map<string, Run>();
  for (const [id, run] of all) {
    const at = run.start ? Date.parse(run.start.at) : NaN;
    if (at >= opts.since && at <= opts.until) inPeriod.set(id, run);
  }
  return inPeriod;
}

export function journeyHealth(journey: JourneyFile, usage: AnalyticsEvent[], tests: AnalyticsEvent[] | null, opts: Options): JourneyHealth {
  const { thresholds, errors } = checkHealth(journey.health, `${journey.id}.health`);
  const period = runs(journey, usage, opts);
  const finished = [...period.values()].filter((r) => r.end);
  const succeeded = finished.filter((r) => r.end!.outcome === 'success');

  const measure = (dimension: Dimension): Omit<DimensionResult, 'dimension' | 'metric' | 'better' | 'green' | 'amber' | 'status'> & { sampled?: number } => {
    switch (thresholds[dimension]?.metric) {
      case 'success_rate':
        return {
          value: finished.length ? succeeded.length / finished.length : null,
          basis: `${succeeded.length} of ${count(finished.length, 'finished instance')} succeeded; ${period.size - finished.length} still in progress`,
          sampled: finished.length,
        };
      case 'median_minutes_to_final': {
        const minutes = succeeded.filter((r) => r.start).map((r) => (Date.parse(r.end!.at) - Date.parse(r.start!.at)) / 60_000);
        return { value: median(minutes), basis: `from ${count(minutes.length, 'successful instance')}`, sampled: finished.length };
      }
      case 'transitions_tested': {
        if (tests === null) return { value: null, basis: 'no test analytics given' };
        const all = transitions(journey);
        const seen = new Set(tests.filter((e) => e.journey === journey.id && e.journeyVersion === journey.version).map((e) => edgeKey(e)));
        if (seen.size === 0) return { value: null, basis: `no test events for version ${journey.version}` };
        const untested = all.filter((e) => !seen.has(edgeKey(e)));
        return { value: (all.length - untested.length) / all.length, basis: `${all.length - untested.length} of ${all.length} transitions tested`, untested };
      }
      default: {
        const metric = thresholds[dimension]?.metric;
        return { value: null, basis: metric ? `nothing collects ${metric} yet` : 'no threshold set' };
      }
    }
  };

  const dimensions = DIMENSIONS.map((dimension): DimensionResult => {
    const t = thresholds[dimension];
    const metric = t ? METRICS[t.metric]! : null;
    const { sampled, ...m } = measure(dimension);
    let status: Status = 'no data';
    if (m.value !== null && t && metric) status = sampled !== undefined && sampled < opts.minSample ? 'too few' : rate(m.value, metric, t.green, t.amber);
    return { dimension, metric: t?.metric ?? null, better: metric?.better ?? null, green: t?.green ?? null, amber: t?.amber ?? null, status, ...m };
  });

  const ratings = dimensions.map((d) => d.status).filter((s): s is Rating => (ORDER as string[]).includes(s));
  const overall = ratings.length ? ORDER[Math.max(...ratings.map((r) => ORDER.indexOf(r)))]! : 'no data';

  const byChannel = new Map<string, ChannelUsage>();
  for (const run of period.values()) {
    const channel = run.start?.channel ?? 'unknown';
    const c = byChannel.get(channel) ?? { channel, started: 0, finished: 0, succeeded: 0 };
    c.started++;
    if (run.end) c.finished++;
    if (run.end?.outcome === 'success') c.succeeded++;
    byChannel.set(channel, c);
  }

  return {
    id: journey.id,
    name: journey.name,
    version: journey.version,
    tier: journey.tier,
    overall,
    rated: ratings.length,
    dimensions,
    channels: [...byChannel.values()].sort((a, b) => b.started - a.started),
    errors,
  };
}
