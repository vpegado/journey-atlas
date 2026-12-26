// Reads the environment variables shared by every engine's host in this repository; see
// engines/README.md. Relative paths are from the repository root.
import { fileURLToPath } from 'node:url';
import { availableParallelism } from 'node:os';
import { isAbsolute, resolve } from 'node:path';

export const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');

export interface Config {
  port: number;
  journeyDirs: string[];
  /** Candidate versions of those journeys; see "Gradual release" in engines/README.md. */
  candidateDirs: string[];
  copyFiles: string[];
  schemaDir: string;
  databaseUrl: string;
  analyticsLog: string;
  timerPollMs: number;
  invokeTimeoutMs: number;
  fallbackPauseMaxMs: number;
  retentionPollMs: number;
  /** 0 keeps sessions for good. */
  sessionKeepMs: number;
  defaultLocale: string;
  coverageFiles: string[];
  inspector: boolean;
  /** Who may reach an instance: anyone, a session with a token this host issues, or one a gateway vouches for. */
  sessions: 'open' | 'tokens' | 'gateway';
  /** With `tokens`, how long a token lasts. */
  sessionTtlMs: number;
  /** With `gateway`, what the gateway signs Journey-Session with. */
  sessionSecret: string;
  /** The oldest supported apps, which validation checks the journeys against. */
  supportedApps: string;
  /** Node only: how many processes serve requests. */
  workers: number;
}

const fromRoot = (p: string) => (isAbsolute(p) ? p : resolve(ROOT, p));
const list = (v: string) => v.split(':').filter(Boolean).map(fromRoot);

function sessionsOf(env: Record<string, string | undefined>): Config['sessions'] {
  const sessions = env.SESSIONS || 'tokens';
  if (sessions !== 'open' && sessions !== 'tokens' && sessions !== 'gateway') throw new Error('SESSIONS must be tokens, gateway or open');
  if ((sessions === 'gateway') !== Boolean(env.SESSION_SECRET)) throw new Error('SESSIONS=gateway and SESSION_SECRET go together');
  return sessions;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  return {
    port: Number(env.PORT ?? 4001),
    journeyDirs: list(env.JOURNEY_DIRS ?? 'journeys'),
    candidateDirs: list(env.CANDIDATE_DIRS ?? ''),
    copyFiles: list(env.COPY_FILES ?? 'copy/catalog.json'),
    schemaDir: fromRoot(env.SCHEMA_DIR ?? 'schemas/components'),
    // Through the socket file of engines/postgres.sh, which is cheaper than TCP.
    databaseUrl: env.DATABASE_URL ?? `postgres://atlas@localhost/atlas_node?host=${encodeURIComponent(resolve(ROOT, 'engines/.postgres'))}`,
    analyticsLog: env.ANALYTICS_LOG === '-' ? '-' : fromRoot(env.ANALYTICS_LOG ?? 'hosts/node/data/analytics.ndjson'),
    timerPollMs: Number(env.TIMER_POLL_MS ?? 1000),
    invokeTimeoutMs: Number(env.INVOKE_TIMEOUT_MS ?? 10_000),
    fallbackPauseMaxMs: Number(env.FALLBACK_PAUSE_MAX_MS ?? 30 * 24 * 3600 * 1000),
    retentionPollMs: Number(env.RETENTION_POLL_MS ?? 3600 * 1000),
    sessionKeepMs: Number(env.SESSION_KEEP_MS ?? 0),
    defaultLocale: env.DEFAULT_LOCALE ?? 'en',
    coverageFiles: list(env.COVERAGE_FILES ?? 'conformance/coverage.ndjson'),
    inspector: env.INSPECTOR === 'true',
    sessions: sessionsOf(env),
    sessionTtlMs: Number(env.SESSION_TTL_MS ?? 24 * 3600 * 1000),
    sessionSecret: env.SESSION_SECRET ?? '',
    supportedApps: fromRoot(env.SUPPORTED_APPS ?? 'design-system/supported.json'),
    workers: Math.max(1, Number(env.WORKERS ?? availableParallelism())),
  };
}
