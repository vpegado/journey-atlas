// The health dashboard: rates each journey against its health thresholds. See "Health dashboard"
// in engines/README.md, which every engine follows to the number.
import type { Journey, Json, Release } from './types.ts';
import { isPlainObject } from './util.ts';

export type Dimension = 'effectiveness' | 'efficiency' | 'satisfaction' | 'coverage' | 'inclusion';
export const DIMENSIONS: Dimension[] = ['effectiveness', 'efficiency', 'satisfaction', 'coverage', 'inclusion'];
type Better = 'higher' | 'lower';
type Rating = 'green' | 'amber' | 'red';
type Status = Rating | 'no data' | 'too few';

export const METRICS: Record<string, { dimension: Dimension; better: Better }> = {
  success_rate: { dimension: 'effectiveness', better: 'higher' },
  median_minutes_to_final: { dimension: 'efficiency', better: 'lower' },
  task_csat: { dimension: 'satisfaction', better: 'higher' },
  transitions_tested: { dimension: 'coverage', better: 'higher' },
  max_completion_gap_between_groups: { dimension: 'inclusion', better: 'lower' },
};

export interface Threshold {
  metric: string;
  green: number;
  amber: number;
}
export type Health = Record<Dimension, Threshold>;

/** Validates a journey's health block; null when it has none. */
export function checkHealth(health: Json | undefined, err: (msg: string) => void): Health | null {
  if (health === undefined) return null;
  if (!isPlainObject(health)) {
    err('health: must be an object');
    return null;
  }
  const out: Partial<Health> = {};
  for (const [dimension, t] of Object.entries(health)) {
    const at = `health.${dimension}`;
    if (!(DIMENSIONS as string[]).includes(dimension)) {
      err(`${at}: not a health dimension; use ${DIMENSIONS.join(', ')}`);
      continue;
    }
    const metricName = isPlainObject(t) ? t.metric : undefined;
    const metric = typeof metricName === 'string' ? METRICS[metricName] : undefined;
    if (!isPlainObject(t) || !metric) {
      err(`${at}.metric: "${String(metricName)}" is not in the metric catalogue`);
      continue;
    }
    if (metric.dimension !== dimension) {
      err(`${at}.metric: ${String(metricName)} measures ${metric.dimension}, not ${dimension}`);
      continue;
    }
    if (typeof t.green !== 'number' || typeof t.amber !== 'number') {
      err(`${at}: green and amber must be numbers`);
      continue;
    }
    if (metric.better === 'higher' ? t.green < t.amber : t.green > t.amber) {
      err(`${at}: ${metric.better} is better for ${String(metricName)}, so green must be ${metric.better === 'higher' ? 'at least' : 'at most'} amber`);
      continue;
    }
    out[dimension as Dimension] = { metric: metricName as string, green: t.green, amber: t.amber };
  }
  for (const d of DIMENSIONS) if (!(d in health)) err(`health: no threshold for ${d}`);
  return out as Health;
}

export interface Edge {
  from: string | null;
  event: string;
  to: string;
}

const compareEdges = (a: Edge, b: Edge) => {
  const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  return cmp(a.from ?? '', b.from ?? '') || cmp(a.event, b.event) || cmp(a.to, b.to);
};
const edgeKey = (e: { from: string | null; event: string; to: string }) => JSON.stringify([e.from, e.event, e.to]);

/** Every transition the journey can make, as analytics records it, sorted. */
export function transitions(journey: Journey): Edge[] {
  const restsIn = (name: string, seen: Set<string> = new Set()): string[] => {
    const always = journey.states[name]?.always;
    if (!always) return [name];
    if (seen.has(name)) return [];
    seen.add(name);
    return always.flatMap((t) => restsIn(t.target, seen));
  };
  const edges = new Map<string, Edge>();
  const add = (from: string | null, event: string, target: string | null) => {
    if (target === null) return;
    for (const rest of restsIn(target)) {
      // A state whose providers fail sends the instance on to its onLoadError state instead, and
      // one whose journey cannot start, to its call's onError.
      for (const to of [rest, journey.states[rest]?.onLoadError ?? null, journey.states[rest]?.call?.onError ?? null]) {
        if (to !== null) edges.set(edgeKey({ from, event, to }), { from, event, to });
      }
    }
  };
  add(null, 'start', journey.initial);
  for (const s of Object.values(journey.states)) {
    if (s.final || s.always) continue;
    for (const [event, t] of Object.entries(s.on)) {
      add(s.name, event, t.target);
      add(s.name, event, t.onError);
    }
    for (const [outcome, t] of Object.entries(s.call?.on ?? {})) add(s.name, `return:${outcome}`, t.target);
    for (const [event, t] of Object.entries(journey.anyEvents)) {
      if (event in s.on || s.call) continue;
      add(s.name, event, t.target);
      add(s.name, event, t.onError);
    }
    for (const t of journey.timers) if (!(t.event in s.on)) add(s.name, t.event, t.target);
  }
  return [...edges.values()].sort(compareEdges);
}

/** A transition a test run made: journey, version and its edge. */
export interface CoverageEdge {
  journey: string;
  version: number;
  key: string;
}

/** The transitions in analytics events from test runs. Anything that is not an analytics event is skipped. */
export function coverageOf(events: Iterable<unknown>): CoverageEdge[] {
  const out: CoverageEdge[] = [];
  for (const e of events) {
    if (!isPlainObject(e as Json)) continue;
    const { journey, journeyVersion, event, from, to } = e as Record<string, Json>;
    if (typeof journey !== 'string' || typeof journeyVersion !== 'number' || typeof event !== 'string' || typeof to !== 'string') continue;
    if (from !== null && typeof from !== 'string') continue;
    out.push({ journey, version: journeyVersion, key: edgeKey({ from, event, to }) });
  }
  return out;
}

/** One instance as the dashboard needs it. */
export interface InstanceRow {
  journey: string;
  /** Null when it was removed before versions were kept. */
  version: number | null;
  final: boolean;
  outcome: string | null;
  createdAt: string;
  updatedAt: string;
  channel: string;
  /** How many times one of its steps became a fallback, and for how long in all, in ms. */
  fallbacks: number;
  fallbackMs: number;
}

export interface Options {
  now: number;
  days: number;
  minSample: number;
}

const rate = (value: number, better: Better, t: Threshold): Rating =>
  better === 'higher' ? (value >= t.green ? 'green' : value >= t.amber ? 'amber' : 'red') : value <= t.green ? 'green' : value <= t.amber ? 'amber' : 'red';

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** A candidate beside its journey's current version, and the share it has had. */
export interface Released {
  journey: Journey;
  release: Release;
}

export function healthReport(journeys: Journey[], rows: InstanceRow[], coverage: CoverageEdge[], opts: Options, released: Released[] = []) {
  const until = opts.now;
  const since = until - opts.days * 86_400_000;
  const inPeriod = rows.filter((r) => {
    const at = Date.parse(r.createdAt);
    return at >= since && at <= until;
  });
  const ORDER: Rating[] = ['green', 'amber', 'red'];

  // One version's transitions and coverage, and the instances given, rated against the thresholds given.
  const measure = (journey: Journey, own: InstanceRow[], health: Journey['health']) => {
    // An instance that ended without success after the app could not draw one of its steps is
    // left behind by the app, not the journey: it is reported apart, and not rated.
    const shown = own.filter((r) => r.fallbacks > 0);
    const stranded = shown.filter((r) => r.final && r.outcome !== 'success');
    const rated = own.filter((r) => !stranded.includes(r));
    const finished = rated.filter((r) => r.final);
    const succeeded = finished.filter((r) => r.outcome === 'success');
    // Time spent on a fallback step, waiting for the app to update, is not the journey's.
    const minutes = succeeded.map((r) => (Date.parse(r.updatedAt) - Date.parse(r.createdAt) - r.fallbackMs) / 60_000);

    const all = transitions(journey);
    const seen = new Set(coverage.filter((c) => c.journey === journey.id && c.version === journey.version).map((c) => c.key));
    const tested = all.filter((e) => seen.has(edgeKey(e)));
    const covered = seen.size > 0;

    const measured: Record<Dimension, { value: number | null; counts: Record<string, number>; sampled: boolean }> = {
      effectiveness: {
        value: finished.length ? succeeded.length / finished.length : null,
        counts: { started: own.length, finished: finished.length, succeeded: succeeded.length },
        sampled: true,
      },
      efficiency: { value: median(minutes), counts: { succeeded: minutes.length }, sampled: true },
      satisfaction: { value: null, counts: {}, sampled: false },
      coverage: { value: covered ? tested.length / all.length : null, counts: { tested: tested.length, total: all.length }, sampled: false },
      inclusion: { value: null, counts: {}, sampled: false },
    };

    const dimensions = DIMENSIONS.map((dimension) => {
      const t = health?.[dimension] ?? null;
      const better = t ? METRICS[t.metric]!.better : null;
      const { value, counts, sampled } = measured[dimension];
      let status: Status = 'no data';
      if (t && better && value !== null) status = sampled && finished.length < opts.minSample ? 'too few' : rate(value, better, t);
      return { dimension, metric: t?.metric ?? null, better, green: t?.green ?? null, amber: t?.amber ?? null, value, status, counts };
    });
    const ratings = dimensions.map((d) => d.status).filter((s): s is Rating => (ORDER as string[]).includes(s));

    const channels = new Map<string, { channel: string; started: number; finished: number; succeeded: number }>();
    for (const r of own) {
      const c = channels.get(r.channel) ?? { channel: r.channel, started: 0, finished: 0, succeeded: 0 };
      c.started++;
      if (stranded.includes(r)) {
        channels.set(r.channel, c);
        continue;
      }
      if (r.final) c.finished++;
      if (r.final && r.outcome === 'success') c.succeeded++;
      channels.set(r.channel, c);
    }

    return {
      overall: ratings.length ? ORDER[Math.max(...ratings.map((r) => ORDER.indexOf(r)))]! : ('no data' as const),
      rated: ratings.length,
      dimensions,
      untested: covered ? all.filter((e) => !seen.has(edgeKey(e))) : [],
      fallbacks: { instances: shown.length, stranded: stranded.length },
      channels: [...channels.values()].sort((a, b) => b.started - a.started || (a.channel < b.channel ? -1 : a.channel > b.channel ? 1 : 0)),
    };
  };

  // The current version and its candidate side by side, over the instances started since the candidate
  // first got a share, so both are measured over the same time and against the same thresholds.
  const compare = (current: Journey, { journey: candidate, release }: Released) => {
    const first = release.changes.findLast((c) => c.share > 0)?.at ?? null;
    const own = inPeriod.filter((r) => first !== null && r.journey === current.id && Date.parse(r.createdAt) >= Date.parse(first));
    const versions = [current, candidate].map((j) => ({
      version: j.version,
      ...measure(j, own.filter((r) => r.version === j.version), current.health),
    }));
    return { candidate: candidate.version, share: release.share, since: first, versions };
  };

  const report = [...journeys]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((journey) => {
      const candidate = released.find((r) => r.journey.id === journey.id);
      return {
        id: journey.id,
        name: journey.name,
        version: journey.version,
        tier: journey.tier,
        ...measure(journey, inPeriod.filter((r) => r.journey === journey.id), journey.health),
        release: candidate ? compare(journey, candidate) : null,
      };
    });

  return {
    since: new Date(since).toISOString(),
    until: new Date(until).toISOString(),
    days: opts.days,
    minSample: opts.minSample,
    coverageEvents: coverage.length,
    journeys: report,
  };
}

export type HealthReport = ReturnType<typeof healthReport>;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const num = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

/** The dashboard as a plain HTML page: one table, a row per journey and dimension. */
export function healthHtml(r: HealthReport): string {
  type Measured = Omit<HealthReport['journeys'][number], 'id' | 'name' | 'version' | 'tier' | 'release'>;
  const section = (title: string, j: Measured) => {
    const head = `<tr class="journey"><th scope="rowgroup" colspan="6">${title}</th><td class="${j.overall.replace(' ', '-')}">${j.overall} <small>(${j.rated} of 5 rated)</small></td></tr>`;
    const dims = j.dimensions
      .map((d) => {
        const op = d.better === 'higher' ? '≥' : '≤';
        const threshold = d.green === null || d.amber === null ? '' : `green ${op} ${num(d.green)}, amber ${op} ${num(d.amber)}`;
        const counts = Object.entries(d.counts).map(([k, v]) => `${k} ${v}`).join(', ');
        return `<tr><td></td><td>${d.dimension}</td><td><code>${esc(d.metric ?? '')}</code></td><td class="num">${d.value === null ? '–' : num(d.value)}</td><td>${threshold}</td><td>${counts}</td><td class="${d.status.replace(' ', '-')}">${d.status}</td></tr>`;
      })
      .join('\n');
    const untested = j.untested.length
      ? `<tr><td></td><td colspan="6">Untested: ${j.untested.map((e) => `<code>${esc(e.from ?? '(start)')} —${esc(e.event)}→ ${esc(e.to)}</code>`).join(', ')}</td></tr>`
      : '';
    const channels = j.channels.length
      ? `<tr><td></td><td colspan="6">By channel: ${j.channels.map((c) => `${esc(c.channel)} ${c.started} started, ${c.finished} finished, ${c.succeeded} succeeded`).join('; ')}</td></tr>`
      : '';
    const fallbacks = j.fallbacks.instances
      ? `<tr><td></td><td colspan="6">Fallbacks: ${j.fallbacks.instances} shown a step the app could not draw, ${j.fallbacks.stranded} of them ended without success and are not rated</td></tr>`
      : '';
    return `<tbody>\n${head}\n${dims}\n${untested}${channels}${fallbacks}\n</tbody>`;
  };
  const rows = r.journeys
    .flatMap((j) => [
      section(`${esc(j.id)} ${esc(j.name)} <small>v${j.version}${j.tier ? ` · ${esc(j.tier)}` : ''}</small>`, j),
      ...(j.release?.versions ?? []).map((v) => {
        const { candidate, share, since } = j.release!;
        const what = v.version === candidate ? `candidate, ${num(share)} % of new instances` : 'current';
        return section(`${esc(j.id)} v${v.version} <small>${what}${since ? `, since ${since.slice(0, 10)}` : ', not released yet'}</small>`, v);
      }),
    ])
    .join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Journey health</title>
<style>
body { font: 15px/1.5 system-ui, sans-serif; margin: 2rem; color: #1a1d23; }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; padding: 0.35rem 0.6rem; border-bottom: 1px solid #d3d8df; vertical-align: top; }
thead th { border-bottom: 2px solid #7b8494; }
tr.journey th, tr.journey td { padding-top: 1.2rem; font-size: 1.05rem; }
.num { text-align: right; font-variant-numeric: tabular-nums; }
small, .no-data, .too-few { color: #525a68; }
.green { color: #11663a; font-weight: 600; }
.amber { color: #8a5300; font-weight: 600; }
.red { color: #b3261e; font-weight: 600; }
</style>
</head>
<body>
<h1>Journey health</h1>
<p>${r.since.slice(0, 10)} to ${r.until.slice(0, 10)} (${r.days} days). Effectiveness and efficiency need ${r.minSample} finished instances. Coverage from ${r.coverageEvents} test events.</p>
<table>
<thead><tr><th scope="col">Journey</th><th scope="col">Dimension</th><th scope="col">Metric</th><th scope="col" class="num">Value</th><th scope="col">Thresholds</th><th scope="col">Counts</th><th scope="col">Status</th></tr></thead>
${rows}
</table>
</body>
</html>
`;
}
