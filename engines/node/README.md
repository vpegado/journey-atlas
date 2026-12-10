# Node engine

The default stack from [Architecture](../../docs/design/Architecture.md#runtime-engine): XState v5 is the interpreter. Each journey compiles to an XState machine with named guards. The engine restores an instance's snapshot from Postgres, asks the machine which actions are available with `can()`, and applies events with XState's pure `transition()` function. A transition that invokes a side effect also gets an internal `<event>:error` transition to its `onError` state.

```sh
npm install
npm start           # http://localhost:4001
npm run dev         # the same, restarting when the code, journeys, schemas or copy change
npm run validate    # check journeys, schemas and copy, as CI would
npm run typecheck   # tsc, strict
npm test            # unit tests
```

## Processes

`npm start` runs one worker process per CPU with `node:cluster`; they share the port, and the primary process replaces any that dies. `WORKERS` sets how many, and `WORKERS=1` runs everything in one process, as `npm run dev` does. Exactly one worker runs the timer sweeper.

The workers share one database, so two of them can handle events for the same instance at once. An event therefore runs in a transaction that first locks the instance's row (`SELECT … FOR UPDATE`) and holds it until the transition is saved, side effect included. An event on the same instance in another process waits for the lock, then runs on the saved version, as if the two had queued: a client that sent an outdated `If-Match` gets 412, and a side effect is never called twice for one event. Within a process, events on one instance also queue before they take a connection, so they do not hold several of the pool's connections while they wait. Each worker has a pool of up to 10 connections.

Written in TypeScript that Node runs directly by stripping the types, so there is no build step. The code therefore sticks to erasable syntax (no enums, namespaces or parameter properties), which `erasableSyntaxOnly` in `tsconfig.json` enforces, and `tsc --noEmit` only checks types. Requires Node 24 or later. The runtime dependencies are `xstate` and `pg`. `npm test` also needs the local Postgres: the test of two processes creates a throwaway database on it.

| File | Role |
| --- | --- |
| `src/types.ts` | Types shared across the engine |
| `src/journeys.ts` | Compiles and validates a journey, and builds its XState machine |
| `src/schemas.ts` | Validates views against the component schemas |
| `src/copy.ts`, `src/icu.ts` | Copy catalog, locale negotiation, ICU message subset |
| `src/engine.ts` | Transition rules, timers, representation, analytics |
| `src/registry.ts` | Guards and side effects that journeys name |
| `src/store.ts` | Postgres tables shared by all engines, and the instance lock |
| `src/changes.ts` | Change streams: listens for transitions saved by any engine process |
| `src/http.ts`, `src/main.ts` | Journey API, startup and the worker processes |

**Not yet:** Restate. Version one keeps state in Postgres, so idle journeys cost only storage already. Restate's XState integration can replace `store.ts`, the locks and the timer sweeper when durable retries are needed.
