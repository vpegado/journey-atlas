# Runtime engines

Three independent implementations of the journey runtime described in [Architecture](../docs/design/Architecture.md#runtime-engine), one per stack. Each one loads the same journey files, component schemas and copy catalog, and serves the same journey API. The [conformance suite](../conformance/) checks that they behave the same.

| Engine | Interpreter | HTTP | Instance state | Default port |
| --- | --- | --- | --- | --- |
| [Node](node/) | XState v5, driven through its pure `transition` function, in TypeScript | `node:http` | SQLite (`node:sqlite`) | 4001 |
| [Elixir](elixir/) | Own interpreter, one `gen_statem` process per instance | Plug on Bandit | SQLite (Exqlite) | 4002 |
| [Java](java/) | Own interpreter in Spring Boot | Spring Web MVC | SQLite (JDBC) | 4003 |

Journey state lives in a plain database, as Architecture.md describes for version one. Timers are durable: each instance stores its next deadline, and a sweeper fires due timers, including after a restart. Restate, Temporal or Oban can replace the store and the sweeper later without changing the API.

Toolchains are pinned in the repository's [`mise.toml`](../mise.toml). Run `mise install` once, then see each engine's README. To check an engine against the contract, run `conformance/run.sh node`, `elixir` or `java`.

[`journeys/J-014.json`](../journeys/J-014.json) is the annotated journey from [Reference](../docs/design/Reference.md), with two additions that make it runnable. A `MoneyField` on Create invoice sets `invoice.amount`, which the `invoiceIsComplete` guard and the sent message need but nothing in the original set. The sent message also names its arguments' context paths.

## Configuration

All three read the same environment variables. Paths are relative to the repository root unless absolute.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | per engine | HTTP port |
| `JOURNEY_DIRS` | `journeys` | Colon-separated folders of journey files (`*.json`) |
| `COPY_FILES` | `copy/catalog.json` | Colon-separated copy catalog files, merged in order |
| `SCHEMA_DIR` | `schemas/components` | Folder of component schemas |
| `DATABASE` | `engines/<engine>/data/atlas.db` | SQLite file |
| `ANALYTICS_LOG` | `engines/<engine>/data/analytics.ndjson` | Analytics events, one JSON object per line; `-` for stdout |
| `TIMER_POLL_MS` | `1000` | How often the timer sweeper looks for due deadlines |
| `DEFAULT_LOCALE` | `en` | Product default locale, used when no requested language is supported |

## Contract

### Loading and validation

At startup an engine loads every journey and validates it. Any error stops the engine, so the same checks can run in CI. A journey fails validation when:

- `id`, `version`, `locales` or `machine.initial` are missing, or the initial state does not exist.
- A transition, `onError` or `anyState` target names an unknown state.
- A guard is not declared in `machine.guards`, or the engine has no implementation for it.
- An `invoke` names a side effect the engine does not implement.
- A non-final state has no transitions (a dead end), a final state has transitions, or a state cannot be reached from the initial state.
- A decision state (one with `always`) also has `on`, a `view` or `type: "final"`, is the initial state, has an entry with `invoke`, or has a guard on its last entry. Decision states that lead to each other through `always` in a loop also fail.
- A view uses an unknown component or a major version the schema does not have, lacks a required prop, has an unknown prop, a prop of the wrong type, a nested component of the wrong kind, or children that are not allowed or too few.
- A button's `action` is not a transition of its state.
- A copy key is missing from the catalog, or, for `golden` and `core` journeys, is missing in any of the journey's locales.
- An `anyState` timer's `after` is not an ISO 8601 duration made of weeks, days, hours, minutes and seconds.

Every journey version an engine loads is also stored in the database. An instance runs on the version it started on for its whole life, even after the file moves to a newer version.

### Transitions

A transition is written as a target name, or as an object with `target`, and optionally `guard`, `invoke` and `onError`. `anyState` entries with `after` are timers; entries without it are events allowed in every non-final state.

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
3. If `e` is not in `s.on` or a non-timer `anyState` entry: `409 event-not-allowed`. Timers cannot be fired by clients.
4. The request body is a JSON object of bind path to value, such as `{"client.name": "Acme AB"}`. Each key must be the `bind` of an input component in the current view, and each value must match that component's input type (`string`, `number`, `date` as `YYYY-MM-DD`, `array`). A field with `required: true` must be non-empty. Otherwise `422 invalid-input` with `errors`. Valid values are written into a copy of the context.
5. The guard is evaluated on that copy. If it fails: `422 guard-failed`, and nothing is saved.
6. If the transition names `invoke`, the side effect runs with the copy. On success its result is merged into the context and the instance moves to `target`. On failure it moves to `onError`, or, without one, the engine answers `502 invoke-failed` and saves nothing.
7. If the new state is a decision state, its `always` entries pick the state the instance rests in, as above.
8. The new state, context and version are saved, one history entry and one analytics event are written, and the timeout deadline is reset (or cleared in a final state).

The response is the new state's representation.

### Representation

`application/vnd.journey-atlas+json; version=1`, also returned for `Accept: application/json` or `*/*`. Any other `Accept` gets `406 not-acceptable`.

| Field | Holds |
| --- | --- |
| `journey`, `version` | Journey id and the version the instance runs on |
| `instance` | Instance id |
| `state` | Current state |
| `outcome` | Only in a final state: its outcome |
| `view` | The state's view with every copy key resolved, or `null` |
| `context` | The instance's context |
| `actions` | Available transitions, each `{ "method": "POST", "href": … }` |
| `links` | `self`, `journey` and `history` |

An action is listed when its guard passes on the current context. If the current view has input fields, a guarded action is listed anyway, because the submitted values decide the guard, and it is checked again when the event arrives. Final states have no actions.

Headers: `ETag: "v<n>"` where `n` starts at 1 and grows by one per transition, `Content-Language`, and `Vary: Accept-Language`.

### Copy

- **Locale.** `Accept-Language` entries are tried in weight order. Each tries an exact match among the journey's `locales`, then its language alone (`sv-SE` → `sv`). If none match, `DEFAULT_LOCALE` is used if the journey supports it, else the journey's first locale.
- **Channel.** The optional `Journey-Channel` header names the requesting channel, such as `web`, `ios` or `voice`. A catalog entry's `variants.<channel>.<locale>` wins over its base text. The channel is also recorded on history entries and analytics events; without the header it is `unknown`.
- **Fallback.** A key missing in the chosen locale falls back to the default locale, then to the key itself.
- **Arguments.** A text prop is `{ "key": …, "args": { "name": "context.path" } }`. Arguments are read from the context by path.
- **Messages.** An ICU MessageFormat subset: `{name}`, `{name, plural, =N {…} one {…} other {…}}` with `#`, and `{name, select, a {…} other {…}}`, nested freely. The plural category is `one` when the number is exactly 1, otherwise `other`, which is correct for English, Swedish and other Germanic languages. Apostrophes are literal. An argument that is missing stays as `{name}`.

### Endpoints

| Method and path | Result |
| --- | --- |
| `GET /journeys` | `{ "journeys": [ { "id", "name", "version", "links" } ] }` |
| `GET /journeys/{id}` | Journey summary: `id`, `name`, `version`, `tier`, `channels`, `locales`, `initial`, `states`, `links` |
| `POST /journeys/{id}/instances` | Starts an instance. Optional body: initial context, whose top-level keys must be declared in the journey's `context`. `201`, `Location`, representation |
| `GET /journeys/{id}/instances/{iid}` | Representation |
| `POST /journeys/{id}/instances/{iid}/events/{event}` | Applies an event, as above |
| `GET /journeys/{id}/instances/{iid}/history` | `{ "entries": [ { "seq", "event", "from", "to", "channel", "at" } ] }`, starting with `start` |

Errors are `application/problem+json`: `{ "type": "https://atlas.example.com/problems/<slug>", "title", "status", "detail" }`, plus `errors` for `invalid-input` and `guard` for `guard-failed`. The slugs are `not-found`, `method-not-allowed`, `not-acceptable`, `bad-request`, `invalid-context`, `journey-finished`, `event-not-allowed`, `invalid-input`, `guard-failed` and `invoke-failed`.

### Analytics

One JSON line per transition, including the start of an instance and fired timers:

```json
{ "name": "J-014.confirm-details.send", "journey": "J-014", "journeyVersion": 7, "instance": "…",
  "event": "send", "from": "confirm-details", "to": "invoice-sent", "outcome": "success",
  "channel": "web", "at": "2026-12-09T10:00:00.000Z" }
```

`outcome` is `null` unless `to` is a final state.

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

| Poll | `complete` | `userCancel`, `expiredTransaction`, `startFailed`, `certificateErr` | `error` |
| --- | --- | --- | --- |
| 1 | `pending`, hint `outstandingTransaction` | the same | the same |
| 2 | `pending`, hint `userSign` | `failed`, with the scenario as the hint | fails, as when the service cannot be reached |
| 3 | `complete`, hint `null`, and `identity` | | |

The completed order returns `"identity": { "personalNumber": "190001010000", "name": "Test Testsson", "givenName": "Test", "surname": "Testsson" }`.

The QR code changes on every poll, as BankID's animated QR code does each second: `qr` is `bankid.<qrStartToken>.<time>.<authCode>`, where `time` is `polls × 2` and `authCode` is the lowercase hex HMAC-SHA256 of `time` as decimal text, keyed with the order's secret. The secret is the lowercase hex HMAC-SHA256 of `orderRef`, keyed with the text `journey-atlas-bankid-simulator`. The secret is never stored in the context.
