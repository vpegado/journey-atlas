// This repository's Node host: the engine library with the journeys, design system, copy and
// handlers in this repository, served by node:http on one worker process per CPU.
import cluster from 'node:cluster';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { compile, createEngine, ndjsonSink, readCopyFiles, readJourneyDirs, readJourneySources, readJsonDir, readNdjson, readSources } from '@journey-atlas/engine';
import type { Definitions, EngineOptions } from '@journey-atlas/engine';
import { loadConfig, ROOT } from './config.ts';
import type { Config } from './config.ts';
import { conformWith, guards, providers, services } from './handlers.ts';
import { signedHeader } from './sessions.ts';
import { Tokens } from './tokens.ts';
import { readSupported, releaseOrder } from './release-order.ts';

/** Everything the engine checks journeys against, from this repository's files. */
export function definitions(config: Config): Definitions {
  return {
    journeys: readJourneyDirs(config.journeyDirs),
    candidates: readJourneyDirs(config.candidateDirs),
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
  const tokens = await openTokens(config, true);
  const setup = await createEngine({ ...engineOptions(config, defs, tokens), sweepTimers: false });
  await setup.close();
  await tokens?.close();
  primary(config.workers, ready);
}

/** The tokens this host issues, or null when it issues none. */
async function openTokens(config: Config, install: boolean): Promise<Tokens | null> {
  if (config.sessions !== 'tokens') return null;
  const tokens = new Tokens(config.databaseUrl, config.sessionTtlMs);
  if (install) await tokens.migrate();
  return tokens;
}

/** Who may reach an instance; see "Sessions and access" in engines/README.md. */
function sessionOptions(config: Config, tokens: Tokens | null): Partial<EngineOptions> {
  // The dashboard is for whoever may see how journeys work inside.
  const healthAccess = () => config.inspector;
  if (tokens) {
    return {
      identify: tokens.identify,
      healthAccess,
      onSignIn: async (_req, session) => ({ 'Journey-Token': await tokens.issue(session.id, session.signedInAt) }),
    };
  }
  return config.sessions === 'gateway' ? { identify: signedHeader(config.sessionSecret), healthAccess } : { open: true };
}

function engineOptions(config: Config, defs: Definitions, tokens: Tokens | null): EngineOptions {
  return {
    ...defs,
    databaseUrl: config.databaseUrl,
    defaultLocale: config.defaultLocale,
    invokeTimeoutMs: config.invokeTimeoutMs,
    fallbackPauseMaxMs: config.fallbackPauseMaxMs,
    retentionPollMs: config.retentionPollMs,
    ...(config.sessionKeepMs > 0 ? { sessionKeepMs: config.sessionKeepMs } : {}),
    timerPollMs: config.timerPollMs,
    inspector: config.inspector,
    ...sessionOptions(config, tokens),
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
  const tokens = await openTokens(config, opts.install);
  const atlas = await createEngine({ ...engineOptions(config, defs, tokens), ...opts, analytics: ndjsonSink(config.analyticsLog) });
  conformWith(atlas.engine);
  const server = createServer(async (req, res) => {
    try {
      if (await tokens?.handle(req, res, (session) => atlas.engine.signOut(session))) return;
    } catch (e) {
      console.error(`${req.method} ${req.url} failed`, e);
      return void res.writeHead(500, { 'Content-Type': 'application/problem+json' }).end('{"title":"Internal error","status":500}');
    }
    await atlas.handler(req, res);
  });
  server.listen(config.port, () => {
    if (ready) console.log(ready);
  });
  const stop = () => {
    // Open change streams would hold the server open.
    void atlas.stop();
    server.close(() => void Promise.all([atlas.close(), tokens?.close()]).finally(() => process.exit(0)));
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
