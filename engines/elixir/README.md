# Elixir engine

`journey_atlas`: the journey runtime as a Mix library. A host project provides everything that is particular to it: the journeys, its design system's component schemas, its copy, the guards, side effects and context data providers the journeys name, and a Postgres database. It adds the engine to its supervision tree and mounts `JourneyAtlas.Plug` in its router. The engine follows the [contract](../README.md#contract) shared by all three engines.

The Erlang/Elixir option from [Architecture](../../docs/design/Architecture.md#runtime-engine): our own interpreter, with one `gen_statem` process per active instance. The process state is the journey state, events reach it as calls and apply one at a time, and every transition is saved to Postgres before the reply. A process starts with its instance, stops as soon as its journey finishes or after a minute without events, and is started again from the database on the next one. Events to a finished journey are answered without starting a process. A running process also publishes its instance in the instance registry when it starts and before each reply, so reads of an active instance come from there, not from the database, and do not wait for an event in progress. The store is a pool of Postgres connections, one per scheduler.

This repository's own host, which serves J-014 to J-019 with the design system in this repository, is in [`hosts/elixir`](../../hosts/elixir/).

## Using it in a project

```elixir
# mix.exs
{:journey_atlas, path: "../journey-atlas/engines/elixir"}   # or git: …, sparse: "engines/elixir"
```

```elixir
# lib/my_app/application.ex
children = [
  {JourneyAtlas,
   journeys: JourneyAtlas.Files.read_journey_dirs(["priv/journeys"]),
   components: JourneyAtlas.Files.read_json_dir("priv/design_system/schemas"),
   copy: JourneyAtlas.Files.read_copy_files(["priv/copy/en.json", "priv/copy/sv.json"]),
   guards: %{"hasFunds" => fn ctx -> (get_in(ctx, ["account", "balance"]) || 0) > 0 end},
   services: %{"payments.send" => &MyApp.Payments.send/1},
   providers: %{"accounts.balance" => &MyApp.Accounts.balance/1},
   database_url: System.fetch_env!("DATABASE_URL"),
   base_path: "/journeys-api",
   identify: &MyApp.Sessions.identify/1,
   analytics: {:file, "log/analytics.ndjson"}},
  MyAppWeb.Endpoint
]
```

```elixir
# A side effect or a provider gets the context and returns what to merge into it.
def balance(ctx) do
  case Req.get("https://accounts.internal/#{ctx["accountId"]}", retry: false) do
    {:ok, %{status: 200, body: account}} -> {:ok, %{"account" => account}}
    {:ok, %{status: status}} -> {:error, "accounts answered #{status}"}
    {:error, e} -> {:error, Exception.message(e)}
  end
end
```

Mount the API with `forward "/journeys-api", JourneyAtlas.Plug` in a Phoenix router or `forward "/journeys-api", to: JourneyAtlas.Plug` in a `Plug.Router`, or put `plug JourneyAtlas.Plug` in a pipeline. The plug answers and halts for paths under the base path, which it strips when the host has not, and leaves every other path to the rest of the pipeline. With `plug JourneyAtlas.Plug, pass_through: false` it answers other paths 404 itself, for a host that serves only the engine. Links in its answers start with `:base_path`.

A journey that does not validate stops `JourneyAtlas` from starting, with `{:error, {:invalid_journeys, errors}}`. `JourneyAtlas.compile/1` runs the same checks without a database, for CI. One engine runs per node, because its processes and tables have fixed names.

### What the host provides

| Option | What it is |
| --- | --- |
| `:journeys` | Journey definitions, as decoded JSON, or as `{source, definition}`, where `source` prefixes the definition's validation errors. `JourneyAtlas.Files.read_journey_dirs/1` reads every `*.json` in the folders |
| `:candidates` | Candidate versions of those journeys, at most one of each, which get the share of new instances you give them with `JourneyAtlas.Engine.release/2`. Default none. See [Gradual release](../README.md#gradual-release) |
| `:components` | The component schemas of your design system, as decoded JSON in the format of [`schemas/component.schema.json`](../../schemas/component.schema.json). Views are validated against these and nothing else. `JourneyAtlas.Files.read_json_dir/1` reads a folder of them |
| `:copy` | Copy catalogs, merged in order. `JourneyAtlas.Files.read_copy_files/1` reads them |
| `:guards` | `fn context -> boolean end` or `fn context, session -> boolean end`, by the names journeys use in `guard`. `session` is who acts or reads, or nil |
| `:services` | Side effects, by the names transitions use in `invoke`: `fn context -> {:ok, map} \| {:error, reason} end`. Raising fails them too. One that takes `fn context, session` can sign it in or out: see [Sessions and access](../README.md#sessions-and-access) |
| `:providers` | Context data providers, by the names states use in `load`, with the same contract |
| `:database_url` | Postgres, where instances live. The engine creates its tables |

### Other options

| Option | Default | Meaning |
| --- | --- | --- |
| `:base_path` | `""` | The path the API is served under |
| `:default_locale` | `"en"` | Used when no requested language is supported |
| `:identify` | `nil` | Required, unless `:open` is true. `fn conn -> %{session: id, user: id \| nil} \| nil end`: turns sessions on, so people reach only their own instances. See [Sessions and access](../README.md#sessions-and-access) |
| `:open` | `false` | `true` in place of `:identify`: anyone who can reach the API may use any instance. The engine does not start without one of the two |
| `:access` | own instances | With sessions on, `fn %{action: _, caller: _, instance: _} -> boolean end`: who may read and act on an instance |
| `:health_access` | none | With sessions on, `fn conn -> boolean end`: who may read `/health` |
| `:on_sign_in` | none | With sessions on, `fn conn, session -> [{header, value}] end`: called once a step that signed its session in is saved. The headers go with the answer, such as the token that replaces the old one |
| `:analytics` | `nil` | Where one event per transition goes: `nil`, `:stdout`, `{:file, path}` or a function that takes the event |
| `:coverage` | none | A function returning analytics events from test runs, for the health dashboard. `fn -> JourneyAtlas.Files.read_ndjson(files) end` reads them from files |
| `:inspector` | `false` | Whether to serve the inspector's and the journey editor's endpoints, which show how journeys work inside; see [Inspector](../README.md#inspector) |
| `:journey_sources`, `:copy_sources` | `[]` | The journey and copy files as read, `%{"path", "text"}`, for the journey editor; see [Authoring](../README.md#authoring) |
| `:supported_apps` | `nil` | The oldest supported apps, for the journey editor |
| `:invoke_timeout_ms` | `10000` | How long a side effect or a provider may run |
| `:sweep_timers` | `true` | Whether this node fires due timers |
| `:timer_poll_ms` | `1000` | How often due timers are looked for |
| `:install` | `true` | Whether to create the tables and store every journey version before serving |

`JourneyAtlas.Engine` starts instances, applies events and reads them without HTTP: `start/5`, `fire/5`, `get!/2`, `history/2` and `representation/3`. These do not check access; `open_session!/1` and `authorize!/4` do what the plug does with a caller, and return the session to pass to `fire/5`. `sign_in!/2` and `sign_out/1` sign a session in and out.

## Developing it

```sh
mix deps.get
mix test              # unit tests, and the engine against a fixture design system on the local Postgres
```

`mix test` needs the local Postgres (`engines/postgres.sh start`), or a server in `DATABASE_URL`: the tests create throwaway databases on it. [`test/support/fixture.ex`](test/support/fixture.ex) is a small host of the tests' own, with a three-component design system that is not this repository's. Dependencies: Plug and Postgrex. JSON uses Elixir's built-in `JSON` module.

| Module | Role |
| --- | --- |
| `JourneyAtlas` | The public API: the supervisor a host starts, and `compile/1` |
| `JourneyAtlas.Plug` | The journey API, to mount in the host's router |
| `JourneyAtlas.Files` | Helpers for hosts that keep journeys, schemas, copy and analytics in files |
| `JourneyAtlas.Journeys` | Compiles and validates a journey |
| `JourneyAtlas.Schemas` | Validates views against the host's component schemas |
| `JourneyAtlas.Copy`, `JourneyAtlas.Icu` | Copy catalog, locale negotiation, ICU message subset |
| `JourneyAtlas.Engine` | Transition rules, providers, timers, representation, analytics |
| `JourneyAtlas.Instance` | The `gen_statem` for one instance |
| `JourneyAtlas.Timers` | Sweeper that fires due timers through each instance's process |
| `JourneyAtlas.Store` | Postgres tables shared by all engines |
| `JourneyAtlas.Changes` | Change streams: announces saved transitions, and listens for those of any engine process |
| `JourneyAtlas.Router` | The endpoints behind the plug |

**Differences from the design:**

- **Plug instead of Phoenix.** The JSON API needs only a router, which a Phoenix host can forward to. Changes reach open channels as server-sent events, through Postgres notifications that every engine shares, so they need neither Phoenix PubSub nor channels.
- **A timer sweeper instead of Oban.** Deadlines live in the `instances` table and a sweeper fires them, so long timers survive restarts and stopped processes. Now that the engine uses Postgres, Oban can take this over.
