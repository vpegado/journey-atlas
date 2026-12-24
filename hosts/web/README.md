# Web host

This repository's web front end on the [web renderer library](../../renderers/node/): it serves journeys from one engine with the [design system](../../design-system/README.md) in [`design-system/web`](../../design-system/web/). It is also an example of a host: a project of your own would give the renderer its own design system instead.

| File | Role |
| --- | --- |
| [`src/main.ts`](src/main.ts) | The design system as the renderer uses it: its mapping, its built `ds.js` and `tokens.css`, and the `ds-action` event its components fire. Starts the renderer on `PORT` in front of `ENGINE_URL`, with the journey inspector when `INSPECTOR=true`, and its editor when `EDITOR=true` too |
| [`public/atlas-theme.css`](public/atlas-theme.css) | Sets the renderer's `--atlas-*` page style from the design system's tokens |
| [`test/e2e.test.ts`](test/e2e.test.ts) | J-014 and J-015 end to end, sessions, signing in with J-015 and out again, and every state of J-014 to J-019 in the inspector, against the Node engine on a throwaway database, and every state of both in the inspector |

Needs Node 24 (see [`mise.toml`](../../mise.toml)) and a running engine.

```sh
(cd ../../design-system/web && npm install && npm run build)
(cd ../../renderers/node && npm install)   # the renderer's own dependencies
npm install         # links the renderer from renderers/node
ENGINE_URL=http://localhost:4001 PORT=4000 npm start   # then open http://localhost:4000
npm run dev         # the same with the inspector, restarting when the renderer's code or the design system mapping changes
npm run typecheck
npm test            # end to end against the Node engine; needs it installed (hosts/node) and Postgres
```

| Variable | Default | Meaning |
| --- | --- | --- |
| `ENGINE_URL` | `http://localhost:4001` | The engine's JSON API; the Node engine's default port |
| `PORT` | `4000` | The renderer's port |
| `COOKIE_SECURE` | `true` | `false` lets the [session's cookie](../../renderers/node/README.md#sessions) be set over plain HTTP, which Safari needs on `http://localhost`. For development only |
| `INSPECTOR` | `false` | `true` serves the [journey inspector](../../renderers/node/README.md#journey-inspector) under `/inspector/`. `npm run dev` sets it |
| `EDITOR` | `false` | With `INSPECTOR=true`, `true` offers the [journey editor](../../renderers/node/README.md#journey-editor) in the inspector. `npm run dev` sets it |

## Sessions

The renderer has [`sessions`](../../renderers/node/README.md#sessions) on, with [J-015](../../journeys/J-015.md) to sign in. In front of an engine host with `SESSIONS=tokens`, each browser reaches only its own journeys: open a journey's address in another browser, and it asks you to sign in. In front of one with `SESSIONS=open`, nothing changes.

## Journey inspector

The inspector shows every journey: its flow chart, and each state as the design system draws it, with the journey's examples, in every language, at phone or desktop width. It never starts an instance. `npm run dev` turns it on here and in the Node engine's `npm run dev`, so with both running, open <http://localhost:4000/inspector/>.

With `EDITOR=true` as well, which `npm run dev` also sets, a journey's page has an **Edit** link and the list a **New journey** link: you change a journey in the browser and download the changed journey file, and the copy catalog when its text changed, to put in place of the files here by hand. Nothing on the server changes. Before opening a pull request, run the hosts' validation and, when what the engines draw changed, write the renderer fixtures again, as the download says.

It needs the engine's inspector too, which is off unless the engine has `INSPECTOR=true`; without it the inspector's pages say so. Both stay off by default because they show how a journey works inside, its guards and side effects included. The variable alone decides, in production as anywhere else: where it is on, anyone who can reach the renderer can open the inspector, so put it behind your own access control when only some people should.

For development, run the Node engine with `npm run dev` too, so both restart on their own, and the inspector is on in both: the engine when a journey, schema or copy file changes, and the renderer when its code or [`mapping.ts`](../../design-system/web/src/mapping.ts) changes. The engine's dev script watches the default `journeys`, `schemas` and `copy` folders, not other `JOURNEY_DIRS` or `COPY_FILES`. The renderer serves `ds.js` and `tokens.css` from the design system's `dist/` on each request, so after changing a component or a token, run `npm run build` in `design-system/web` and reload the page.

The end-to-end test makes its database on the local Postgres (`engines/postgres.sh`), or, with `POSTGRES_URL=postgres://user@host:port`, on that server with `psql`, as CI does.
