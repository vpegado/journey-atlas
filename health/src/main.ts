// The health check: rates every journey against the thresholds in its file.
//   npm run health -- [--analytics FILE]... [--tests FILE]... [--days 28] [--min-sample 20] [--json] [--fail-on-red]
// Usage defaults to the Node engine's analytics log, and tests to coverage.ndjson from npm run coverage.
import { existsSync } from 'node:fs';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, styleText } from 'node:util';
import { readEvents } from './analytics.ts';
import { readJourneys } from './journeys.ts';
import { journeyHealth } from './report.ts';
import type { DimensionResult, JourneyHealth, Status } from './report.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const DEFAULT_ANALYTICS = `${root}engines/node/data/analytics.ndjson`;
const DEFAULT_TESTS = `${root}health/coverage.ndjson`;

const STYLE: Record<Status, Parameters<typeof styleText>[0]> = {
  green: 'green',
  amber: 'yellow',
  red: 'red',
  'no data': 'gray',
  'too few': 'gray',
};

const show = (status: Status | 'no data') => styleText(STYLE[status], status.toUpperCase(), { stream: process.stdout });
const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

function threshold(d: DimensionResult): string {
  if (d.green === null || d.amber === null) return '';
  const op = d.better === 'higher' ? '≥' : '≤';
  return `green ${op} ${fmt(d.green)}, amber ${op} ${fmt(d.amber)}`;
}

function text(results: JourneyHealth[], header: string[]): string {
  const out = [...header, ''];
  for (const j of results) {
    out.push(`${j.id} ${j.name} · v${j.version}${j.tier ? ` · ${j.tier}` : ''}    ${show(j.overall)} (${j.rated} of 5 dimensions rated)`);
    for (const e of j.errors) out.push(styleText('red', `  ! ${e}`, { stream: process.stdout }));
    for (const d of j.dimensions) {
      const value = d.value === null ? '–' : fmt(d.value);
      out.push(`  ${d.dimension.padEnd(14)} ${(d.metric ?? '').padEnd(34)} ${value.padStart(6)}  ${show(d.status).padEnd(8)}  ${threshold(d)}`);
      out.push(`  ${''.padEnd(14)} ${styleText('gray', d.basis, { stream: process.stdout })}`);
      for (const e of d.untested ?? []) out.push(`  ${''.padEnd(14)}   untested: ${e.from ?? '(start)'} --${e.event}--> ${e.to}`);
    }
    if (j.channels.length) {
      out.push(`  by channel: ${j.channels.map((c) => `${c.channel} ${c.started} started, ${c.finished} finished, ${c.succeeded} succeeded`).join('; ')}`);
    }
    out.push('');
  }
  return out.join('\n');
}

export function main(argv: string[]): number {
  const { values } = parseArgs({
    args: argv,
    options: {
      journeys: { type: 'string', multiple: true },
      analytics: { type: 'string', multiple: true },
      tests: { type: 'string', multiple: true },
      days: { type: 'string', default: '28' },
      now: { type: 'string' },
      'min-sample': { type: 'string', default: '20' },
      json: { type: 'boolean', default: false },
      'fail-on-red': { type: 'boolean', default: false },
    },
  });
  const now = values.now ? Date.parse(values.now) : Date.now();
  const days = Number(values.days);
  const minSample = Number(values['min-sample']);
  if (Number.isNaN(now) || !(days > 0) || !(minSample >= 1)) {
    console.error('--now must be a date, --days a positive number, and --min-sample at least 1');
    return 2;
  }
  const journeyDirs = values.journeys ?? [`${root}journeys`];
  const usageFiles = values.analytics ?? (existsSync(DEFAULT_ANALYTICS) ? [DEFAULT_ANALYTICS] : []);
  const opts = { since: now - days * 86_400_000, until: now, minSample };

  const usage = readEvents(usageFiles);
  const testFiles = values.tests ?? (existsSync(DEFAULT_TESTS) ? [DEFAULT_TESTS] : null);
  const tests = testFiles ? readEvents(testFiles) : null;
  const results = readJourneys(journeyDirs).map((j) => journeyHealth(j, usage.events, tests?.events ?? null, opts));

  if (values.json) {
    console.log(JSON.stringify({ since: new Date(opts.since).toISOString(), until: new Date(opts.until).toISOString(), minSample, journeys: results }, null, 2));
  } else {
    const files = (list: string[]) => (list.length ? list.map((f) => relative(process.cwd(), f) || f).join(', ') : 'none');
    console.log(
      text(results, [
        `Journey health, ${new Date(opts.since).toISOString().slice(0, 10)} to ${new Date(now).toISOString().slice(0, 10)} (${days} days)`,
        `Usage: ${files(usageFiles)} (${usage.events.length} events${usage.skipped ? `, ${usage.skipped} lines skipped` : ''})`,
        `Tests: ${files(testFiles ?? [])}${tests ? ` (${tests.events.length} events)` : ' (run npm run coverage to measure coverage)'}`,
        `Effectiveness and efficiency need ${minSample} finished instances to be rated.`,
      ]),
    );
  }
  if (results.some((r) => r.errors.length)) return 2;
  if (values['fail-on-red'] && results.some((r) => r.overall === 'red')) return 1;
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
