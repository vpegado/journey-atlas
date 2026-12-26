# Runtime engines

Three independent implementations of the journey runtime described in [Architecture](../docs/design/Architecture.md#runtime-engine), one per stack. Each one loads the same journey files, component schemas and copy catalog, and serves the same journey API. The [conformance suite](../conformance/) checks that they behave the same.

| Engine | Interpreter | HTTP | Instance state | Default port |
| --- | --- | --- | --- | --- |
| [Node](node/) | XState v5, driven through its pure `transition` function, in TypeScript | A handler for `node:http` or Express-style middleware | Postgres (`pg`) | 4001 |
| [Elixir](elixir/) | Own interpreter, one `gen_statem` process per instance | A Plug; [`hosts/elixir`](../hosts/elixir/) serves it with Bandit | Postgres (Postgrex) | 4002 |
| [Java](java/) | Own interpreter in Spring Boot | Spring Web MVC, through a Spring Boot auto-configuration | Postgres (JDBC) | 4003 |

Each engine is a library that other projects install: an npm package, a Mix dependency or a Maven artifact. Each project provides its own journeys, design system, copy, guards, side effects and context data providers, and serves the engine's API in its own HTTP server: see each engine's README. This repository's journeys run on each engine through a small project of the same kind in [`hosts/`](../hosts/): [`hosts/node`](../hosts/node/), [`hosts/elixir`](../hosts/elixir/) and [`hosts/java`](../hosts/java/).

Journey state lives in a plain database, as Architecture.md describes for version one: Postgres, with the same tables in every engine. Several engine processes can share one database. Timers are durable: each instance stores its next deadline, and a sweeper fires due timers, including after a restart. Restate, Temporal or Oban can replace the store and the sweeper later without changing the API.

Toolchains are pinned in the repository's [`mise.toml`](../mise.toml). Run `mise install` once, then `engines/postgres.sh start`, then see each host's README. The script runs a local Postgres 18 from `engines/.postgres`, on port 5432 and through a Unix socket file in the same folder, with user `atlas` and no password, and creates one database per engine: `atlas_node`, `atlas_elixir` and `atlas_java`. It installs Postgres through mise itself, but keeps it off the `PATH`, because the package also carries tools such as `openssl`. `engines/postgres.sh psql atlas_node` opens a shell on a database, and `engines/postgres.sh stop` stops it. A commit waits until the disk has stored it, which takes about 5 ms on some laptop disks, so one instance's events cannot go faster than that. To check an engine against the contract, run `conformance/run.sh node`, `elixir` or `java`. To compare their speed and memory, run `node bench/bench.mjs`; see the [benchmark](../bench/README.md).

[`journeys/J-014.json`](../journeys/J-014.json) is the annotated journey from [Reference](../docs/design/Reference.md), with two additions that make it runnable. A `MoneyField` on Create invoice sets `invoice.amount`, which the `invoiceIsComplete` guard and the sent message need but nothing in the original set. The sent message also names its arguments' context paths.

## Configuration

The three hosts in [`hosts/`](../hosts/) read the same environment variables. Paths are relative to the repository root unless absolute. The engines themselves read none: a host passes them options.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | per engine | HTTP port |
| `JOURNEY_DIRS` | `journeys` | Colon-separated folders of journey files (`*.json`) |
| `CANDIDATE_DIRS` | none | Colon-separated folders of candidate versions of those journeys, for [gradual release](#gradual-release) |
| `COPY_FILES` | `copy/catalog.json` | Colon-separated copy catalog files, merged in order |
| `SCHEMA_DIR` | `schemas/components` | Folder of component schemas |
| `DATABASE_URL` | `postgres://atlas@localhost/atlas_<engine>?host=<repository>/engines/.postgres` | Postgres database. The engine creates its tables. As in libpq, a `host` parameter that starts with `/` is the folder of a Unix socket file, which replaces the host: cheaper than TCP on the same machine. `postgres://atlas@localhost:5432/atlas_<engine>` connects over TCP |
| `ANALYTICS_LOG` | `hosts/<engine>/data/analytics.ndjson` | Analytics events, one JSON object per line; `-` for stdout |
| `TIMER_POLL_MS` | `1000` | How often the timer sweeper looks for due deadlines |
| `INVOKE_TIMEOUT_MS` | `10000` | How long a side effect or a provider may run. One that has not answered by then has failed |
| `FALLBACK_PAUSE_MAX_MS` | `2592000000` (30 days) | The longest a [fallback step](#fallback-steps) pauses an instance's timer |
| `RETENTION_POLL_MS` | `3600000` (1 hour) | How often instances past their journey's [retention](#retention) are looked for |
| `SESSION_KEEP_MS` | `0` | How long a session no instance belongs to is kept, longer than a session can be used; `0` for good. See [Retention](#retention) |
| `DEFAULT_LOCALE` | `en` | Product default locale, used when no requested language is supported |
| `COVERAGE_FILES` | `conformance/coverage.ndjson` | Colon-separated analytics logs from test runs, for the health dashboard's coverage. Missing files are skipped |
| `INSPECTOR` | `false` | `true` serves the [inspector](#inspector)'s and the [journey editor](#authoring)'s endpoints |
| `SESSIONS` | `tokens` | Who may reach an instance: `tokens`, sessions with [tokens](#tokens) the host issues; `gateway`, sessions a gateway in front of the host vouches for; or `open`, anyone who has its id, for trying journeys out. See [Sessions and access](#sessions-and-access) |
| `SESSION_TTL_MS` | 24 hours | With `SESSIONS=tokens`, how long a token lasts |
| `SESSION_SECRET` | none | With `SESSIONS=gateway`, the secret the gateway signs the `Journey-Session` header with |
| `SUPPORTED_APPS` | `design-system/supported.json` | The oldest supported apps, for the hosts' validation only: a journey step they would get as a [fallback](#fallback-steps) fails it, unless the file accepts it. See [Release order](../design-system/README.md#release-order) |

## Contract

### Loading and validation

At startup an engine loads every journey and validates it. Any error stops the engine, so the same checks can run in CI. A journey fails validation when:

- `id`, `version`, `locales` or `machine.initial` are missing, or the initial state does not exist.
- A `path` is not lower-case letters and digits in words joined by single hyphens, is `journeys`, `inspector` or `assets`, which the web renderer serves other things under, or is another journey's path or id. See [Paths and stages](#paths-and-stages).
- `stages`, when present, is not a list of stages each with an `id` and a list of `states`, two stages have the same id, a stage names a state the journey does not have, or a state is in two stages.
- A transition, `onError` or `anyState` target names an unknown state, or a transition's `checkRequired` is not `true` or `false`.
- A guard is not declared in `machine.guards`, or the engine has no implementation for it.
- An `invoke` names a side effect the engine does not implement.
- A `load` is not a provider name or a non-empty list of them, or names a provider the engine does not implement. A decision state has `load`. An `onLoadError` names an unknown state, is on a state without `load`, or names a decision state, a call state or a state with a `load` of its own.
- A non-final state has no transitions and no `call` (a dead end), a final state has transitions, or a state cannot be reached from the initial state.
- A `then` is on a state that is not final, names a journey that is not loaded, or maps from a path whose first key is not in this journey's `context`, or to one whose first key is not in the next journey's. A draft in the [journey editor](#authoring) may go on to a loaded journey or to itself.
- A call state (one with `call`) also has `on`, `always`, a `view`, a `title`, `load`, `onLoadError` or a `type`, or is the initial state. A call names a journey that is not loaded, or one with a final state that has no `outcome`; has no target for an outcome the journey can end in; or maps to or from a path whose first key the journey it belongs to does not declare. Its `onError` is missing, or names an unknown state, a decision state, a call state or a state with a `load` of its own. See [Calling another journey](#calling-another-journey).
- A decision state (one with `always`) also has `on`, a `view`, a `title` or `type: "final"`, is the initial state, has an entry with `invoke`, or has a guard on its last entry. Decision states that lead to each other through `always` in a loop also fail.
- A view uses an unknown component or a major version that is not kept, lacks a required prop, has an unknown prop, a prop of the wrong type, a nested component of the wrong kind, or children that are not allowed or too few.
- A button's `action` is not a transition of its state.
- A stage's `enter` does not name an event that some state, or `anyState`, has, or its `values` is not an object.
- A state's `title` is not a copy key with optional `args`, as a text prop is. See [Paths and stages](#paths-and-stages).
- A copy key is missing from the catalog, or, for `golden` and `core` journeys, is missing in any of the journey's locales.
- `examples`, of the journey or of a state, when present, is not an object of named contexts, or an example is not an object or has a top-level key the journey's `context` does not declare.
- `startContext`, when present, is not a list of context paths, or names a path whose first key the journey's `context` does not declare. See [Starting context](#starting-context).
- `retention`, when present, does not say what happens to both `finished` and `abandoned` instances, has an `after` or a `keepAtLeast.for` that is not a duration above zero, a `do` other than `delete` and `redact`, `redact` without `data`, a `keepAtLeast` without a `reason`, longer than `after`, or on `abandoned`. See [Retention](#retention) and [Erasure](#erasure).
- A `golden` journey has no `data` or no `retention`. `"data": {}` says that nothing is about a person. Only the loaded files are checked, so instances on an older version run on.
- A candidate is for a journey that is not loaded, has a version that is not above the current one's or another `path`, or does not fit the journeys it leads to or those that lead to it. It must pass everything else in this list too. See [Gradual release](#gradual-release).
- A state's example has the same name as one of the journey's.
- An `anyState` timer's `after` is not an ISO 8601 duration made of weeks, days, hours, minutes and seconds, or its `pausesOnFallback` is not `true` or `false`.
- A `health` block, when present, names a dimension other than the five below, a metric that is not in the catalogue or that measures another dimension, has thresholds that are not numbers or are in the wrong order for the metric's direction, or leaves out a dimension.

**Component versions.** The engine keeps every major version of a component it is given: the design system's current schema, such as `Form.json` at 4.0.0, and each previous major version kept beside it, such as `Form@3.json` at 3.2.0, for apps that lag behind. A view's `Form@3` is checked against version 3, and its copy resolved by version 3's props; `Form`, with no version, means the latest kept. Two schemas of a component with the same major version stop the engine. File names do not matter to the engine, only each schema's `component` and `version`.

A major version may say how its props become the version before, in `downgrade`: `to`, the major before; `rename`, from its prop names to the old ones; `drop`, props the old version does not have; and `values`, enum values mapped to ones the old version takes. Or `{ "none": "<why>" }` when it cannot be done. The engine refuses at startup a downgrade whose `to` is not the major before, that names a prop the version does not have or an enum value the prop does not take, or that drops an action, a `bind` or a required text prop, since those change what the person sees or does. See [Fitting the view to the app](#fitting-the-view-to-the-app).

Every journey version an engine loads is also stored in the database. An instance runs on the version it started on for its whole life, even after the file moves to a newer version.

### Gradual release

A new version of a journey applies to every new instance as soon as its file replaces the old one. To try it on a share of people first, a host loads it as a *candidate* beside the current version, at most one for each journey: `candidates` in Node, `:candidates` in Elixir, `candidates()` in Java, and the files in `CANDIDATE_DIRS` for the hosts here. It is a whole journey file, with the same `id` and `path` and a higher `version`, and is validated as strictly as the current one, also against the oldest supported apps.

A candidate gets no new instances until the host's own code gives it a share. There is no endpoint for it: who may do it is the host's to decide.

| Engine | Change the share | See the candidates |
| --- | --- | --- |
| Node | `await atlas.engine.release('J-014', { share: 5, by: 'kim', reason: 'First try' })` | `await atlas.engine.releases()` |
| Elixir | `JourneyAtlas.Engine.release("J-014", share: 5, by: "kim", reason: "First try")` | `JourneyAtlas.Engine.releases()` |
| Java | `atlas.release("J-014", 5, "kim", "First try")` | `atlas.releases()` |

- **The share** is a percentage from 0 to 100, with at most two decimals. It is kept in the database, so a change applies at once in every engine process. `by` and `reason` are required, and every change is kept with its time: `{ "journey", "current", "candidate", "share", "changes": [ { "share", "by", "reason", "at" } ] }`, the latest first.
- **Stopping** a candidate is giving it the share 0. Only new instances are affected: those already on it run on, also once its file is gone.
- **Who gets it.** The same person gets the same version every time while the share stays, in any session and from any engine. Raising the share only adds people, and lowering it only takes people away. The next candidate is given to other people first.
- **What a person is known by** is the first there is of: the `key` the host gives; the user; the session. A host gives a key as `key` from `identify`, or when its own code starts an instance, such as a device's id for people who are not signed in. An instance without any of them, as with sessions off, gets its version by chance.
- **Someone who signs in** may get another version the next time they start, as they are then known by their user. An instance never changes version.
- **`then` and `call`.** The journey that is started chooses its own version, for the same person: by the key the first instance was started with, if any, and otherwise by its session's user. Since any version can then lead to any other, validation checks every combination.
- **What a client may set** at the start is what the version it gets lists in its [`startContext`](#starting-context). An app that sends a value only the candidate takes is refused with `422 invalid-context` by the current version, so add the path to the current version first.
- **Retention and erasure** follow the candidate's own `retention` for the instances on it, and the current version's for all others.
- **How it is doing** is in [`GET /health`](#health-dashboard), which shows the candidate beside the current version, as does the web renderer's journey inspector. The engine never stops a candidate by itself.
- **Copy** is not versioned with the journey: a changed text reaches everyone at once. To release new copy gradually, give it new keys, and use them in the candidate.

**When it is good enough,** move the file into the place of the current one, unchanged and with the same version number. Its instances run on, and everyone starts on it. When it is not, set its share to 0 and take the file away. Do not use its version number again: a share belongs to a journey and a version, and another file with that number would take over both the share and the running instances.

**How a version is chosen,** which every engine must do alike: take the SHA-256 of `<journey id>@<candidate version>:<key>` in UTF-8, read its first four bytes as an unsigned big-endian number, and take the remainder after division by 10 000. The instance starts on the candidate when that is below the share times 100. For `J-014@13:kim`, that is 1910, so Kim gets version 13 once the share is above 19.1 %.

```
releases (id, journey, version, share, changed_by, reason, at)
instances.release_key: the key the host gave, if any
```

`share` is stored in hundredths of a percent, and the last row for a candidate counts. The engine reads it each time a journey with a candidate starts; other journeys cost nothing more.

### Starting context

A journey lists the context paths a client may set when it starts an instance in `startContext`:

```json
"context": { "identity": { … }, "mail": { … } },
"startContext": ["mail.scenario"]
```

A path allows the value at it and everything inside it. `POST /journeys/{id}/instances` with anything else is `422 invalid-context`, whose `detail` names the paths refused, and a journey without `startContext` takes no initial context from a client. List only what is harmless when someone makes it up: a value a guard, a side effect or a person relies on, such as `identity`, must come from a source the host trusts.

It limits only that request. Values from a journey that goes on to this one with `then` or calls it, from a side effect or a provider, and those the host's own code starts an instance with are not checked against it. An event's values are limited by the fields of the current step instead.

J-017 lists `transfer`, so that the example can be started without a system behind it. In production the bank's monitoring would start it through the host, and the journey would not list it.

### Personal and sensitive data

A journey says in `data` which context values are about a person:

```json
"context": { "identity": { … }, "account": { … } },
"data": { "identity": "personal", "identity.personalNumber": "sensitive", "account": "sensitive" }
```

A mark covers the value at its path and everything inside it. `personal` is anything about a person. `sensitive` is what does harm in the wrong hands, such as a personal number or what someone earns, and it is personal too. A mark inside a `sensitive` one can only be `sensitive`.

- **Answers leave sensitive values out.** A step's `context` has a sensitive value only when the step's view names its path, as a field's `bind` does, or a path around it. Of a sensitive object, only the parts the view names are sent. A state without a view and a [fallback](#fallback-steps) name nothing. Which props are context paths is up to the design system, so the engine counts every string prop that could be one.
- **Lists are all or nothing.** Paths do not lead into lists, so a mark such as `cards.code`, where `cards` is a list, covers all of `cards`.
- **Copy is the author's choice.** A text that takes a sensitive value as an argument has it filled in, and the person sees it.
- **Marks follow the data.** When [`then`](#going-on-to-another-journey) or [`call`](#calling-another-journey) copies a marked value to another journey, or back, that journey must mark it at least as strictly, or validation fails.
- **Only answers change.** Guards, side effects and providers get the whole context, and it is stored whole. A [preview](#inspector) returns the context it was given.

A journey without `data` works as before: all of its context is sent. An instance keeps the marks of the version it runs on.

### Retention

A journey says in `retention` how long its instances are kept after their last event, and what happens then:

```json
"retention": {
  "finished": { "after": "P90D", "do": "redact" },
  "abandoned": { "after": "P30D", "do": "delete" }
}
```

- **Finished** instances ended in any outcome but `abandoned`. **Abandoned** ones ended in that outcome, or still run with nothing left that would move them on: no timer to come, and no called journey to wait for. Both must be given. `after` is a duration as for a timer, so `P365D` rather than `P1Y`.
- **`delete`** removes the instance and its history. **`redact`** removes the values [marked](#personal-and-sensitive-data) in `data`, whichever level, the session the instance belonged to, and who acted in its history. The rest of its context, its state, its outcome and its history stay in the database, with a last entry `redacted`. Values that are not marked are kept, so mark everything about a person.
- **To clients both are gone.** Every request for the instance is `404 not-found`, and an open [change stream](#changes) is sent a new version, so a client that reads it again finds out.
- **Callers.** When an abandoned instance was [called](#calling-another-journey), its caller goes on to the call's `onError`, recorded as `return:removed`. An ended one is kept until its caller has taken its outcome.
- **Health** still counts them. For a deleted instance the engine keeps its journey and version, outcome, times, first channel and fallbacks in the table `past_instances`, without its id. The times are exact, so they could be matched with an analytics log that has the id.
- **The journey as loaded now decides**, also for instances on older versions, so a new time applies to those already there. Instances on a loaded [candidate](#gradual-release) follow the candidate. Redacting removes what that version marks and what the instance's own does. A journey that is no longer loaded removes nothing: keep its file until its instances are gone.

A journey without `retention` keeps its instances for good, as does an engine that does not sweep timers. The sweeper looks every `RETENTION_POLL_MS`, and takes up to 500 of each kind and journey at a time, between looking for timers. Nothing else is removed: analytics logs, backups and what side effects have sent elsewhere are the host's to clean.

**Sessions** hold user ids. With `SESSION_KEEP_MS`, one that no instance belongs to is removed that long after it started, signed in or ended, whichever is last. It must be longer than a session can be used, since a removed one is forgotten: that it had ended, and who had signed in. Without it, sessions are kept for good.

### Erasure

When someone asks for their data to be erased, the host's own code tells the engine. There is no endpoint for it: who may ask, and for whom, is the host's to decide.

| Engine | Call |
| --- | --- |
| Node | `await atlas.engine.erase({ user: 'u-1' })`, or `{ session }` or `{ instance }` |
| Elixir | `JourneyAtlas.Engine.erase(user: "u-1")`, or `session:` or `instance:` |
| Java | `atlas.eraseUser("u-1")`, or `eraseSession` or `eraseInstance` |

- **What goes.** The instances of every session with that user id, and every instance linked to them by `then` or `call`, in either direction, each with its history. A link through an instance that is already deleted is not found. Someone who never signed in has no user id, so the host names the session or an instance.
- **Running instances** end there. Timers stop, no `then` is followed, and the instance is `404 not-found` from then on. Health counts it as started but not finished, with the outcome `erased` in `past_instances`. A step being saved as it is erased is waited for, or is answered `404`, and what it started goes too.
- **Sessions** erased by user or session end, and the engine forgets their user. The id stays, so that the session stays ended: whoever issues sessions must give the person a new one. Erasing by instance leaves the session as it is.
- **What must be kept.** Some records must be kept by law whoever asks. Their journey says how long a finished instance is kept after its last event, and why:

  ```json
  "retention": {
    "finished": {
      "after": "P1825D",
      "do": "delete",
      "keepAtLeast": { "for": "P1825D", "reason": "Money laundering act" }
    },
    "abandoned": { "after": "P30D", "do": "delete" }
  }
  ```

  Such an instance stays as it is, and so does its session, and it is deleted once that time has passed. `after` may not be shorter. It covers only finished instances: one still running, or abandoned, is erased at once. The journey as loaded now decides, as for retention.
- **The answer** has how many instances were `erased`, and those `postponed`, each with its `journey`, `instance`, `until` and `reason`, to tell the person. Asking again is safe, and gives those still to come.

The sweeper deletes postponed instances, every `RETENTION_POLL_MS`, and finishes an erasure that was cut short, so at least one engine process must sweep timers.

The engine cannot erase what it does not know: people named in someone else's instance, such as an invoice's recipient, and, as for retention, analytics logs, backups and other systems. A side effect must not erase its own instance, which would wait for itself.

**Instances in memory.** Elixir answers active instances from memory. Every engine sends `pg_notify('instance_removed', '<instance id>')` when it deletes or redacts one, and an Elixir node always listens to it and drops its copy once the event it is handling, if any, is done. A node that missed it finds out within a minute.

### What is left to the database

The engine stores the context as plain JSON, also what is marked `sensitive`, and does not encrypt it. The host looks after:

- **Encryption at rest**, of the database's disk and its backups, with keys outside them.
- **Encryption in transit**, by connecting to Postgres with TLS unless it is on the same machine.
- **Who can read the tables.** `instances` and `history` hold the data, `sessions` the user ids. Give people and reports a role without them: `past_instances` and the [health dashboard](#health-dashboard) have the numbers.
- **Backups**, which still hold what has since been erased or deleted. Keep them no longer than you can defend, and run the erasures made since again after restoring one.
- **Analytics logs**, which hold no context but do hold instance ids and times.

An engine option for encrypting marked values with the host's own keys, so that someone who can read the database cannot read them, may come later. Until then, keep a value out of the context if the database must not hold it, and store a reference to it instead.

### Examples

A journey may have `examples`: named contexts that show its steps with realistic data, such as in a preview of a step. They never reach an instance.

```json
"examples": {
  "filled-in": { "client": { "name": "Acme AB" }, "invoice": { "amount": 12500, "dueDate": "2026-12-31" } },
  "empty": {}
}
```

A state may have `examples` of its own, in the same form, for data that only that state needs, such as each way a step can fail:

```json
"failed": {
  "view": { … },
  "on": { "retry": "choose-device" },
  "examples": {
    "expired": { "bankid": { "status": "failed", "hintCode": "expiredTransaction" } }
  }
}
```

A client shows a state's examples beside the journey's, so a state's example may not have the same name as one of the journey's.

Like an initial context, an example may only use top-level keys the journey's `context` declares. Their values are not yet checked against the context schemas. The [definition](#inspector) gives them to clients, the journey's and each state's, which send one as the context of a preview.

### Transitions

A transition is written as a target name, or as an object with `target`, and optionally `guard`, `invoke`, `onError` and `checkRequired`. `anyState` entries with `after` are timers; entries without it are events allowed in every non-final state. A timer may set `"pausesOnFallback": false`, for a deadline outside the journey that a [fallback step](#fallback-steps) must not pause.

`"checkRequired": false` marks a way out of a step that does not need its fields filled in, such as Back or Cancel on a form:

```json
"on": {
  "next": { "target": "review", "guard": "contactIsValid" },
  "back": { "target": "account-details", "checkRequired": false }
}
```

Values the event is sent are still checked for type and saved; only empty required fields are let through. It defaults to `true`, and it means nothing on a timer or a decision's `always` entry, which carry no input.

A **decision state** has `always`, a list of transitions with `target` and optionally `guard`, instead of `on` and a `view`. It picks the next state from the context, such as after a side effect:

```json
"check-qr": {
  "always": [
    { "target": "identified", "guard": "bankidComplete" },
    { "target": "failed", "guard": "bankidFailed" },
    { "target": "waiting-qr" }
  ]
}
```

When a transition or a timer lands in a decision state, its entries are tried in order on the new context, and the first whose guard holds (or that has none) is taken. This repeats while the target is another decision state. An instance never rests in a decision state, so it is never the `state` of a representation. The event is still one transition: one version, one history entry and one analytics event, whose `to` is the state it rests in.

Applying event `e` to an instance in state `s`:

1. If the instance is in a final state: `409 journey-finished`.
2. If `If-Match` is sent and does not match the current `ETag`: `412`, with the current representation as the body.
3. If `e` is not in `s.on` or a non-timer `anyState` entry, or `s` is a [call state](#calling-another-journey): `409 event-not-allowed`. Timers cannot be fired by clients.
4. The request body is a JSON object of bind path to value, such as `{"client.name": "Acme AB"}`. Each key must be the `bind` of an input component in the current view, and each value must match that component's input type (`string`, `number`, `date` as `YYYY-MM-DD`, `array`). A field with `required: true` must be non-empty, unless the transition has `"checkRequired": false`. Otherwise `422 invalid-input` with `errors`. Valid values are written into a copy of the context.
5. The guard is evaluated on that copy, and on [the session that acts](#sessions-and-access). If it fails: `422 guard-failed`, and nothing is saved.
6. If the transition names `invoke`, the side effect runs with the copy. On success its result is merged into the context and the instance moves to `target`. On failure it moves to `onError`, or, without one, the engine answers `502 invoke-failed` and saves nothing. A side effect that has not answered within `INVOKE_TIMEOUT_MS` has failed: the engine stops waiting for it and tries to cancel it, but a request it already sent may still take effect.
7. If the new state is a decision state, its `always` entries pick the state the instance rests in, as above.
8. If the state it rests in has `load`, its providers run, as in [Loading data on entering a state](#loading-data-on-entering-a-state).
9. If the state it rests in has `call`, the journey it calls is started, or, when that fails, the instance rests in the call's `onError`.
10. The new state, context and version are saved, one history entry and one analytics event are written, and the timeout deadline is reset (or cleared in a final state).
11. If the instance ended and was called, its caller goes on, as in [Calling another journey](#calling-another-journey).

The response is the new state's representation.

### Representation

`application/vnd.journey-atlas+json; version=1`, also returned for `Accept: application/json` or `*/*`. Any other `Accept` gets `406 not-acceptable`.

| Field | Holds |
| --- | --- |
| `journey`, `version` | Journey id and the version the instance runs on |
| `path` | Where addresses find the journey: its `path` as loaded now, or its id when it has none |
| `instance` | Instance id |
| `state` | Current state |
| `stage` | The stage the current state is in, in the version the instance runs on, or `null` |
| `title` | The current state's `title`, resolved as copy in the step's language, or `null` for a state without one |
| `outcome` | Only in a final state: its outcome |
| `view` | The state's view with every copy key resolved, or `null` |
| `fallback` | Only when the app cannot draw the step: `{ "reason": "update", "components": ["Form@4"] }`, with `view` `null`. See [Fallback steps](#fallback-steps) |
| `context` | The instance's context, without the [sensitive values](#personal-and-sensitive-data) the view does not name |
| `actions` | Available transitions, each `{ "method": "POST", "href": … }` |
| `links` | `self`, `journey`, which names the instance's version when that is not the current one, as in `/journeys/J-014?version=13`, and `history`, and `next` once the instance has [gone on to another journey](#going-on-to-another-journey), `call` while it waits for a [journey it called](#calling-another-journey), and `return` once a called instance has ended |

An action is listed when its guard passes on the current context and for the session that reads the step. If the current view has input fields, a guarded action is listed anyway, because the submitted values decide the guard, and it is checked again when the event arrives. Final states, call states and fallback steps have no actions.

Headers: `ETag: "v<n>"` where `n` starts at 1 and grows by one per transition, `Content-Language`, and `Vary: Accept-Language, Journey-Components`.

#### Fitting the view to the app

A client may send the component versions it can draw in `Journey-Components`, such as `Button@1, Form@3, TextField@2`; the iOS and Android renderers do. The engine then fits the view to it before resolving copy, from the innermost nodes out:

1. A node at a version the app has stays as it is.
2. A node at a version the app lacks steps down one major at a time with each version's `downgrade`, until it reaches a version the app has. It then names that version, such as `Form@3`, and its copy is resolved by that version's props.
3. The result is checked against the older version's schema, as a view is when its journey loads. A node with no way down, or whose result does not pass, stays as it is.
4. If any node is still at a version the app lacks, or is of a component the app does not list at all, the step is a [fallback](#fallback-steps).

Without the header the view is drawn as written, which is what the web renderer gets. The same applies to previews. The `ETag` is the instance's version either way, so apps that see a step in different versions send events against the same state.

#### Fallback steps

A step the app cannot draw is sent with `view` `null`, no actions, and `fallback`: `reason` is `update`, and `components` lists what the app lacks, such as `["Form@4"]`. Nothing can be sent from a step nobody saw, and nothing about the instance changes: its version, `ETag`, context and history stay as they were. The app says the step needs a newer version of the app, and offers its store page and the same instance on the web. The change stream still runs, so a step finished in the browser moves the app on.

While a step is a fallback, the instance's timer is paused, so updating the app does not abandon the journey:

- **Pause.** An answer with a fallback stops the timer and keeps the time it had left. Only the timer is written; another answer with a fallback while it is paused changes nothing.
- **Resume.** An answer without a fallback, in any channel, such as the browser or the updated app, starts the timer again with the time it had left. An event resets the timer as it always does.
- **Limit.** A pause lasts at most `FALLBACK_PAUSE_MAX_MS`, after which the timer runs again with the time it had left, so an instance whose person never updates still ends.
- **Opting out.** A timer with `"pausesOnFallback": false` runs on. It is for a deadline outside the journey, such as J-015's BankID order, which expires on its own.

A fallback is recorded once, not on every read: a step that becomes one writes a single [analytics event](#analytics), and the time until it is drawn normally again, or the instance moves on, is kept for [health](#health-dashboard). Two answers at once record it once.

A preview shows a fallback the same way, with its actions, since it has no instance or timer.

### Copy

- **Locale.** `Accept-Language` entries are tried in weight order. Each tries an exact match among the journey's `locales`, then its language alone (`sv-SE` → `sv`). If none match, `DEFAULT_LOCALE` is used if the journey supports it, else the journey's first locale.
- **Channel.** The optional `Journey-Channel` header names the requesting channel, such as `web`, `ios` or `voice`. A catalog entry's `variants.<channel>.<locale>` wins over its base text. The channel is also recorded on history entries and analytics events; without the header it is `unknown`.
- **Client.** The optional `Journey-Client` header names the app and its version, such as `com.example.atlas/1.4.0`. It changes nothing about the answer. It is recorded as `client` on history entries and analytics events, so it is known which apps fall behind; without the header, and for a timer, it is `null`.
- **Fallback.** A key missing in the chosen locale falls back to the default locale, then to the key itself.
- **Arguments.** A text prop is `{ "key": …, "args": { "name": "context.path" } }`. Arguments are read from the context by path.
- **Messages.** An ICU MessageFormat subset: `{name}`, `{name, plural, =N {…} one {…} other {…}}` with `#`, and `{name, select, a {…} other {…}}`, nested freely. The plural category is `one` when the number is exactly 1, otherwise `other`, which is correct for English, Swedish and other Germanic languages. Apostrophes are literal. An argument that is missing stays as `{name}`.

### Endpoints

| Method and path | Result |
| --- | --- |
| `GET /journeys` | `{ "journeys": [ { "id", "name", "path", "version", "links" } ] }` |
| `GET /journeys/{id}` | Journey summary, of the current version, or with `?version=` of any version that has been loaded, and `404 not-found` for others: `id`, `name`, `path`, `version`, `tier`, `channels`, `locales`, `initial`, `states`, `stages`, `links`. `stages` lists the journey's stages in order, each `{ "id", "states" }`, with `enter` as `{ "event", "values" }` when it has one, and is `[]` without stages |
| `POST /journeys/{id}/instances` | Starts an instance. Optional body: initial context, holding only what the journey's [`startContext`](#starting-context) lists. `201`, `Location`, representation |
| `GET /journeys/{id}/instances/{iid}` | Representation |
| `POST /journeys/{id}/instances/{iid}/events/{event}` | Applies an event, as above |
| `GET /journeys/{id}/instances/{iid}/changes` | The instance's versions as they change, as server-sent events. See below |
| `GET /journeys/{id}/instances/{iid}/history` | `{ "entries": [ { "seq", "event", "from", "to", "channel", "client", "actor", "at" } ] }`, starting with `start`. `actor` is the [session](#sessions-and-access) that acted, `system` for a timer, or `null` when the engine was not told. An entry's `seq` is the version its transition produced, so `start` is 1 |
| `GET /health` | The health dashboard: an HTML table, or JSON for `Accept: application/json`. See below |
| `GET /journeys/{id}/definition` | The journey file, with every transition in object form. Only with `INSPECTOR`; see below |
| `POST /journeys/{id}/states/{state}/preview` | A state drawn on a given context, without an instance. Only with `INSPECTOR`; see below |
| `GET /journeys/{id}/source`, `GET /copy/source`, `GET /authoring`, `POST /drafts/validate`, `POST /drafts/preview` | What the journey editor reads and checks drafts with. Only with `INSPECTOR`; see [Authoring](#authoring) |

Errors are `application/problem+json`: `{ "type": "https://atlas.example.com/problems/<slug>", "title", "status", "detail" }`, plus `errors` for `invalid-input` and `guard` for `guard-failed`. The slugs are `no-session`, `forbidden`, `not-found`, `method-not-allowed`, `not-acceptable`, `bad-request`, `invalid-context`, `journey-finished`, `event-not-allowed`, `invalid-input`, `guard-failed` and `invoke-failed`.

### Sessions and access

Without sessions, anyone who can reach the API and has an instance's id can read it and fire its events, and the id is in an address made to be shared. So a host must choose, and an engine that is told neither does not start:

- **Sessions**, by giving the engine `identify`, a function that finds who a request comes from. The rest of this section is about them.
- **Open to anyone**, by giving it `open` (`open: true` in Node and Elixir, `.open()` in Java), as for a demo, or when something in front of the engine already decides who may use each instance.

With sessions, the host and the engine share the work:

- **The host** issues and checks whatever proves a session, such as a token in a cookie or a header a gateway signs, and signs people in. For each request it returns the session's id and, once someone has signed in, the user's id, or nothing when the request has no valid session.
- **The engine** records which session each instance belongs to, applies the access rule, and records in history which session acted.

The session's id is any text but `system`. It is not a secret, since history shows it, so it must never be the token itself. The user's id is the host's own choice, and must come from a verified sign-in, never from a journey's context.

**Whose an instance is.** An instance belongs to the session it is started in, for good. One started by [`then`](#going-on-to-another-journey) or [`call`](#calling-another-journey) belongs to the session of the instance that led to it, whoever acted. A session has at most one user: the first that `identify` gives it or that signs in is kept, from the session's next request on, and every instance in the session is then that user's. An instance started before sessions were on belongs to no one.

**Turning sessions on where instances already run.** The access rule lets no one reach an instance that belongs to no one, though its timers still fire. Either stay `open` until those instances have finished, or let them be used as before for a while, with a rule of the host's own:

```ts
access: (request) => request.instance.session === null || ownInstances(request),
```

In Elixir the instance's `session` is `nil`, and the engine's own rule is `JourneyAtlas.Engine.own_instances/1`; in Java it is null, and the rule is `Access.own`. Anyone with a valid session and such an instance's id can then read it, so take the rule out once they are done.

**The access rule.** A caller may use an instance of their own session, or of any session of the same user, so a journey started on the web can go on in the app. A host can replace the rule with `access`, a function given the `action` (`read` for the representation, history and changes, `fire` for an event), the `caller` and the `instance`, each with its session and user. It is not asked about a request without a valid session, or an instance that does not exist.

| Request | Answer |
| --- | --- |
| No valid session: none, one that has ended, or one that `identify` says has another user than its own | `401 no-session`, for starting an instance and for every URL of an instance, whether or not it exists |
| A valid session the rule does not let in | `404 not-found`, the same as for an instance that does not exist |
| `GET /health` | `403 forbidden`, unless the host's `healthAccess` lets the request in, since it shows every journey's numbers |
| `GET /journeys` and `GET /journeys/{id}` | As without sessions |

The [inspector](#inspector) and [authoring](#authoring) endpoints do not ask for a session. They hold no instance's data, and a host turns them on only where everyone may see how its journeys work.

Access is checked first, before a stale `If-Match` is answered with the step or a [fallback](#fallback-steps) pauses the timer. It takes one database read per request to an instance, also in Elixir, which otherwise answers active instances from memory: another process may have ended the session. On the [benchmark](../bench/README.md) with 16 connections, that is about a fifth to a quarter fewer requests a second for the `journey` workload, and three to five tenths fewer for `get`. A change stream checks again at each keep-alive, and ends when it is refused. Representations and history are sent with `Cache-Control: no-store`.

**Signing in.** A person often starts a journey unknown and is identified part-way, as with BankID in [J-015](#guards-and-side-effects-for-j-015). The side effect that verifies who they are gets the session that acts, and signs it in with the user's id and, optionally, a level: how strongly they signed in, in the host's own words. From then on every instance in the session is the user's.

```ts
'bankid.collect': async (ctx, signal, session) => {
  const person = await collect(ctx, signal);
  session?.signIn({ user: person.id, level: 'bankid' });
  return { identity: { name: person.name } };
},
```

In Elixir, a side effect that takes `fn ctx, session` returns it with its result, `{:ok, result, sign_in: %{user: id, level: "bankid"}}`. In Java, a `SessionService` calls `session.signIn(id, "bankid")`. With sessions off the session is null (`nil` in Elixir), and so it is for a host that fires an event without giving one.

- The sign-in is saved in the same transaction as the step, or not at all. A side effect that fails or runs out of time signs no one in.
- A session keeps its user. Signing in as someone else fails the side effect, so the event goes to `onError`, or is answered `502 invoke-failed`. Signing in again as the same user renews the time and level.
- If, by the time the step is saved, the session has ended or has got another user, as when two people sign in to it at once, nothing is saved and the event is answered `401 no-session`.

**Signing out.** `session.signOut()`, or `sign_out: true` in Elixir, ends the session, saved with the step in the same way. The event itself is answered as usual. After it, the session's requests are refused, while its user reaches the instances from another session. Its open change streams end at once: the process that ended it sends `pg_notify('session_ended', '<session id>')`, and one that misses that ends them at the next keep-alive.

**From the host's own code**, for sign-ins outside any journey: `engine.signIn(session, { user, level })` and `engine.signOut(session)` in Node, `sign_in!/2` and `sign_out/1` in Elixir, and `signIn` and `signOut` on `JourneyAtlas` in Java. Signing in a session that has ended or has another user throws. A host that issues tokens should also replace the session's token at sign-in, so one planted before it is worth nothing after. For a sign-in in a journey, it does so in `onSignIn` (`:on_sign_in` in Elixir), which the engine calls with the request and the session once the step is saved, and which returns headers to add to the answer. The hosts here [do this](#tokens).

**Guards** can read the session as well as the context, such as to ask for a sign-in from the last five minutes before a payment. They get its id, its user, and when and how strongly the user signed in, both null when only `identify` has named the user. Which session that is:

| When | The session a guard sees |
| --- | --- |
| An event | The one that acts; in a decision after a side effect, as the side effect left it |
| A step is drawn, to list its actions | The one that reads it, so two people may be offered different actions on the same version |
| A called journey returns | The one that ended the called journey, if it has not ended itself |
| A timer, a preview, or sessions off | None: null |

A guard that asks for a recent sign-in stops holding as time passes, so an action offered with a step may be refused with `422 guard-failed`.

Sessions are stored when they first start an instance, sign in or end:

```
sessions (id, user_id, created_at, ended_at, signed_in_at, sign_in_level)
instances.session_id → sessions.id
history.actor: the session that acted, or "system" for a timer
```

The engine's own functions, such as `start` and `fire`, do not check access: a host that calls them answers for who it acts for. To start an instance for someone, such as when a bank's monitoring asks a customer about a payment, it gives the session and user the instance is for: `openSession` and then `start` with the `session` in Node, `open_session!/1` and `start/5` in Elixir, and `JourneyAtlas.start` with a `Caller` in Java.

**In the hosts here**, `SESSIONS` chooses. With `tokens`, a host issues its own, below. With `gateway`, its `identify` trusts a `Journey-Session` header signed with `SESSION_SECRET`, as a gateway that has checked the person's token would send. The header is `<payload>.<signature>`: the payload is base64url without padding of `{ "session": "…", "user": "…", "exp": 1798146000 }`, with `user` left out while the session is anonymous, an optional `key` for [gradual release](#gradual-release), and `exp` in seconds since 1970, and the signature is the hexadecimal HMAC-SHA-256 of the payload as sent. [`hosts/web`](../hosts/web/README.md#signing-in-with-openid-connect) can be that gateway, and is a worked example with OpenID Connect. Either way, `/health` is open only with `INSPECTOR`.

#### Tokens

With `SESSIONS=tokens` the host proves sessions with tokens of its own, as a project without a gateway could. The code is in each host: [`tokens.ts`](../hosts/node/src/tokens.ts), [`tokens.ex`](../hosts/elixir/lib/journey_atlas_host/tokens.ex) and [`Tokens.java`](../hosts/java/src/main/java/journeyatlas/host/Tokens.java). The renderers speak it too.

| Request | Answer |
| --- | --- |
| `POST /sessions` | `201` with `{ "token": "…" }`, for a new anonymous session |
| Any request to the engine with `Authorization: Bearer <token>` | As that session. Without a valid token, `401 no-session` where a session is needed |
| An event whose step signs the session in | The step, with the header `Journey-Token: <token>`: the session's new token. The old one no longer works |
| `DELETE /sessions/current` | `204`: the token's session has ended, if there was one |

- **A token is a secret and a session's id is not.** A token is 256 random bits, and the host stores only its SHA-256 hash. History shows the session's id, which opens nothing.
- **Signing in replaces the token**, while the session keeps its id and its instances. The host's table records which sign-in each token was issued for, so the old ones stop working in the same moment the step is saved: a token planted on someone before they signed in is worth nothing after. If the answer with the new token is lost, the person signs in again.
- **A token expires** after `SESSION_TTL_MS`, whatever its session does. The instances stay, for their user to reach from a new session. An anonymous session's instances can no longer be reached once its token is gone.
- **Anyone may start an anonymous session**, which adds a row to `session_tokens (hash, session_id, signed_in_at, expires_at)` until it expires. Limit how often one address may, in front of the host.

### Changes

`GET /journeys/{id}/instances/{iid}/changes` streams the instance's versions as [server-sent events](https://html.spec.whatwg.org/multipage/server-sent-events.html), so a client can show a change made somewhere else: in another window, on another device, through another engine process, or by a timer. It answers `text/event-stream`. An `Accept` header must allow that (`text/event-stream`, `text/*` or `*/*`), or the answer is `406 not-acceptable`. An unknown instance is `404 not-found`, as for the representation, and so is one the caller may not see.

The first event carries the instance's current version, and each later one a newer version, so a client compares it with the `ETag` it holds and fetches the representation when the stream is ahead:

```
event: change
data: {"etag":"\"v3\""}

```

Versions only grow within a stream, and when several transitions come close together a client may see only the last. Every 15 seconds the engine sends a comment line, `: keep-alive`, so proxies keep the connection open and the engine notices a client that has gone. The stream ends when the [session](#sessions-and-access) that opened it does, but not when the journey finishes: a client closes it when it no longer needs it. A client that reconnects gets the current version first, so it catches up on anything it missed.

Changes travel through Postgres, so streams follow transitions saved by any process on the same database, even one of another engine:

- **Announcing.** After a transition is committed, the process that saved it sends `pg_notify('instance_changes', '<instance id> <etag>')` in a transaction of its own. A notification inside the transition's transaction would make Postgres commit notifying transactions one at a time: on the local Postgres, 32 connections went from about 2,700 commits a second to 190. On its own, it writes nothing to disk and cost nothing measurable. Node sends it in the same round trip as the `COMMIT` when it saved under the row lock, and hands it to an announcer otherwise. Elixir and Java always hand it to one announcer. An announcer sends whatever has piled up as one statement, so under load many transitions share one.
- **Listening.** A process listens on `instance_changes`, and on `session_ended`, only while it has a stream open, because Postgres delivers every notification to every listening connection. With one Node worker per CPU always listening, the journey benchmark ran about a tenth slower with no stream open.
- **Catching up.** A process that stops between the commit and the notification leaves the change unannounced, so each stream also reads the instance's version when it sends a keep-alive: a change reaches a client within 15 seconds at the latest.

On the journey benchmark, with 1 and 16 connections, throughput moved by between −8 % and +3 % per engine, where two runs of the same code differ by about 4 %.

### Inspector

Two endpoints let a tool such as the web renderer's journey inspector show every state of a journey without starting an instance. They show how journeys work inside, such as guard names, side effects and the context's shape, so they exist only when the host turns them on: the `inspector` option of each engine, `INSPECTOR=true` in the hosts here. Without it, both answer `404 not-found`, like any other unknown path. With it, each journey in `GET /journeys` also has `candidate`: the version of its candidate, or `null`.

`GET /journeys/{id}/definition` is the journey file of the current version, or with `?version=` of any version that has been loaded, such as a [candidate](#gradual-release), with every transition in object form: a state name in `on`, `always`, `anyState` or a call's `on` becomes `{ "target": … }`. Everything else is as written, including `examples`, and views keep their copy keys. The order of an object's keys carries no meaning, as everywhere in the API; `machine.initial` and `stages` give the order of states.

`POST /journeys/{id}/states/{state}/preview` draws a state of the current version, or of the one in `?version=`, on the context in the body, a JSON object, or `{}` without one. Nothing is saved, and no history entry, analytics event, side effect, provider or timer comes of it. Guards run on the context, and a guard that fails with an error counts as not holding. Copy is resolved for `Accept-Language` and `Journey-Channel`, and the view fitted to `Journey-Components`, as for an instance, and the answer has `Content-Language` and `Vary: Accept-Language, Journey-Components`, but no `ETag`.

| Field | Holds |
| --- | --- |
| `journey`, `version`, `state` | The journey, the version drawn and the state |
| `title` | The state's `title`, resolved as copy, or `null` |
| `outcome` | Only in a final state: its outcome |
| `view` | The state's view with every copy key resolved, or `null` |
| `context` | The context given |
| `actions` | Every event of the state, its own and the `anyState` events it has no own transition for, each `{ "target", "guard", "passes" }`: `guard` is its name or `null`, and `passes` whether it holds on the context. An instance offers only the events that pass, or every one on a step with input fields. Final, decision and call states have none |
| `always` | Only in a decision state: its entries in order, each `{ "target", "guard", "passes" }` |
| `next` | Only in a decision state: the state an instance would rest in, following decision states that lead to others |
| `links` | `journey` and `definition` |

An unknown journey or state is `404 not-found`. A body that is not a JSON object is `400 bad-request`, and a context with a top-level key the journey does not declare is `422 invalid-context`, as when starting an instance.

### Authoring

Five more endpoints, with the same `inspector` option, give the web renderer's journey editor what it needs to edit a journey and check the result: the files as written, what a draft may use, and validation and previews of a draft that is not loaded. None of them changes a file, a journey, the database or an instance. See [Journey editor](../docs/design/Journey%20editor.md).

The engine does not read files itself, so a host gives it the files as read, with each file's path relative to a base folder of its choosing: the hosts here use the repository's root. Each engine's file helpers read them: `readJourneySources` and `readSources` in Node and Java, `read_journey_sources` and `read_sources` in Elixir. The hosts here give them only with `INSPECTOR` on.

| Endpoint | Answers |
| --- | --- |
| `GET /journeys/{id}/source` | `{ "path", "text" }`: the file the journey was read from, byte for byte, such as `{ "path": "journeys/J-014.json", … }`. `404 not-found` when the host gave no file for it |
| `GET /copy/source` | `{ "files": [{ "path", "text" }] }`: the copy files, in the order they are merged |
| `GET /authoring` | `components`: every component schema, every kept major version included, as given; `guards`, `services` and `providers`: the names the host implements, sorted; `contextRefs`: every `$ref` the loaded journeys' contexts use, sorted; `supported`: the oldest supported apps as the host gave them, such as `design-system/supported.json`, or `null` |
| `POST /drafts/validate` | `{ "errors": [...] }`, the errors the engine would give for the draft at startup, without a source prefix; `[]` for a valid draft |
| `POST /drafts/preview` | A state of the draft, exactly as [`POST /journeys/{id}/states/{state}/preview`](#inspector) draws one of a loaded journey, with the same headers |

A draft's body is a JSON object: `journey`, the journey file as JSON; `copy`, optional, catalog entries in the catalog's form that add to or replace the loaded catalog's; and, for a preview, `state` and an optional `context`. The draft is compiled against the loaded component schemas, handlers and copy plus its own copy, so a key the draft adds is checked like any other, and a draft with the id of a loaded journey is checked on its own, not as a second definition. Nothing is loaded: a later request sees the journeys as they were.

A body that is not a JSON object, or has no `journey`, a `copy` that is not an object, or a preview with no `state`, is `400 bad-request`. A preview of a draft that does not validate is `422 invalid-journey`, with its `errors`; of an unknown state, `404 not-found`; and with an undeclared context key, `422 invalid-context`.

### Health dashboard

`GET /health` rates every loaded journey against the thresholds in its `health` block, as [Measurement](../docs/design/Operating%20model.md#measurement) in the Operating model describes: five dimensions, each green, amber or red, and an overall rating that is the worst of the dimensions that could be rated.

It answers JSON (`application/json`) when `Accept` names `application/json` and not `text/html`, and an HTML page with one table otherwise, so a browser gets the page. Query parameters: `days`, the period in days up to now (default 28, above 0), and `min`, the finished instances needed to rate effectiveness and efficiency (default 20, a whole number of at least 1). Anything else is `400 bad-request`.

The metric catalogue:

| Dimension | Metric | Better | Value |
| --- | --- | --- | --- |
| `effectiveness` | `success_rate` | higher | Of the journey's instances created in the period that are in a final state, the share with outcome `success`. Counts: `started`, `finished`, `succeeded` |
| `efficiency` | `median_minutes_to_final` | lower | The median of `updated_at − created_at`, less the time a step was a fallback, in minutes, over the instances created in the period with outcome `success`. Counts: `succeeded` |
| `satisfaction` | `task_csat` | higher | Not collected: always `null` |
| `coverage` | `transitions_tested` | higher | The share of the journey's transitions that appear in `COVERAGE_FILES` for its current version. Counts: `tested`, `total` |
| `inclusion` | `max_completion_gap_between_groups` | lower | Not collected: always `null` |

- **Instances** count from the database, across all versions of the journey. Each is grouped by the channel of its `start` history entry.
- **Versions.** `release` is `null` for a journey without a [candidate](#gradual-release). With one, it has the `candidate`'s version, its `share`, and in `versions` the current version and then the candidate, each with its `version`, `overall`, `rated`, `dimensions`, `untested`, `channels` and `fallbacks`. Both count only their own instances, from those created in the period and since the candidate first got a share above 0 (`since`, or `null` when it never has), and both are rated against the current version's thresholds, so they are compared like for like. Coverage is of each version's own transitions. With few instances a difference is often chance, and if the share has changed meanwhile, more of the candidate's instances are recent: `days` narrows the period.
- **Fallbacks.** An instance that was shown a [fallback step](#fallback-steps) and then ended without success was left behind by the app, not the journey: it counts as `started` but not as `finished`, here or in `channels`. `fallbacks` counts, among the instances created in the period, those shown a fallback (`instances`) and those left behind (`stranded`).
- **Transitions** are what analytics records: `(from, event, to)`, where `to` is the state the instance rests in. They are the start, `(null, "start", initial)`, and for every state that is neither final nor a decision state, every event of its `on`, of `anyState` and every timer, to its `target` and its `onError`. A decision state stands for every state its `always` entries can lead to, followed through further decisions, a state with `onLoadError` stands for itself and that state, and a call state for itself and its call's `onError`. A call state has no `anyState` events, but a transition `return:<outcome>` for each outcome in its call's `on`.
- **Rating.** A value at or better than `green` is green, at or better than `amber` is amber, and otherwise red. A dimension is `"no data"` when its value is `null` or the journey has no `health` block, and `"too few"` when it is effectiveness or efficiency and fewer than `min` instances finished.

```json
{ "since": "2026-11-11T12:00:00.000Z", "until": "2026-12-09T12:00:00.000Z", "days": 28, "minSample": 20, "coverageEvents": 121,
  "journeys": [ { "id": "J-014", "name": "First invoice sent", "version": 10, "tier": "golden", "overall": "red", "rated": 1,
    "dimensions": [
      { "dimension": "effectiveness", "metric": "success_rate", "better": "higher", "green": 0.7, "amber": 0.5,
        "value": 1, "status": "too few", "counts": { "started": 6, "finished": 1, "succeeded": 1 } },
      { "dimension": "coverage", "metric": "transitions_tested", "better": "higher", "green": 1, "amber": 0.8,
        "value": 0.6666666666666666, "status": "red", "counts": { "tested": 8, "total": 12 } }
    ],
    "untested": [ { "from": "add-client", "event": "timeout", "to": "abandoned" } ],
    "channels": [ { "channel": "web", "started": 6, "finished": 1, "succeeded": 1 } ],
    "fallbacks": { "instances": 0, "stranded": 0 },
    "release": null } ] }
```

Journeys are sorted by id and dimensions are in the order of the table. `untested` is sorted by `from` (the start first), `event` and `to`, and is empty when coverage has no data. `channels` is sorted by `started`, most first, then by name.

`conformance/coverage.sh` writes `conformance/coverage.ndjson` from the conformance suite on the Node engine and the web renderer's end-to-end test. Both append their analytics to the file named in `ANALYTICS_OUT`.

The engines set `enable_seqscan = off` on their database connections, so that a lookup by id always uses the index. Postgres keeps a statement's plan, and one made while a table is small reads the whole table, on every request, until the table is next analyzed: on the journey benchmark, that took Java from about 22,000 requests a second to 3,000 for up to a minute. The dashboard is the only thing that reads whole tables, and with 300,000 instances the setting took its query from 0.2 to 0.6 seconds.

### Analytics

One JSON line per transition, including the start of an instance and fired timers:

```json
{ "name": "J-014.confirm-details.send", "journey": "J-014", "journeyVersion": 7, "instance": "…",
  "event": "send", "from": "confirm-details", "to": "invoice-sent", "outcome": "success",
  "channel": "ios", "client": "com.example.atlas/1.4.0", "at": "2026-12-09T10:00:00.000Z" }
```

`outcome` is `null` unless `to` is a final state, and `client` is `null` without `Journey-Client`.

And one when a step becomes a [fallback](#fallback-steps), with the components the app lacked. It is not a transition, so it has `state` instead of `from` and `to`, and coverage ignores it:

```json
{ "name": "J-014.confirm-details.fallback", "journey": "J-014", "journeyVersion": 7, "instance": "…",
  "event": "fallback", "state": "confirm-details", "components": ["Form@4"],
  "channel": "ios", "client": "com.example.atlas/1.3.0", "at": "2026-12-09T10:00:00.000Z" }
```

### Calling other services

A journey fetches data from another service on a transition. The transition names a side effect with `invoke`, and each engine implements that name. The journey says what to call; the engines say how.

**1. Name the side effect in the journey.** Add `invoke`, and usually `onError`, to the transition whose event should fetch:

```json
"enter-org-number": {
  "view": { … },
  "on": {
    "next": { "target": "confirm-company", "invoke": "companies.lookup", "onError": "lookup-failed" }
  }
}
```

When `next` arrives, the engine validates the inputs and checks the guard, then calls `companies.lookup` with a copy of the context, which already holds the submitted values. What it returns is merged into the context, and the instance moves to `target`. If it fails, the instance moves to `onError`; without one, the event is answered `502 invoke-failed` and nothing is saved.

**2. Implement it in every engine.** A journey whose `invoke` names a side effect an engine lacks fails validation there, so add it to all three. A side effect receives the context and returns only the part to merge, here `company`.

In Node, add it to `services` in [`hosts/node/src/handlers.ts`](../hosts/node/src/handlers.ts), or in the `services` your own project passes to the engine. It is an async function; throwing fails it. Pass the signal on, so the request stops when the engine stops waiting:

```ts
'companies.lookup': async (ctx, signal) => {
  const org = encodeURIComponent(String(getPath(ctx, 'company.orgNumber') ?? ''));
  const res = await fetch(`${COMPANIES_URL}/companies/${org}`, { signal });
  if (!res.ok) throw new ServiceError(`companies service answered ${res.status}`);
  const c = await res.json();
  return { company: { name: c.name, address: c.address } };
},
```

In Elixir, add it to `services/0` in [`JourneyAtlasHost.Handlers`](../hosts/elixir/lib/journey_atlas_host/handlers.ex), or in the `:services` your own project passes to the engine. It returns `{:ok, result}` or `{:error, reason}`. This uses [Req](https://hexdocs.pm/req), which would be a new dependency:

```elixir
"companies.lookup" => fn ctx ->
  org = URI.encode_www_form(to_string(Util.get_path(ctx, "company.orgNumber") || ""))

  case Req.get(companies_url() <> "/companies/" <> org, retry: false) do
    {:ok, %{status: 200, body: c}} -> {:ok, %{"company" => %{"name" => c["name"], "address" => c["address"]}}}
    {:ok, %{status: status}} -> {:error, "companies service answered #{status}"}
    {:error, e} -> {:error, Exception.message(e)}
  end
end
```

In Java, add it to `SERVICES` in [`Handlers`](../hosts/java/src/main/java/journeyatlas/host/Handlers.java), or with `service(name, …)` on your own project's `JourneyAtlas.builder()`. It returns the result, or throws to fail:

```java
"companies.lookup", ctx -> {
    String org = URLEncoder.encode(String.valueOf(Json.getPath(ctx, "company.orgNumber")), StandardCharsets.UTF_8);
    HttpRequest request = HttpRequest.newBuilder(URI.create(COMPANIES_URL + "/companies/" + org)).build();
    try {
        HttpResponse<String> res = HTTP.send(request, HttpResponse.BodyHandlers.ofString());
        if (res.statusCode() != 200) throw new ServiceException("companies service answered " + res.statusCode());
        Map<String, Object> c = Json.obj(Json.parse(res.body()));
        return map("company", map("name", c.get("name"), "address", c.get("address")));
    } catch (IOException | InterruptedException e) {
        throw new ServiceException("companies service: " + e);
    }
},
```

In every engine an exception fails the call too, as does a call that runs past `INVOKE_TIMEOUT_MS`.

**3. Use what it returned.** The result is ordinary context:

- Views show it through message arguments, such as `"args": { "name": "company.name" }`.
- Guards check it, so a later event can depend on it.
- To branch on it at once, make `target` a decision state, whose `always` entries pick the next state from the result.
- To wait on a slow service, poll it. J-015 does this: its `Waiting@1` view has `"action": "collect", "interval": 2`, so the client sends `collect` every two seconds. That event invokes `bankid.collect`, and the decision state `check-qr` either moves on or goes back to waiting.

**Limits.**

- Only a transition from an event can invoke. A timer and a decision state's `always` entries cannot. To have data ready when a state is shown, fetch it on the transition that leads there, or load it on entering the state, below.
- The call happens inside the request. The client waits for it, and so do other events on the same instance. Reads do not wait. `INVOKE_TIMEOUT_MS` bounds the wait. The engine then stops waiting and tries to cancel the call, but a request already sent may still take effect.
- A failed call is not retried. The user can send the event again, or a timer can move the instance on.
- A side effect runs once per event, before the save. If the save then fails, such as when the database cannot be reached, nothing is saved but the call has happened. Services that change something should therefore treat a repeated request as one, for example with an idempotency key from the context.

### Loading data on entering a state

A state can name context data providers with `load`: one name, or a list. They run each time an instance comes to rest in the state, whether it starts there, an event or a timer brings it, or a decision leads to it, and also when a transition leads from the state back to itself. They run in order, each with a copy of the context that already holds what the earlier ones returned, after the transition's `invoke` and the decision. What each returns is merged into the context, which is then saved with the transition, so views, guards and later states read it like anything else in the context.

```json
"review": {
  "load": ["accounts.balance", "accounts.limits"],
  "onLoadError": "accounts-unavailable",
  "view": { "component": "ReviewAndConfirm@2", "props": { "title": { "key": "review.title", "args": { "balance": "account.balance" } } } },
  "on": { "confirm": { "target": "done", "invoke": "payments.send" } }
}
```

A provider is implemented like a side effect: it gets the context and a signal, returns the part of the context to merge, and has `INVOKE_TIMEOUT_MS` to answer. A provider can run several times in one state's life, so it should only read.

If a provider fails, the instance goes to the state's `onLoadError` instead, and keeps nothing any of the state's providers returned, though it keeps what the transition's `invoke` returned. That state cannot have a `load` of its own or be a decision state, so a failure moves the instance only once. Without `onLoadError`, the transition fails as one whose side effect failed without `onError`: an event is answered `502 invoke-failed`, starting an instance is answered the same and creates nothing, and a timer stays due and is tried again at the next sweep. In each case nothing is saved.

The transition is still one history entry and one analytics event. Its `to` is the state the instance rests in, which is the `onLoadError` state after a failure, and the health dashboard counts that edge as one of the journey's transitions.

### Paths and stages

A journey may have a `path`, such as `"path": "identify-with-bankid"`, which the web renderer shows in its addresses, `/{path}/{instance}/{stage}`. Without one, the journey is found at its id. Wherever a URL takes a journey's `{id}`, the journey's path finds it too: `GET /journeys/identify-with-bankid/instances/3f2a` is the same instance as `GET /journeys/J-015/instances/3f2a`, and an instance is still only found under its own journey. Links and `Location` headers always use the id. An instance's id is 16 lower-case hexadecimal digits, by which the apps tell a [journey's address](../hosts/web/README.md#opening-journeys-in-the-apps) from the site's other pages. An address does not keep a journey's old path, so a path should not change once addresses have been handed out.

A journey's `stages` group its states, in order, for people: the flow chart, the inspector and addresses show them. The representation's `stage` is the stage the current state is in, or `null` for a state in none.

A stage may say how it is entered from another stage, with `enter`: an event, and the values it is sent, such as `"enter": { "event": "folder", "values": { "mail.folder": "archive" } }`. The web renderer sends it when an address names the stage and the current step offers the event, so typing `/mail/…/inbox` in the address bar while in the archive goes to the inbox. The event is checked as any other, so it moves the instance only where the state machine allows. Give `enter` only to stages that are safe to go to from an address, since a link someone follows, or a browser loads ahead, sends it too; a stage whose way in needs more than fixed values, such as a message to open, has none.

A state may have a `title`, what it is called for people, as copy: `"title": { "key": "j018.folder.sent" }`, with `args` read from the context as a text prop's are, such as a message's subject. The representation's `title` is it in the step's language, or `null`. The web renderer puts it in the page title, before the step's heading, such as "Sent – Mail", which tells apart states that share a view. A decision state is never shown, so it has none.

### Going on to another journey

A final state can name a journey the instance goes on to, with `then`, and what to start it with: `context` maps paths in the next journey's initial context to paths in this one's. A path with no value is left out.

```json
"identified": {
  "type": "final",
  "outcome": "success",
  "view": { "component": "Confirmation@1", "props": { "message": { "key": "j015.identified" } } },
  "then": { "journey": "J-018", "context": { "identity": "identity" } }
}
```

When a transition ends in that state, the engine starts the next journey as `POST /journeys/{id}/instances` would, with the same channel and `Journey-Client`, and then saves the transition with a link to it: the representation's `links.next` is the new instance's URL from then on. It is started while the ending instance is locked, so once, and only the next journey's own initial context is taken from the ending one, so nothing else crosses over. If the next journey cannot start, such as when its initial state's provider fails, the instance still ends, without `links.next`, and the engine logs why.

The next instance is a journey of its own: its history starts with `start`, its health counts it as started, and the ending journey's outcome stays its own. A renderer that is shown an instance with `links.next` takes the person there.

### Calling another journey

A state can call another journey, wait for it to end, and go on by how it ended. The called journey is a journey like any other, so it can also be started on its own, and several journeys can call it.

```json
"composing": {
  "call": {
    "journey": "J-019",
    "context": { "identity": "identity" },
    "on": {
      "success": { "target": "choose-folder", "context": { "mail.folder": "mail.folder" } },
      "abandoned": "choose-folder"
    },
    "onError": "compose-unavailable"
  }
}
```

| Field | Holds |
| --- | --- |
| `journey` | The journey to call |
| `context` | Optional: what it starts with, as paths in its context mapped to paths in this one's, as in `then` |
| `on` | For each `outcome` the journey's final states have, the state to go on to, or an object with `target` and optionally `context`: paths in this journey's context mapped to paths in the called one's. A path with no value, or `null`, is left out |
| `onError` | Where to go when the journey cannot start, or ends in an outcome not in `on`, as one that has changed since the caller's version was loaded may |

A call state has nothing else: no view, title, transitions or `load`. A stage may hold it.

**Calling.** When a transition comes to rest in the state, the engine starts the called instance as `POST /journeys/{id}/instances` would, with the same channel and `Journey-Client`, on the journey's current version, before it saves the transition. When it cannot start, the engine logs why and the instance rests in `onError` instead, in the same transition.

**Waiting.** The caller's representation has `view` `null`, no actions, and `links.call`, the called instance's URL. It takes no events, not even those of `anyState`: they are `409 event-not-allowed`. Its own timer runs on, so a caller never waits longer than its journey allows; when it fires, the caller moves on, and the called instance no longer has anyone waiting for it.

**Returning.** When the called instance ends, by an event or a timer, and its transition is saved, the engine moves the caller on: it copies the values, takes the outcome's `target`, follows decisions and runs `load`, as for any transition. This is done before the event that ended the called instance is answered. That answer has `links.return`, the caller's URL. The caller's history and analytics have it as the event `return:<outcome>`, such as `return:success`, with the channel and client of the event that ended the called instance.

The two saves are separate. If the second fails, such as when a provider without `onLoadError` does or the process stops in between, the caller still waits, and the timer sweeper of any engine process tries again until it goes on. Until then a client that follows `links.return` finds `links.call` leading back, and should say the journey is unavailable for now rather than follow it again.

An instance that was called goes back instead of on: the `then` of the final state it ends in is not followed. A called journey may call others. Each instance keeps its own history, version, timer and health; the time a caller waits counts towards its own time to finish.

**In a client.** A renderer follows `links.next`, `links.call` and `links.return` to the instance that has a step to show.

### Providers for J-902

J-902, in [`conformance/journeys`](../conformance/journeys/J-902.json), checks loading. Its initial context may set `mode`, which the `unavailable` step's field can change.

| Name | Rule |
| --- | --- |
| `conformance.count` | Returns `{ "loaded": { "count": <loaded.count + 1> } }`, counting from 0. Fails when `mode` is `fail-start` |
| `conformance.check` | Returns `{ "loaded": { "checked": true } }`. Fails when `mode` is `fail` |

### Guards and side effects for J-910

J-910 and J-911, in [`conformance/journeys`](../conformance/journeys), check signing in and out. They run only in the conformance suite: `conformance.signIn` believes whatever name it is given.

| Name | Rule |
| --- | --- |
| `conformance.signIn` | Signs the session in as the user in `who`, with the level in `level`, and returns `{ "signedIn": true }`. Fails without a session. With `level` `slow` it takes 0.1 s, and with `too-slow` 1 s, longer than the suite's `INVOKE_TIMEOUT_MS` |
| `conformance.signOut` | Signs the session out, if there is one |
| `signedInRecently` | The session signed in less than 3 s ago |
| `signedInStrongly` | The session's level is `strong` |

### Side effect for J-916

J-916, in [`conformance/journeys`](../conformance/journeys/J-916.json), checks [erasure](#erasure), only in the conformance suite: `conformance.erase` erases the user in `user`, or without one the instance in `instance`, whoever asks, and returns `{ "result": <the answer> }`.

### Side effect for J-921

J-921, in [`conformance/journeys`](../conformance/journeys/J-921.json), checks [gradual release](#gradual-release), only in the conformance suite, with J-919, its candidate in [`conformance/candidates`](../conformance/candidates/J-919.json), and J-920, which leads to it. `conformance.release` gives the candidate of `journey` the `share`, with `by` and `reason`, whoever asks, and returns `{ "result": <the answer> }`, with the changes without their times.

### Guards and side effects for J-014

The journey file names guards and side effects; each engine implements them as named functions.

| Name | Rule |
| --- | --- |
| `clientIsValid` | `client.name` is not blank and `client.email` looks like `a@b.c` |
| `invoiceHasLines` | `invoice.lines` is a non-empty array |
| `invoiceIsComplete` | `invoice.amount` is a number above zero and `invoice.dueDate` is set |
| `invoices.send` | A stand-in for the invoicing service. Fails when the client's email domain is `fail.example`; otherwise returns `{ "invoice": { "status": "sent" } }` |

### Guards and side effects for J-015

J-015 identifies the user against a simulated BankID service that follows the shape of BankID's relying party API: start an order, then collect its status every two seconds until it completes or fails. Nothing talks to the real BankID. The simulator keeps no state of its own: everything is in the instance's `bankid` context, so all three engines answer alike.

| Name | Rule |
| --- | --- |
| `bankidComplete` | `bankid.status` is `complete` |
| `bankidFailed` | `bankid.status` is `failed` |
| `bankid.auth` | Starts an order. Returns `{ "bankid": { "orderRef", "qrStartToken", "polls": 0, "status": "pending", "hintCode": "outstandingTransaction", "qr" } }` with two new random UUIDs, and `"identity": null` |
| `bankid.collect` | Adds one to `bankid.polls` and returns the order's status for that poll, below, with a new `qr` |
| `bankid.cancel` | Returns `{ "bankid": { "status": "cancelled", "hintCode": null, "qr": null } }` |

`bankid.collect` follows `bankid.scenario`, which only the initial context can set. It defaults to `complete`:

| Poll | `complete`, `otherPerson` | `userCancel`, `expiredTransaction`, `startFailed`, `certificateErr` | `error` | `slow` |
| --- | --- | --- | --- | --- |
| 1 | `pending`, hint `outstandingTransaction` | the same | the same | the same |
| 2 | `pending`, hint `userSign` | `failed`, with the scenario as the hint | fails, as when the service cannot be reached | as `complete`, after 60 seconds, so it times out |
| 3 | `complete`, hint `null`, and `identity` | | |

The completed order returns who approved it, and signs the session in, when there is one, with the level `bankid`:

| Scenario | User id | `identity` |
| --- | --- | --- |
| `complete` | `test-testsson` | `{ "personalNumber": "190001010000", "name": "Test Testsson", "givenName": "Test", "surname": "Testsson" }` |
| `otherPerson` | `prov-provsson` | `{ "personalNumber": "190001020000", "name": "Prov Provsson", "givenName": "Prov", "surname": "Provsson" }` |

A session that already has another user keeps them: the order is `failed` instead, with the hint `otherUser` and no `identity`.

The QR code changes on every poll, as BankID's animated QR code does each second: `qr` is `bankid.<qrStartToken>.<time>.<authCode>`, where `time` is `polls × 2` and `authCode` is the lowercase hex HMAC-SHA256 of `time` as decimal text, keyed with the order's secret. The secret is the lowercase hex HMAC-SHA256 of `orderRef`, keyed with the text `journey-atlas-bankid-simulator`. The secret is never stored in the context.

### Guards and side effects for J-016 and J-017

J-016 screens a new customer's answers against a simulated sanctions and PEP screening service, and J-017 opens a case with a simulated anti-money-laundering case service. Neither keeps state: everything is in the instance's context, so all three engines answer alike. Text counts as given when it is a string that is not only whitespace.

| Name | Rule |
| --- | --- |
| `customerIsComplete` | `customer.occupation`, `customer.address`, `customer.postalCode`, `customer.city` and `customer.taxCountry` are given |
| `usageIsComplete` | `customer.purpose` and `customer.sourceOfFunds` are given, and `customer.monthlyIncoming` is a number, zero or more |
| `pepRoleGiven` | `customer.pepRole` is given |
| `screeningCleared` | `screening.status` is `cleared` |
| `screeningNeedsReview` | `screening.status` is `review` |
| `explanationIsComplete` | `explanation.origin` and `explanation.details` are given |
| `kyc.screen` | Follows `screening.scenario`, which only the initial context can set, `auto` by default. `error` fails, as when the service cannot be reached. `match` returns `{ "screening": { "status": "match" } }`. `auto` returns `"review"` when `customer.pepRole` is given or `customer.monthlyIncoming` is more than 250000, and `"cleared"` otherwise |
| `aml.submit` | Fails when `amlCase.scenario`, which only the initial context can set, is `error`. Otherwise returns `{ "amlCase": { "status": "submitted", "caseId" } }`, where `caseId` is `AML-` and eight random uppercase hex digits |
| `aml.report` | Returns `{ "amlCase": { "status": "reported" } }` |

### Guards and side effects for J-018

J-018 is a mailbox against a simulated mail service. The mailbox is in the instance's context, in `mail.messages`: every message, as `{ "id", "folder", "from", "to", "subject", "date", "unread", "body" }`, where `folder` is `inbox`, `sent`, `archive` or `trash`. When the context has no `mail.messages` array, the providers and side effects start from the same sample mailbox of nine messages, written out in each host: `m-1` to `m-4` in the inbox, `m-1` and `m-2` unread; `m-5` and `m-6` sent; `m-7` and `m-8` archived; and `m-9`, unread, in the trash. The message being acted on is the one whose `id` is `mail.open`.

| Name | Rule |
| --- | --- |
| `mail.mailbox` | The folder is `mail.folder` when it is one of the four, and `inbox` otherwise. Returns `{ "mail": { "messages", "folder", "list", "unread", "signedIn" } }`. `list` is the folder's messages, newest `date` first and then by `id`, each as `{ "id", "title", "subtitle", "text", "date", "unread" }`: `title` is `to` in `sent` and `from` elsewhere, `subtitle` is `subject`, and `text` is `body` with each run of spaces and line breaks made one space, and none at either end. `unread` counts the unread messages in each of the four folders. `signedIn` is `yes` when `identity.name` is given, as when J-015 hands over who was identified, and `no` otherwise |
| `mail.message` | Fails when no message is `mail.open`. Otherwise marks it read, and returns `messages`, `message`: the message without `unread`, and `unread` counted again as `mail.mailbox` counts it |
| `mail.archive` | Fails when `mail.scenario`, which only the initial context can set, is `error`, or when no message is `mail.open`. Otherwise moves it to `archive`, where it stays if it is there already, and returns `messages` |
| `mail.delete` | Fails as `mail.archive` does. Otherwise moves the message to `trash`, or removes it when it is there already, and returns `messages` |
| `draftIsComplete` | `mail.draft.to` and `mail.draft.subject` are filled |
| `folderIsSent`, `folderIsArchive`, `folderIsTrash` | `mail.folder` is `sent`, `archive` or `trash` |
| `mail.send` | Fails when `mail.scenario` is `error`. Otherwise adds a message to `sent`: its `id` is `m-` and one more than the highest number among the ids, `from` is `identity.name` when it is filled and `Kim Berg` otherwise, `to`, `subject` and `body` are `mail.draft`'s, each without spaces at either end and empty when missing, `date` is today's in UTC, and `unread` is `false`. Returns `messages`, `folder` `sent` and `draft` `null` |
| `mail.discard` | Returns `draft` `null` |
