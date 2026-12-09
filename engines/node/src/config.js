import { fileURLToPath } from 'node:url';
import { isAbsolute, resolve } from 'node:path';

export const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');

const fromRoot = (p) => (isAbsolute(p) ? p : resolve(ROOT, p));
const list = (v) => v.split(':').filter(Boolean).map(fromRoot);

export function loadConfig(env = process.env) {
  return {
    port: Number(env.PORT ?? 4001),
    journeyDirs: list(env.JOURNEY_DIRS ?? 'journeys'),
    copyFiles: list(env.COPY_FILES ?? 'copy/catalog.json'),
    schemaDir: fromRoot(env.SCHEMA_DIR ?? 'schemas/components'),
    database: env.DATABASE === ':memory:' ? ':memory:' : fromRoot(env.DATABASE ?? 'engines/node/data/atlas.db'),
    analyticsLog: env.ANALYTICS_LOG === '-' ? '-' : fromRoot(env.ANALYTICS_LOG ?? 'engines/node/data/analytics.ndjson'),
    timerPollMs: Number(env.TIMER_POLL_MS ?? 1000),
    defaultLocale: env.DEFAULT_LOCALE ?? 'en',
  };
}
