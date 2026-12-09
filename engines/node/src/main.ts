import { mkdirSync, openSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.ts';
import type { Config } from './config.ts';
import { Copy, loadCatalog } from './copy.ts';
import { Engine } from './engine.ts';
import { createApp } from './http.ts';
import { compileJourney, readJourneyFiles } from './journeys.ts';
import * as registry from './registry.ts';
import { Schemas } from './schemas.ts';
import { Store } from './store.ts';
import type { AnalyticsEvent, Journey } from './types.ts';

export function loadJourneys(config: Config): { schemas: Schemas; copy: Copy; journeys: Map<string, Journey>; errors: string[] } {
  const schemas = new Schemas(config.schemaDir);
  const catalog = loadCatalog(config.copyFiles);
  const copy = new Copy(catalog, config.defaultLocale);
  const errors = [...catalog.errors];
  const journeys = new Map<string, Journey>();
  for (const { file, raw } of readJourneyFiles(config.journeyDirs)) {
    const result = compileJourney(raw, { schemas, copy, registry });
    errors.push(...result.errors.map((e) => `${file}: ${e}`));
    if (result.journey) {
      if (journeys.has(result.journey.id)) errors.push(`${file}: journey ${result.journey.id} is defined twice`);
      journeys.set(result.journey.id, result.journey);
    }
  }
  return { schemas, copy, journeys, errors };
}

function analyticsSink(target: string): (event: AnalyticsEvent) => void {
  if (target === '-') return (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
  mkdirSync(dirname(target), { recursive: true });
  // Opened once; each event is still one unbuffered write, so a crash loses none that were sent.
  const fd = openSync(target, 'a');
  return (event) => writeSync(fd, `${JSON.stringify(event)}\n`);
}

function main(): void {
  const config = loadConfig();
  const { schemas, copy, journeys, errors } = loadJourneys(config);
  if (errors.length) {
    console.error(`Journey validation failed:\n  ${errors.join('\n  ')}`);
    process.exit(1);
  }
  if (process.argv.includes('--validate')) {
    console.log(`${journeys.size} journeys valid: ${[...journeys.keys()].join(', ')}`);
    return;
  }

  const store = new Store(config.database);
  for (const j of journeys.values()) {
    if (store.saveDefinition(j.id, j.version, JSON.stringify(j.raw))) {
      console.warn(`${j.id} v${j.version} changed without a version bump; running instances now use the new file`);
    }
  }
  const engine = new Engine({ journeys, store, schemas, copy, registry, analytics: analyticsSink(config.analyticsLog) });

  let sweeping = false;
  const sweeper = setInterval(async () => {
    if (sweeping) return;
    sweeping = true;
    try {
      await engine.sweep();
    } catch (e) {
      console.error('timer sweep failed', e);
    } finally {
      sweeping = false;
    }
  }, config.timerPollMs);

  const server = createApp(engine, config);
  server.listen(config.port, () => console.log(`journey-atlas node engine on :${config.port} with ${[...journeys.keys()].join(', ')}`));
  const stop = () => {
    clearInterval(sweeper);
    server.close(() => {
      store.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
