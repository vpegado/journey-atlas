# Elixir engine

The Erlang/Elixir option from [Architecture](../../docs/design/Architecture.md#runtime-engine): our own interpreter, with one `gen_statem` process per active instance. The process state is the journey state, events reach it as calls and apply one at a time, and every transition is saved to SQLite before the reply. A process stops as soon as its journey finishes, or after a minute without events, and is started again from the database on the next one. Events to a finished journey are answered without starting a process. One `Store` process owns the connection that writes; reads go to one of several reader processes, one per scheduler, each with its own read-only connection.

```sh
mix deps.get
mix run --no-halt     # http://localhost:4002
mix atlas.validate    # check journeys, schemas and copy, as CI would
mix test              # unit tests (does not start the server)
```

Dependencies: Plug on Bandit for HTTP, and Exqlite for SQLite. JSON uses Elixir's built-in `JSON` module.

| Module | Role |
| --- | --- |
| `JourneyAtlas.Journeys` | Compiles and validates a journey |
| `JourneyAtlas.Schemas` | Validates views against the component schemas |
| `JourneyAtlas.Copy`, `JourneyAtlas.Icu` | Copy catalog, locale negotiation, ICU message subset |
| `JourneyAtlas.Engine` | Transition rules, timers, representation, analytics |
| `JourneyAtlas.Instance` | The `gen_statem` for one instance |
| `JourneyAtlas.Timers` | Sweeper that fires due timers through each instance's process |
| `JourneyAtlas.Handlers` | Guards and side effects that journeys name |
| `JourneyAtlas.Store` | SQLite tables shared by all engines |
| `JourneyAtlas.Router` | Journey API |

**Differences from the design:**

- **Plug instead of Phoenix.** The JSON API needs only a router. Phoenix becomes worth adding with real-time push to open channels, through Phoenix PubSub and channels.
- **A timer sweeper instead of Oban.** Deadlines live in the `instances` table and a sweeper fires them, so long timers survive restarts and stopped processes without Postgres. Oban can take this over when the engine moves to Postgres.
