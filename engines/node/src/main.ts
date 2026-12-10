import cluster from 'node:cluster';
import { mkdirSync, openSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.ts';
import type { Config } from './config.ts';
import { Changes } from './changes.ts';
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

async function main(): Promise<void> {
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

  if (cluster.isPrimary) {
    const store = new Store(config.databaseUrl, 1);
    await store.migrate();
    for (const j of journeys.values()) {
      if (await store.saveDefinition(j.id, j.version, JSON.stringify(j.raw))) {
        console.warn(`${j.id} v${j.version} changed without a version bump; running instances now use the new file`);
      }
    }
    await store.close();
    const ready = `journey-atlas node engine on :${config.port} with ${[...journeys.keys()].join(', ')}`;
    if (config.workers > 1) return primary(config.workers, ready);
    return serve(config, { schemas, copy, journeys }, true, ready);
  }
  serve(config, { schemas, copy, journeys }, process.env.ATLAS_SWEEPER === '1');
}

// Starts the workers, which share the port, and replaces any that dies. Exactly one runs the
// timer sweeper.
function primary(workers: number, ready: string): void {
  const sweepers = new Set<number>();
  let stopping = false;
  let listening = 0;
  const fork = (sweeper: boolean) => {
    const worker = cluster.fork({ ATLAS_SWEEPER: sweeper ? '1' : '0' });
    if (sweeper) sweepers.add(worker.id);
  };
  cluster.on('listening', () => {
    if (++listening === workers) console.log(`${ready} (${workers} workers)`);
  });
  cluster.on('exit', (worker, code, signal) => {
    const sweeper = sweepers.delete(worker.id);
    if (stopping) {
      if (Object.keys(cluster.workers ?? {}).length === 0) process.exit(0);
      return;
    }
    console.error(`worker ${worker.process.pid} exited (${signal ?? code}); starting another`);
    fork(sweeper);
  });
  for (let i = 0; i < workers; i++) fork(i === 0);
  const stop = () => {
    stopping = true;
    for (const worker of Object.values(cluster.workers ?? {})) worker?.process.kill('SIGTERM');
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

// Serves the journey API in this process, sweeping timers if `sweep`.
function serve(config: Config, loaded: Pick<ReturnType<typeof loadJourneys>, 'schemas' | 'copy' | 'journeys'>, sweep: boolean, ready?: string): void {
  const { schemas, copy, journeys } = loaded;
  const store = new Store(config.databaseUrl);
  const engine = new Engine({ journeys, store, schemas, copy, registry, analytics: analyticsSink(config.analyticsLog), invokeTimeoutMs: config.invokeTimeoutMs });

  let sweeping = false;
  const sweeper = sweep
    ? setInterval(async () => {
        if (sweeping) return;
        sweeping = true;
        try {
          await engine.sweep();
        } catch (e) {
          console.error('timer sweep failed', e);
        } finally {
          sweeping = false;
        }
      }, config.timerPollMs)
    : undefined;

  const changes = new Changes(config.databaseUrl);
  const server = createApp(engine, { ...config, changes });
  server.listen(config.port, () => {
    if (ready) console.log(ready);
  });
  const stop = () => {
    clearInterval(sweeper);
    // Open change streams would hold the server open.
    void changes.close();
    server.close(() => {
      void store.close().finally(() => process.exit(0));
    });
    // Keep-alive connections would hold the server open.
    server.closeIdleConnections();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
