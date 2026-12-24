# Node host

This repository's own project on the [Node engine library](../../engines/node/): it serves the journeys in [`journeys/`](../../journeys/) with the design system's component schemas in [`schemas/components/`](../../schemas/components/), the copy in [`copy/`](../../copy/), and the guards, side effects and providers for this repository's journeys. It is also an example of a host: a project of your own would replace each of these with its own.

| File | Role |
| --- | --- |
| `src/config.ts` | Reads the [environment variables](../../engines/README.md#configuration) shared by every engine in this repository |
| `src/handlers.ts` | Guards, side effects and providers for this repository's journeys, as [engines/README.md](../../engines/README.md#guards-and-side-effects-for-j-014) describes them |
| `src/main.ts` | Loads the files, serves the API with `node:http` on one worker process per CPU, and replaces any worker that dies |

```sh
(cd ../../engines/node && npm install)   # the engine's own dependencies
npm install         # links the engine from engines/node
npm start           # http://localhost:4001
npm run dev         # one process, restarting when the engine, the host, journeys, schemas or copy change
npm run validate    # check journeys, schemas, copy and release order, as CI would
npm run typecheck
npm test            # the repository's journeys compile
```

`WORKERS` sets how many processes serve requests, one per CPU by default. They share the port. The primary process creates the tables and stores the journey versions before it starts them, and exactly one worker sweeps timers. `WORKERS=1` runs everything in one process, as `npm run dev` does.

The engine is linked from `engines/node` and runs from its TypeScript source, through the package's `source` export condition, so there is nothing to build.

People reach only their own journeys: the host issues [session tokens](../../engines/README.md#tokens), which the renderers carry. To try the API by hand without them, set `SESSIONS=open`.
