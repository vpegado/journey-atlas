import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { loadConfig } from './config.js';
import { Copy, loadCatalog } from './copy.js';
import { Engine } from './engine.js';
import { createApp } from './http.js';
import { compileJourney, readJourneyFiles } from './journeys.js';
import * as registry from './registry.js';
import { Schemas } from './schemas.js';
import { Store } from './store.js';

export function loadJourneys(config) {
  const schemas = new Schemas(config.schemaDir);
  const catalog = loadCatalog(config.copyFiles);
  const copy = new Copy(catalog, config.defaultLocale);
  const errors = [...catalog.errors];
  const journeys = new Map();
  for (const { file, raw } of readJourneyFiles(config.journeyDirs)) {
    const { journey, errors: errs } = compileJourney(raw, { schemas, copy, registry });
    errors.push(...errs.map((e) => `${file}: ${e}`));
    if (journey) {
      if (journeys.has(journey.id)) errors.push(`${file}: journey ${journey.id} is defined twice`);
      journeys.set(journey.id, journey);
    }
  }
  return { schemas, copy, journeys, errors };
}

function analyticsSink(target) {
  if (target === '-') return (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
  mkdirSync(dirname(target), { recursive: true });
  return (event) => appendFileSync(target, `${JSON.stringify(event)}\n`);
}

async function main() {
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

if (import.meta.url === `file://${process.argv[1]}`) main();
