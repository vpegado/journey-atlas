# Elixir engine

The Erlang/Elixir option from [Architecture](../../docs/design/Architecture.md#runtime-engine): our own interpreter, with one `gen_statem` process per active instance. The process state is the journey state, events reach it as calls and apply one at a time, and every transition is saved to Postgres before the reply. A process starts with its instance, stops as soon as its journey finishes or after a minute without events, and is started again from the database on the next one. Events to a finished journey are answered without starting a process. A running process also publishes its instance in the instance registry when it starts and before each reply, so reads of an active instance come from there, not from the database, and do not wait for an event in progress. The store is a pool of Postgres connections, one per scheduler.

```sh
mix deps.get
mix run --no-halt     # http://localhost:4002
mix atlas.validate    # check journeys, schemas and copy, as CI would
mix test              # unit tests (does not start the server)
```

Dependencies: Plug on Bandit for HTTP, and Postgrex for Postgres. JSON uses Elixir's built-in `JSON` module.

| Module | Role |
| --- | --- |
| `JourneyAtlas.Journeys` | Compiles and validates a journey |
| `JourneyAtlas.Schemas` | Validates views against the component schemas |
| `JourneyAtlas.Copy`, `JourneyAtlas.Icu` | Copy catalog, locale negotiation, ICU message subset |
| `JourneyAtlas.Engine` | Transition rules, timers, representation, analytics |
| `JourneyAtlas.Instance` | The `gen_statem` for one instance |
| `JourneyAtlas.Timers` | Sweeper that fires due timers through each instance's process |
| `JourneyAtlas.Handlers` | Guards and side effects that journeys name |
| `JourneyAtlas.Store` | Postgres tables shared by all engines |
| `JourneyAtlas.Changes` | Change streams: announces saved transitions, and listens for those of any engine process |
| `JourneyAtlas.Router` | Journey API |

**Differences from the design:**

- **Plug instead of Phoenix.** The JSON API needs only a router. Changes reach open channels as server-sent events, through Postgres notifications that every engine shares, so they need neither Phoenix PubSub nor channels.
- **A timer sweeper instead of Oban.** Deadlines live in the `instances` table and a sweeper fires them, so long timers survive restarts and stopped processes. Now that the engine uses Postgres, Oban can take this over.
