# Node engine

The default stack from [Architecture](../../docs/design/Architecture.md#runtime-engine): XState v5 is the interpreter. Each journey compiles to an XState machine with named guards. The engine restores an instance's snapshot from SQLite, asks the machine which actions are available with `can()`, and applies events with XState's pure `transition()` function. A transition that invokes a side effect also gets an internal `<event>:error` transition to its `onError` state.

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

The workers share one SQLite database, so two of them can handle events for the same instance at once. Each save checks the instance's version, as before. When another process saved first, a client that sent `If-Match` gets 412; otherwise the event is tried again on the new version, as if the two had queued, for up to 30 seconds. An event that calls a side effect first takes a lease on the instance, in a `leases` table that only this engine has. While the lease is held, other processes' saves to that instance wait, so a side effect is never called twice for one event. A lease lapses after a minute in case its process dies.

Written in TypeScript that Node runs directly by stripping the types, so there is no build step. The code therefore sticks to erasable syntax (no enums, namespaces or parameter properties), which `erasableSyntaxOnly` in `tsconfig.json` enforces, and `tsc --noEmit` only checks types. Requires Node 24 or later, also for the built-in `node:sqlite`. The only runtime dependency is `xstate`.

| File | Role |
| --- | --- |
| `src/types.ts` | Types shared across the engine |
| `src/journeys.ts` | Compiles and validates a journey, and builds its XState machine |
| `src/schemas.ts` | Validates views against the component schemas |
| `src/copy.ts`, `src/icu.ts` | Copy catalog, locale negotiation, ICU message subset |
| `src/engine.ts` | Transition rules, timers, representation, analytics |
| `src/registry.ts` | Guards and side effects that journeys name |
| `src/store.ts` | SQLite tables shared by all engines |
| `src/http.ts`, `src/main.ts` | Journey API, startup and the worker processes |

**Not yet:** Restate. Version one keeps state in SQLite, so idle journeys cost only storage already. Restate's XState integration can replace `store.ts`, the locks, the leases and the timer sweeper when durable retries are needed.
