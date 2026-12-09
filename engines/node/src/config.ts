import { fileURLToPath } from 'node:url';
import { availableParallelism } from 'node:os';
import { isAbsolute, resolve } from 'node:path';

export const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');

export interface Config {
  port: number;
  journeyDirs: string[];
  copyFiles: string[];
  schemaDir: string;
  database: string;
  analyticsLog: string;
  timerPollMs: number;
  defaultLocale: string;
  coverageFiles: string[];
  /** Node only: how many processes serve requests. */
  workers: number;
}

const fromRoot = (p: string) => (isAbsolute(p) ? p : resolve(ROOT, p));
const list = (v: string) => v.split(':').filter(Boolean).map(fromRoot);

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  return {
    port: Number(env.PORT ?? 4001),
    journeyDirs: list(env.JOURNEY_DIRS ?? 'journeys'),
    copyFiles: list(env.COPY_FILES ?? 'copy/catalog.json'),
    schemaDir: fromRoot(env.SCHEMA_DIR ?? 'schemas/components'),
    database: env.DATABASE === ':memory:' ? ':memory:' : fromRoot(env.DATABASE ?? 'engines/node/data/atlas.db'),
    analyticsLog: env.ANALYTICS_LOG === '-' ? '-' : fromRoot(env.ANALYTICS_LOG ?? 'engines/node/data/analytics.ndjson'),
    timerPollMs: Number(env.TIMER_POLL_MS ?? 1000),
    defaultLocale: env.DEFAULT_LOCALE ?? 'en',
    coverageFiles: list(env.COVERAGE_FILES ?? 'conformance/coverage.ndjson'),
    workers: Math.max(1, Number(env.WORKERS ?? availableParallelism())),
  };
}
