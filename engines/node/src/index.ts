// The engine as a library. A host project gives it its journeys, its design system's component
// schemas and copy, and its own guards, side effects and context data providers, and mounts the
// handler in its own HTTP server. See README.md.
import type { IncomingMessage } from 'node:http';
import { Authoring } from './authoring.ts';
import type { SourceFile } from './authoring.ts';
import { Changes } from './changes.ts';
import { Copy, loadCatalog } from './copy.ts';
import type { CopyCatalog } from './copy.ts';
import { Engine } from './engine.ts';
import { createHandler } from './http.ts';
import type { Identify, JourneyHandler, OnSignIn } from './http.ts';
import { candidateErrors, compileJourney, linkErrors, pathErrors, tierErrors } from './journeys.ts';
import { parseAppComponents, Schemas } from './schemas.ts';
import { Store } from './store.ts';
import type { AccessRule, AnalyticsEvent, Guard, Journey, Json, Provider, Registry, Service } from './types.ts';
import { isPlainObject } from './util.ts';

export { clientContext, Engine, ownInstances, PreconditionFailed, Problem, etagOf } from './engine.ts';
export type { DrawOptions, Fallback, FireOptions, ReleasedTo, Representation, StartOptions, Stepped } from './engine.ts';
export type { AppComponents, Downgrade } from './schemas.ts';
export { parseAppComponents } from './schemas.ts';
export { createHandler, MEDIA_TYPE } from './http.ts';
export type { HandlerOptions, Identify, JourneyHandler, OnSignIn } from './http.ts';
export { Store } from './store.ts';
export { Changes } from './changes.ts';
export { negotiateLocale } from './copy.ts';
export type { CopyCatalog } from './copy.ts';
export { getPath, setPath, deepMerge } from './util.ts';
export { readJourneyDirs, readJsonDir, readCopyFiles, readNdjson, ndjsonSink, readJourneySources, readSources } from './files.ts';
export type { SourceFile } from './authoring.ts';
export type * from './types.ts';

/** A journey definition with where it came from, such as its file, which prefixes its errors. */
export interface JourneySource {
  source: string;
  definition: unknown;
}

/** What journeys are checked against and run with: everything a host provides. */
export interface Definitions {
  /** Journey definitions, as their JSON files hold them, or each with its source. */
  journeys: Iterable<unknown>;
  /**
   * Candidate versions of journeys above, at most one of each, given as they are. They are checked
   * as strictly, and get no new instances until `engine.release` gives them a share. Default none.
   */
  candidates?: Iterable<unknown>;
  /** The host design system's component schemas, as their JSON files hold them. */
  components: Iterable<unknown>;
  /** Copy catalogs, merged in order: a later one's key replaces an earlier one's. */
  copy: Iterable<CopyCatalog>;
  /** Guards journeys name, by name. */
  guards?: Record<string, Guard>;
  /** Side effects transitions name with `invoke`, by name. */
  services?: Record<string, Service>;
  /** Context data providers states name with `load`, by name. */
  providers?: Record<string, Provider>;
}

export interface Compiled {
  journeys: Map<string, Journey>;
  /** The candidates, by the journey's id. */
  candidates: Map<string, Journey>;
  schemas: Schemas;
  copy: Copy;
  registry: Registry;
  /** Every validation error; the journeys must not run unless this is empty. */
  errors: string[];
}

const isSource = (j: unknown): j is JourneySource =>
  isPlainObject(j as Json) && typeof (j as JourneySource).source === 'string' && 'definition' in (j as object) && Object.keys(j as object).length === 2;

/** Validates and compiles journeys against the host's definitions. Needs no database: use it in CI. */
export function compile(definitions: Definitions, { defaultLocale = 'en' }: { defaultLocale?: string } = {}): Compiled {
  const schemas = new Schemas(definitions.components as Iterable<Json>);
  const catalog = loadCatalog(definitions.copy);
  const copy = new Copy(catalog, defaultLocale);
  const registry: Registry = { guards: definitions.guards ?? {}, services: definitions.services ?? {}, providers: definitions.providers ?? {} };
  const errors = [...schemas.errors, ...catalog.errors];
  const read = (entries: Iterable<unknown>, what: string) => {
    const journeys = new Map<string, Journey>();
    let i = 0;
    for (const entry of entries) {
      const { source, definition } = isSource(entry) ? entry : { source: `${what} #${i}`, definition: entry };
      i++;
      const result = compileJourney(definition as Json, { schemas, copy, registry });
      errors.push(...result.errors.map((e) => `${source}: ${e}`));
      if (result.journey) {
        if (journeys.has(result.journey.id)) errors.push(`${source}: ${what} ${result.journey.id} is defined twice`);
        journeys.set(result.journey.id, result.journey);
      }
    }
    return journeys;
  };
  const journeys = read(definitions.journeys, 'journey');
  const candidates = read(definitions.candidates ?? [], 'candidate');
  for (const journey of journeys.values()) {
    errors.push(...[...tierErrors(journey), ...pathErrors(journey, journeys), ...linkErrors(journey, journeys)].map((e) => `${journey.id}: ${e}`));
  }
  for (const candidate of candidates.values()) {
    errors.push(...[...tierErrors(candidate), ...candidateErrors(candidate, journeys), ...linkErrors(candidate, journeys)].map((e) => `${candidate.id} candidate: ${e}`));
  }
  // Every version chooses its own, so each may lead to the candidates of others too.
  if (candidates.size) {
    const released = new Map([...journeys, ...candidates]);
    for (const [of, label] of [[journeys, ''], [candidates, ' candidate']] as const) {
      for (const journey of of.values()) {
        const before = linkErrors(journey, journeys);
        errors.push(...linkErrors(journey, released).filter((e) => !before.includes(e)).map((e) => `${journey.id}${label}: with the candidates, ${e}`));
      }
    }
  }
  return { journeys, candidates, schemas, copy, registry, errors };
}

/** Thrown by createEngine when a journey does not validate. */
export class JourneyValidationError extends Error {
  readonly errors: string[];

  constructor(errors: string[]) {
    super(`Journey validation failed:\n  ${errors.join('\n  ')}`);
    this.errors = errors;
  }
}

export interface Logger {
  warn(message: string): void;
  error(message: string, error?: unknown): void;
}

export interface EngineOptions extends Definitions {
  /** Postgres, where instances live. The engine creates its tables. */
  databaseUrl: string;
  /** Most connections this engine keeps to the database. Default 10. */
  poolSize?: number;
  /** The product default locale, used when no requested language is supported. Default "en". */
  defaultLocale?: string;
  /** The path the host serves the journey API under, such as "/atlas". Default "". */
  basePath?: string;
  /**
   * Turns sessions on: finds who a request comes from, or null without a valid session. See
   * "Sessions and access" in engines/README.md. Required, unless `open` is true.
   */
  identify?: Identify;
  /**
   * In place of `identify`, true lets anyone who can reach the API read and act on any instance, as
   * for a demo, or behind something else that decides who may. There is no default: a host chooses.
   */
  open?: boolean;
  /** With sessions on, who may read and act on an instance. Default: its own session, and its user in any session. */
  access?: AccessRule;
  /** With sessions on, whether a request may read the health dashboard. Default: none may. */
  healthAccess?: (req: IncomingMessage) => boolean | Promise<boolean>;
  /**
   * With sessions on, called once a step that signed its session in is saved, before it is
   * answered. Returns headers to add to the answer, such as the token that replaces the old one.
   */
  onSignIn?: OnSignIn;
  /** Receives one event per transition. Default: none kept. */
  analytics?: (event: AnalyticsEvent) => void;
  /** Analytics events from test runs, for the health dashboard's coverage. */
  coverage?: () => Iterable<unknown> | Promise<Iterable<unknown>>;
  /** How long a side effect or a provider may run. Default 10 000 ms. */
  invokeTimeoutMs?: number;
  /** The longest a fallback step pauses an instance's timer. Default 30 days. */
  fallbackPauseMaxMs?: number;
  /**
   * Whether to serve GET /journeys/{id}/definition and POST /journeys/{id}/states/{state}/preview,
   * which show how journeys work inside. Default false.
   */
  inspector?: boolean;
  /**
   * The journey files as read, for the journey editor, which edits them: see "Authoring" in
   * engines/README.md. Only with the inspector on. Default none.
   */
  journeySources?: SourceFile[];
  /** The copy files as read, in the order of `copy`, for the journey editor. Default none. */
  copySources?: SourceFile[];
  /** The oldest supported apps, as design-system/supported.json holds them, for the journey editor. Default null. */
  supportedApps?: unknown;
  /** Whether this process fires due timers and removes what is past its retention. With several processes on one database, one is enough. Default true. */
  sweepTimers?: boolean;
  /** How often due timers are looked for. Default 1000 ms. */
  timerPollMs?: number;
  /** How often instances past their journey's retention are looked for. Default one hour. */
  retentionPollMs?: number;
  /**
   * How long a session is kept after it started, signed in or ended, whichever is last, once no
   * instance belongs to it. Longer than a session can last, as one that is removed is forgotten.
   * Default for good.
   */
  sessionKeepMs?: number;
  /**
   * Whether to create the tables and store every journey version before serving. With several
   * processes, one can do it before the others start. Default true.
   */
  install?: boolean;
  /** Default: console. */
  logger?: Logger;
  /** For tests. Default Date.now. */
  clock?: () => number;
}

export interface AtlasEngine {
  /** Starts instances, applies events and reads them, without HTTP. */
  engine: Engine;
  journeys: Map<string, Journey>;
  /** The journey API, to mount in the host's HTTP server, or as Express or Connect middleware. */
  handler: JourneyHandler;
  /**
   * Stops the timer sweeper and ends every open change stream. Call it before closing the HTTP
   * server, which would otherwise wait for the streams, then call close once requests have ended.
   */
  stop(): Promise<void>;
  /** Stops, if not stopped yet, and closes the database connections. */
  close(): Promise<void>;
}

/** Validates the journeys, prepares the database, and returns the engine and its HTTP handler. */
/** A step an app cannot draw, even with every downgrade: the components it lacks after fitting. */
export interface Unreachable {
  journey: string;
  state: string;
  components: string[];
  /** Whether it is a step of the journey's candidate, not of its current version. */
  candidate: boolean;
}

/**
 * The steps of the compiled journeys that an app with these components, such as `Button@1`, would
 * get as a fallback, sorted by journey and state. Only journeys that list the channel are checked.
 * Hosts use it to keep a journey from reaching apps that cannot draw it; see "Fitting the view to
 * the app" in engines/README.md.
 */
export function unreachable(compiled: Compiled, channel: string, components: string[]): Unreachable[] {
  const app = parseAppComponents(components.join(',')) ?? new Map();
  const out: Unreachable[] = [];
  for (const journey of [...compiled.journeys.values(), ...compiled.candidates.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.version - b.version))) {
    if (!journey.channels.includes(channel)) continue;
    for (const name of Object.keys(journey.states).sort()) {
      const view = journey.states[name]!.view;
      if (!view) continue;
      const lacking = compiled.schemas.missing(compiled.schemas.fit(view, app), app);
      if (lacking.length) out.push({ journey: journey.id, state: name, components: lacking, candidate: journey === compiled.candidates.get(journey.id) });
    }
  }
  return out;
}

export async function createEngine(options: EngineOptions): Promise<AtlasEngine> {
  const logger = options.logger ?? console;
  if (!options.identify && !options.open) throw new Error('choose who may reach an instance: pass identify, which turns sessions on, or open: true to let anyone; see "Sessions and access" in engines/README.md');
  if (options.identify && options.open) throw new Error('pass either identify or open: true, not both');
  if (!options.identify && (options.access || options.healthAccess || options.onSignIn)) throw new Error('access, healthAccess and onSignIn need identify, which turns sessions on');
  const { journeys, candidates, schemas, copy, registry, errors } = compile(options, options);
  if (errors.length) throw new JourneyValidationError(errors);

  if (options.install ?? true) {
    const setup = new Store(options.databaseUrl, 1);
    try {
      await setup.migrate();
      for (const j of [...journeys.values(), ...candidates.values()]) {
        if (await setup.saveDefinition(j.id, j.version, JSON.stringify(j.raw))) {
          logger.warn(`${j.id} v${j.version} changed without a version bump; running instances now use the new definition`);
        }
      }
    } finally {
      await setup.close();
    }
  }

  const store = new Store(options.databaseUrl, options.poolSize ?? 10);
  const engine = new Engine({
    journeys,
    candidates,
    store,
    schemas,
    copy,
    registry,
    analytics: options.analytics ?? (() => {}),
    ...(options.clock ? { clock: options.clock } : {}),
    invokeTimeoutMs: options.invokeTimeoutMs ?? 10_000,
    ...(options.fallbackPauseMaxMs !== undefined ? { fallbackPauseMaxMs: options.fallbackPauseMaxMs } : {}),
    basePath: options.basePath ?? '',
    ...(options.access ? { access: options.access } : {}),
    onError: (error, what) => logger.error(what, error),
  });

  let sweeping = false;
  let retainAt = 0;
  const sweeper =
    (options.sweepTimers ?? true)
      ? setInterval(async () => {
          if (sweeping) return;
          sweeping = true;
          try {
            await engine.sweep();
            if (Date.now() >= retainAt) {
              retainAt = Date.now() + (options.retentionPollMs ?? 3_600_000);
              if (await engine.retain(options.sessionKeepMs)) retainAt = 0;
            }
          } catch (e) {
            logger.error('timer sweep failed', e);
          } finally {
            sweeping = false;
          }
        }, options.timerPollMs ?? 1000)
      : undefined;

  const changes = new Changes(options.databaseUrl);
  const authoring = new Authoring({
    journeys,
    schemas,
    registry,
    components: [...options.components] as Json[],
    catalogs: [...options.copy],
    defaultLocale: options.defaultLocale ?? 'en',
    journeySources: options.journeySources ?? [],
    copySources: options.copySources ?? [],
    supportedApps: (options.supportedApps ?? null) as Json | null,
  });
  const handler = createHandler(engine, {
    defaultLocale: options.defaultLocale ?? 'en',
    changes,
    inspector: options.inspector ?? false,
    authoring,
    ...(options.identify ? { identify: options.identify } : {}),
    ...(options.healthAccess ? { healthAccess: options.healthAccess } : {}),
    ...(options.onSignIn ? { onSignIn: options.onSignIn } : {}),
    ...(options.coverage ? { coverage: options.coverage } : {}),
  });

  const stop = async () => {
    clearInterval(sweeper);
    await changes.close();
  };
  return {
    engine,
    journeys,
    handler,
    stop,
    async close() {
      await stop();
      await store.close();
    },
  };
}
