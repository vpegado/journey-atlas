// This repository's Node host: the engine library with the journeys, design system, copy and
// handlers in this repository, served by node:http on one worker process per CPU.
import cluster from 'node:cluster';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { compile, createEngine, ndjsonSink, readCopyFiles, readJourneyDirs, readJourneySources, readJsonDir, readNdjson, readSources } from '@journey-atlas/engine';
import type { Definitions } from '@journey-atlas/engine';
import { loadConfig, ROOT } from './config.ts';
import type { Config } from './config.ts';
import { guards, providers, services } from './handlers.ts';
import { signedHeader } from './sessions.ts';
import { readSupported, releaseOrder } from './release-order.ts';

/** Everything the engine checks journeys against, from this repository's files. */
export function definitions(config: Config): Definitions {
  return {
    journeys: readJourneyDirs(config.journeyDirs),
    components: readJsonDir(config.schemaDir),
    copy: readCopyFiles(config.copyFiles),
    guards,
    services,
    providers,
  };
}

async function main(): Promise<void> {
  const config = loadConfig();
  const defs = definitions(config);
  const compiled = compile(defs, config);
  const { journeys, errors } = compiled;
  if (errors.length) {
    console.error(`Journey validation failed:\n  ${errors.join('\n  ')}`);
    process.exit(1);
  }
  const names = [...journeys.keys()].join(', ');
  if (process.argv.includes('--validate')) {
    const late = releaseOrder(compiled, readSupported(config.supportedApps));
    if (late.length) {
      console.error(`Release order failed:\n  ${late.join('\n  ')}`);
      process.exit(1);
    }
    console.log(`${journeys.size} journeys valid: ${names}`);
    return;
  }
  const ready = `journey-atlas node engine on :${config.port} with ${names}`;
  if (!cluster.isPrimary) return serve(config, defs, { install: false, sweepTimers: process.env.ATLAS_SWEEPER === '1' });
  if (config.workers === 1) return serve(config, defs, { install: true, sweepTimers: true }, ready);
  // The primary installs the tables and journey versions once, then starts the workers.
  const setup = await createEngine({ ...engineOptions(config, defs), sweepTimers: false });
  await setup.close();
  primary(config.workers, ready);
}

function engineOptions(config: Config, defs: Definitions) {
  return {
    ...defs,
    databaseUrl: config.databaseUrl,
    defaultLocale: config.defaultLocale,
    invokeTimeoutMs: config.invokeTimeoutMs,
    fallbackPauseMaxMs: config.fallbackPauseMaxMs,
    timerPollMs: config.timerPollMs,
    inspector: config.inspector,
    ...(config.sessionSecret ? { identify: signedHeader(config.sessionSecret) } : {}),
    // The files as read, for the journey editor, which edits them, with paths from the repository root.
    ...(config.inspector
      ? {
          journeySources: readJourneySources(config.journeyDirs, ROOT),
          copySources: readSources(config.copyFiles, ROOT),
          supportedApps: existsSync(config.supportedApps) ? readSupported(config.supportedApps) : null,
        }
      : {}),
    coverage: () => readNdjson(config.coverageFiles),
  };
}

// Serves the journey API in this process.
async function serve(config: Config, defs: Definitions, opts: { install: boolean; sweepTimers: boolean }, ready?: string): Promise<void> {
  const atlas = await createEngine({ ...engineOptions(config, defs), ...opts, analytics: ndjsonSink(config.analyticsLog) });
  const server = createServer((req, res) => void atlas.handler(req, res));
  server.listen(config.port, () => {
    if (ready) console.log(ready);
  });
  const stop = () => {
    // Open change streams would hold the server open.
    void atlas.stop();
    server.close(() => void atlas.close().finally(() => process.exit(0)));
    // Keep-alive connections would hold the server open.
    server.closeIdleConnections();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
