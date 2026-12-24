# Elixir host

This repository's own project on the [Elixir engine library](../../engines/elixir/): it serves the journeys in [`journeys/`](../../journeys/) with the design system's component schemas in [`schemas/components/`](../../schemas/components/), the copy in [`copy/`](../../copy/), and the guards, side effects and providers for this repository's journeys. It is also an example of a host: a project of your own would replace each of these with its own.

| Module | Role |
| --- | --- |
| `JourneyAtlasHost.Config` | Reads the [environment variables](../../engines/README.md#configuration) shared by every engine in this repository |
| `JourneyAtlasHost.Handlers` | Guards, side effects and providers for this repository's journeys, as [engines/README.md](../../engines/README.md#guards-and-side-effects-for-j-014) describes them |
| `JourneyAtlasHost` | Reads the journeys, schemas and copy from the repository |
| `JourneyAtlasHost.Application` | Validates the journeys, then starts the engine and serves it with Bandit |
| `mix atlas.validate` | Checks journeys, schemas, copy and [release order](../../design-system/README.md#release-order) without starting anything, as CI would |

```sh
mix deps.get          # the engine comes from engines/elixir as a path dependency
mix run --no-halt     # http://localhost:4002
mix atlas.validate
mix test              # the repository's journeys compile (does not start the server)
```

People reach only their own journeys: the host issues [session tokens](../../engines/README.md#tokens), which the renderers carry. To try the API by hand without them, set `SESSIONS=open`.
