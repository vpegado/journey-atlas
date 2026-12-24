# Journey inspector

[← Overview](Overview.md)

A feature plan, delivered in v0.8.0: a page in the [web renderer](../../renderers/node/README.md) where a designer, writer or engineer can look through a project's journeys, see every state as the web renderer draws it, and see the whole state machine as a flow chart. It is a first, read-only step towards the composer's channel previews in [Architecture](Architecture.md#authoring), and the "review copy in context in a rendered preview" practice in the [Operating model](Operating%20model.md).

## Goals

- **List journeys** with their record: tier, lifecycle, owners, channels, locales, version and health.
- **Show every state** of a journey, including states a person rarely reaches, such as `send-failed` or `abandoned`, without starting an instance and clicking through to them.
- **Preview a state** as the host's design system renders it, in each of the journey's locales, with example data in the context.
- **Show the flow** as a chart: states grouped by stage, transitions with their events, guards, side effects and error paths.
- **Stay generic.** Like the rest of the renderer, the inspector holds no journey-specific code and works in front of any of the three engines.

## Not in scope

- Editing journeys. The inspector reads; changes still go through the journey files and review. The composer is a later, separate piece.
- Previews for other channels (iOS, Android, email). The web renderer draws only web; the contract below leaves room for other channels' renderers to use the same endpoints.
- Running side effects, providers or timers in a preview.

## What the engine has to offer

The renderer reads journeys only through the engine's JSON API, and today that API is not enough. `GET /journeys/{id}` lists state names only, and a view can be seen only through a running instance in that state. Reading the journey files from disk in the renderer would break the rule that the renderer works in front of any engine, local or remote, and would duplicate copy resolution, which the engines own.

So the inspector needs two additions to the [shared contract](../../engines/README.md#contract), in all three engines, with conformance tests:

### `GET /journeys/{id}/definition`

The journey as the engine loaded it, as JSON: the record fields (`id`, `name`, `version`, `tier`, `lifecycle`, `persona`, `goal`, `trio`, `channels`, `locales`, `links`, `history`), `stages`, `context`, and `machine` with `initial`, `guards` and their descriptions, `anyState`, and every state with its `type`, `outcome`, `on`, `always`, `load`, `onLoadError` and `view`. Views are as written, with copy keys unresolved. Transitions are always in object form (`{ "target": … }`), so clients need not handle both forms.

It is the journey file normalised, not a new model, so it costs each engine little and needs no new validation.

### `POST /journeys/{id}/states/{state}/preview`

A representation of the state without an instance: `state`, `outcome`, `view` with copy resolved for `Accept-Language` and `Journey-Channel`, `context`, and `actions`. The optional body is the context to render with, `{}` without one. The client picks an example from the definition and sends it: the engine has no default example, because Elixir's JSON maps do not keep key order, so "the first example" would differ between engines.

- Nothing is saved, and no history, analytics event, side effect, provider or timer runs. A guard that fails with an error on a hand-written context counts as not holding.
- `actions` lists the state's events with `target` instead of `href`, and `guard` with `passes: true|false` from the guard run on the given context, so a client can show which actions a person would see. Guards only read, so running them is safe; one that reads the session gets none.
- A decision state answers `200` with `view: null`, its `always` entries, each with whether its guard passes, and `next`, the state an instance would rest in.
- An unknown state is `404 not-found`. A context with top-level keys the journey does not declare is `422 invalid-context`, as for starting an instance.
- No `ETag`: a preview has no version.

`POST` rather than `GET` because the context is a body. It is still safe and idempotent.

### Exposing them

Both endpoints show how a journey works inside: guard names, side effects and context shape. Each engine gets one option, `inspector`, `false` by default, and the hosts here read it from `INSPECTOR`, like the engines' other settings. When it is off, both answer `404 not-found`, as if they did not exist. The setting alone decides, in every environment, production included: there is no separate check for where the engine runs. Anyone who can reach an engine or renderer with it on can see the inspector, so a deployment that turns it on for support staff puts it behind its own access control. The contract is in [Inspector](../../engines/README.md#inspector) in engines/README.md.

### Example contexts

A preview with an empty context shows empty summaries and a confirmation that reads "{amount} sent to {client}". Journeys get an optional `examples` block, named contexts used only by previews. At load, each example may use only top-level keys the journey's `context` declares, the same rule as for an initial context:

```json
"examples": {
  "filled-in": {
    "client": { "name": "Acme AB", "email": "billing@acme.example" },
    "invoice": { "lines": [{ "description": "Design work", "amount": 12500 }], "amount": 12500, "dueDate": "2026-12-31" }
  },
  "empty": {}
}
```

The definition endpoint includes them, and the inspector offers them as a choice. An example with an undeclared key fails validation, like any other journey error. Checking values against the context schemas needs the engines to resolve those schemas, which none does yet; it can follow as its own change, for initial contexts and examples together. J-014 and J-015 get examples in the same change, J-015 with one for each BankID status so every branch of its decision states can be previewed.

A state can also have `examples` of its own, in the same form, for data only that state needs: each BankID failure on J-015's `failed` step, or a long invoice on J-014's `create-invoice`. Keying them by state in the journey's block would mix state names with example names, so they sit on the state instead. The inspector offers a state's examples before the journey's, and starts with the first of them; a state's example may not share a name with one of the journey's, so a name in the URL means one example. A state's example applies only to its state: a link to another state, or a click in the preview, takes the journey's first example there instead.

## The renderer's pages

The inspector is a renderer option, off by default:

```ts
createRenderer({ engine, designSystem, inspector: true });
```

Its pages are under `<basePath>/inspector/`, outside the engine's URL space, so they cannot clash with a link from the engine. Every page is server-rendered HTML styled by `renderer.css` and the `--atlas-*` properties, like the journey list; links and forms work without scripts.

| Path | Page |
| --- | --- |
| `/inspector/` | Every journey: id, name, tier, lifecycle, version, owners, and its health rating from `GET /health` |
| `/inspector/journeys/{id}` | The journey: its record, the flow chart, and a table of its states by stage |
| `/inspector/journeys/{id}/states/{state}` | One state: the preview, its transitions in and out, and its copy |
| `/inspector/journeys/{id}/states/{state}/frame` | The preview alone, as the document inside the state page's `<iframe>` |

Query parameters carry the choices, so every view can be linked to from a review comment or a ticket: `locale`, `example`, and `width` (`narrow`, `wide`).

### The workspace

The pages share one layout, like a component explorer such as Storybook, so people who build components feel at home in it:

- **Sidebar.** Every journey as a tree: its overview, then its states grouped by stage, each marked with its kind as in the flow chart, and the page shown highlighted. A search box finds journeys and states by name, with `/` as its shortcut.
- **Toolbar.** On a state page, the state's name and facts, the language, example and width, and a link to open the preview alone.
- **Canvas.** The preview fills the space under the toolbar, at phone width or the full width. A decision state shows its branches there instead.
- **Panel.** Under the canvas, tabs for the ways out, the ways in, the copy and the view's source. The tab chosen stays chosen while moving between states.

A small script, `workspace.js`, adds the search and the tabs. Without it, the sidebar lists everything and the panel's sections follow one another.

### The state page

- **Preview.** An `<iframe>` with the `/frame` page: the step drawn by the existing `stepSection`, with the host's style sheets and scripts, as a person would see it. The frame keeps the design system's styles away from the inspector's own, and lets the width switch show the step at phone and desktop sizes.
- **Actions in the preview** do not post to the engine. The frame loads a small `inspector.js` in place of `journey.js`: on the design system's action event, it moves the parent page to the state the action's transition targets. A designer can walk the journey through its views. Actions whose guard fails on the chosen example are marked in the ways-out table, and stay in the preview, so a writer sees every button's copy. Actions no person fired, such as a waiting step's check, are ignored.
- **Locale, example and width** in the toolbar above the preview.
- **Transitions out**, as a table: event, target, guard and its description, side effect, `onError`, `checkRequired`. Each target links to its state. On a step, the journey's `anyState` events and timers are listed once, below the table.
- **Transitions in**, the states and events that lead here, so a writer can see where a person comes from.
- **Copy**: every copy key the view uses, with its text in each locale side by side, and keys missing in a locale marked. This is the copy review the Operating model asks for.
- **Source**: the state's view as JSON, in its own tab.
- A decision state shows its `always` branches and which one the chosen example takes, in place of a preview.

### The flow chart

Drawn on the server as inline SVG, so it needs no script, prints, and can be tested by comparing markup.

- **Layout.** [`@dagrejs/dagre`](https://github.com/dagrejs/dagre), a small layered graph layout whose only dependency is its graph library, run in the renderer. It is pinned to an exact version, as is the graph library through it. Stages become clusters, in the order the journey lists them. Mermaid and ELK were considered: Mermaid lays out in the browser and pulls in far more than the renderer's htmx and idiomorph; ELK lays out better but is much larger. dagre is enough for journeys of tens of states, and the layout sits behind one function, so it can be swapped later.
- **Nodes.** A step is a box with its name and view component; the initial state has an entry arrow; a decision state is a diamond; a final state has a double border and its outcome. Each node links to its state page.
- **Edges.** Labelled with the event, and the guard in brackets, such as `send [invoiceIsComplete]`. An `onError` edge is dashed and in the critical colour, a decision's `always` edge is dotted, and an `invoke` is named in brackets under the edge's label.
- **`anyState`** transitions would draw an edge from every state, so they are left out of the chart and shown in its caption: "From any step: timeout (after P30D) → abandoned".
- **Accessibility.** The SVG has a title and description, and nodes are links reachable by keyboard. The states table on the same page holds everything the chart shows, as text, for screen readers.
- **Colours** come from `--atlas-*` properties, so the chart follows the host's theme.

## Later

- **Follow an instance.** `/inspector/journeys/{id}/instances/{iid}` draws the chart with the instance's current state marked and its path from `GET …/history` highlighted. The endpoints exist today, so this needs only the renderer. Useful for support.
- **Coverage.** Mark transitions on the chart that the conformance or path tests do not reach, from the `coverage` health metric.
- **Compare versions.** A journey's previous version side by side with the current one, once engines expose the versions they have stored.
- **Other channels.** Native renderers can draw the same preview endpoint, which is the composer's "preview in each channel" step.

## Delivery

Each step is one pull request that passes on its own. All are merged.

| # | Change | Scope | Areas |
| --- | --- | --- | --- |
| 1 | `examples` in journeys: validation of their keys in every engine, examples for J-014 and J-015, conformance tests for invalid examples | `feat(engines)` | `engines/*`, `journeys/`, `conformance/`, `engines/README.md` |
| 2 | `GET /journeys/{id}/definition` and `POST …/states/{state}/preview` behind `INSPECTOR`, in all three engines, with conformance tests for both, a decision state, an unknown state, an invalid context and the setting off | `feat(engines)` | `engines/*`, `hosts/*` config, `conformance/`, `engines/README.md` |
| 3 | `EngineClient.definition` and `.preview`; the `inspector` option; the journey list, journey and state pages with the transitions and copy tables, and the frame with `inspector.js` | `feat(renderer)` | `renderers/node/` |
| 4 | The flow chart with dagre | `feat(renderer)` | `renderers/node/` |
| 5 | Turn it on in `hosts/web` in development, and document it in both READMEs | `feat(hosts)` | `hosts/web`, `renderers/node/README.md` |

The steps were merged as #4, #7, #9, #11 and #13. Two changes followed from the decisions below: examples per state (#15) and the workspace layout (#16).

Steps 1 and 2 add to the contract without changing anything that exists, so they are not breaking. Steps 3 and 4 can be built against the fake engine in `renderers/node/test/fixture.ts` while step 2 is in review.

### Tests

- **Conformance**: the definition of a conformance journey equals the expected JSON on every engine; a preview resolves copy by locale and channel, lists guard results, writes no analytics event, and runs no provider. The runner restarts the engine without `INSPECTOR` and checks that both endpoints are gone.
- **Renderer**: the pages against the fake engine; the chart for a fixture journey, as SVG markup; that the frame never posts; that `inspector: false` answers 404 under `/inspector/`.
- **Host**: `hosts/web` serves the inspector for J-014 and J-015 against the Node engine.

## Decisions

- **Examples per state.** States can have their own examples, beside the journey's. See [Example contexts](#example-contexts).
- **Exposure in production.** `INSPECTOR` decides whether the inspector is on, in production as anywhere else; it stays off by default. See [Exposing them](#exposing-them).
