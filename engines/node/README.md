# Node engine

`@journey-atlas/engine`: the journey runtime as a library for Node 24 or later. A host project provides everything that is particular to it: the journeys, its design system's component schemas, its copy, the guards, side effects and context data providers the journeys name, and a Postgres database. The library validates the journeys, runs them, and returns a request handler that the host mounts in its own HTTP server. The engine follows the [contract](../README.md#contract) shared by all three engines.

XState v5 is the interpreter. Each journey compiles to an XState machine with named guards. The engine restores an instance's snapshot from Postgres, asks the machine with `can()` which actions are available and whether an event may happen, and fires timers with XState's pure `transition()` function. After an event's side effect has run, the engine goes to the transition's `target` or `onError` itself, so its guard is checked once, before the side effect.

This repository's own host, which serves J-014 to J-019 with the design system in this repository, is in [`hosts/node`](../../hosts/node/).

## Using it in a project

```sh
npm install @journey-atlas/engine
```

```ts
import { createServer } from 'node:http';
import { createEngine, ndjsonSink, readCopyFiles, readJourneyDirs, readJsonDir } from '@journey-atlas/engine';
import type { Guard, Provider, Service } from '@journey-atlas/engine';

const guards: Record<string, Guard> = {
  hasFunds: (ctx) => Number((ctx.account as { balance?: number })?.balance) > 0,
};
const services: Record<string, Service> = {
  'payments.send': async (ctx, signal) => {
    const res = await fetch('https://payments.internal/send', { method: 'POST', body: JSON.stringify(ctx.payment), signal });
    if (!res.ok) throw new Error(`payments answered ${res.status}`);
    return { payment: { status: 'sent' } };
  },
};
const providers: Record<string, Provider> = {
  'accounts.balance': async (ctx, signal) => {
    const res = await fetch(`https://accounts.internal/${ctx.accountId}`, { signal });
    if (!res.ok) throw new Error(`accounts answered ${res.status}`);
    return { account: await res.json() };
  },
};

const atlas = await createEngine({
  journeys: readJourneyDirs(['journeys']),       // or definitions from a database, a CMS or a package
  components: readJsonDir('design-system/schemas'), // your design system's component schemas
  copy: readCopyFiles(['copy/en.json', 'copy/sv.json']),
  guards,
  services,
  providers,
  databaseUrl: process.env.DATABASE_URL!,
  basePath: '/journeys-api',
  identify: (request) => sessionOf(request),     // who asks: { session, user }, or null; see Sessions and access
  analytics: ndjsonSink('analytics.ndjson'),
});

const server = createServer((req, res) => void atlas.handler(req, res));
server.listen(3000);
```

With Express, Connect or anything else that takes `(req, res, next)` middleware, mount the handler directly: `app.use(atlas.handler)` or `app.use('/journeys-api', atlas.handler)`. It serves the journey API under `basePath` and passes every other path to `next`. Whether or not the host has already stripped the base path from the URL, the links in its answers start with `basePath`.

To shut down, call `atlas.stop()` first, which stops the timer sweeper and ends open change streams, so the HTTP server can close. Call `atlas.close()` once requests have ended: it closes the database connections.

### What the host provides

| Option | What it is |
| --- | --- |
| `journeys` | Journey definitions, as their JSON files hold them, or as `{ source, definition }`, where `source` prefixes the definition's validation errors. `readJourneyDirs(dirs)` reads every `*.json` in the folders |
| `candidates` | Candidate versions of those journeys, at most one of each, which get the share of new instances you give them with `engine.release`. Default none. See [Gradual release](../README.md#gradual-release) |
| `components` | The component schemas of your design system, as JSON objects in the format of [`schemas/component.schema.json`](../../schemas/component.schema.json). Views are validated against these and nothing else, so the engine knows no component of its own. `readJsonDir(dir)` reads a folder of them |
| `copy` | Copy catalogs, merged in order. See [Copy](../README.md#copy). `readCopyFiles(files)` reads them |
| `guards` | `(context, session) => boolean`, by the names journeys use in `guard`. `session` is who acts or reads, or null |
| `services` | Side effects, by the names transitions use in `invoke`. See [Calling other services](../README.md#calling-other-services) |
| `providers` | Context data providers, by the names states use in `load`. See [Loading data on entering a state](../README.md#loading-data-on-entering-a-state) |
| `databaseUrl` | Postgres, where instances live. The engine creates its tables |

A journey that names a guard, side effect, provider or component the host has not provided fails validation, and `createEngine` rejects with a `JourneyValidationError` listing every error. `compile(definitions)` runs the same checks without a database, for CI.

### Other options

| Option | Default | Meaning |
| --- | --- | --- |
| `basePath` | `""` | The path the API is served under |
| `defaultLocale` | `"en"` | Used when no requested language is supported |
| `identify` | none | Required, unless `open` is true. `(request) => { session, user } \| null`, or a promise of it: turns sessions on, so people reach only their own instances. See [Sessions and access](../README.md#sessions-and-access) |
| `open` | `false` | `true` in place of `identify`: anyone who can reach the API may use any instance. The engine does not start without one of the two |
| `access` | own instances | With sessions on, `({ action, caller, instance }) => boolean`: who may read and act on an instance |
| `healthAccess` | none | With sessions on, `(request) => boolean`: who may read `/health` |
| `onSignIn` | none | With sessions on, `(request, session) => headers`, or a promise of them: called once a step that signed its session in is saved. The headers go with the answer, such as the token that replaces the old one |
| `analytics` | none kept | Receives one event per transition. `ndjsonSink(file)` appends them to a file, or to stdout for `"-"` |
| `coverage` | none | Returns analytics events from test runs, for the health dashboard. `() => readNdjson(files)` reads them from files |
| `inspector` | `false` | Whether to serve the inspector's and the journey editor's endpoints, which show how journeys work inside; see [Inspector](../README.md#inspector) |
| `journeySources`, `copySources` | none | The journey and copy files as read, `{ path, text }`, for the journey editor; see [Authoring](../README.md#authoring) |
| `supportedApps` | `null` | The oldest supported apps, for the journey editor |
| `invokeTimeoutMs` | `10000` | How long a side effect or a provider may run |
| `sweepTimers` | `true` | Whether this process fires due timers. With several processes on one database, one is enough |
| `timerPollMs` | `1000` | How often due timers are looked for |
| `install` | `true` | Whether to create the tables and store every journey version before serving. With several processes, one can do it first and the rest can skip it |
| `poolSize` | `10` | Most database connections |
| `logger` | `console` | `{ warn(message), error(message, error) }` |

`atlas.engine` starts instances, applies events and reads them without HTTP: `start`, `fire`, `get`, `history` and `representation`. These do not check access; `openSession` and `authorize` do what the handler does with a caller, and return the session to pass to `fire`. `signIn` and `signOut` sign a session in and out: see [Sessions and access](../README.md#sessions-and-access).

## Processes

Several processes can serve one database. The [Node host](../../hosts/node/) runs one worker per CPU with `node:cluster`, and exactly one of them sweeps timers. Two processes can handle events for the same instance at once, so an event runs in a transaction that first locks the instance's row (`SELECT … FOR UPDATE`) and holds it until the transition is saved, side effect and providers included. An event on the same instance in another process waits for the lock, then runs on the saved version, as if the two had queued: a client that sent an outdated `If-Match` gets 412, and a side effect is never called twice for one event. Within a process, events on one instance also queue before they take a connection, so they do not hold several of the pool's connections while they wait.

## Developing it

```sh
npm install
npm run typecheck   # tsc, strict
npm test            # unit tests, and the engine against a fixture design system on the local Postgres
npm run build       # dist/, which is what the package ships; npm pack builds it too
```

Written in TypeScript with only erasable syntax (no enums, namespaces or parameter properties), which `erasableSyntaxOnly` in `tsconfig.json` enforces. The package's `source` export condition points at `src/index.ts`, so a project in this repository runs it without a build with `node --conditions=source`. A project that installs the package gets `dist/`, compiled JavaScript with type declarations. The runtime dependencies are `xstate` and `pg`. `npm test` needs the local Postgres (`engines/postgres.sh start`), or a server in `DATABASE_URL`: the tests create throwaway databases on it. [`test/fixture.ts`](test/fixture.ts) is a small host of the tests' own, with a three-component design system that is not this repository's.

| File | Role |
| --- | --- |
| `src/index.ts` | The public API: `createEngine`, `compile` and the types a host uses |
| `src/files.ts` | Helpers for hosts that keep journeys, schemas, copy and analytics in files |
| `src/types.ts` | Types shared across the engine |
| `src/journeys.ts` | Compiles and validates a journey, and builds its XState machine |
| `src/schemas.ts` | Validates views against the host's component schemas |
| `src/copy.ts`, `src/icu.ts` | Copy catalog, locale negotiation, ICU message subset |
| `src/engine.ts` | Transition rules, providers, timers, representation, analytics |
| `src/store.ts` | Postgres tables shared by all engines, and the instance lock |
| `src/changes.ts` | Change streams: listens for transitions saved by any engine process |
| `src/http.ts` | The journey API as a mountable handler |
| `src/health.ts` | The health dashboard |

**Not yet:** Restate. Version one keeps state in Postgres, so idle journeys cost only storage already. Restate's XState integration can replace `store.ts`, the locks and the timer sweeper when durable retries are needed.
