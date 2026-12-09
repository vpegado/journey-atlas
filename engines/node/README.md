# Node engine

The default stack from [Architecture](../../docs/design/Architecture.md#runtime-engine): XState v5 is the interpreter. Each journey compiles to an XState machine with named guards. The engine restores an instance's snapshot from SQLite, asks the machine which actions are available with `can()`, and applies events with XState's pure `transition()` function. A transition that invokes a side effect also gets an internal `<event>:error` transition to its `onError` state.

```sh
npm install
npm start           # http://localhost:4001
npm run validate    # check journeys, schemas and copy, as CI would
npm test            # unit tests
```

Requires Node 24 or later for the built-in `node:sqlite`. The only dependency is `xstate`.

| File | Role |
| --- | --- |
| `src/journeys.js` | Compiles and validates a journey, and builds its XState machine |
| `src/schemas.js` | Validates views against the component schemas |
| `src/copy.js`, `src/icu.js` | Copy catalog, locale negotiation, ICU message subset |
| `src/engine.js` | Transition rules, timers, representation, analytics |
| `src/registry.js` | Guards and side effects that journeys name |
| `src/store.js` | SQLite tables shared by all engines |
| `src/http.js`, `src/main.js` | Journey API and startup |

**Not yet:** Restate. Version one keeps state in SQLite, so idle journeys cost only storage already. Restate's XState integration can replace `store.js`, the lock and the timer sweeper when durable retries are needed.
