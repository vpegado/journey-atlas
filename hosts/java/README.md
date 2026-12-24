# Java host

This repository's own project on the [Java engine library](../../engines/java/): a Spring Boot application that serves the journeys in [`journeys/`](../../journeys/) with the design system's component schemas in [`schemas/components/`](../../schemas/components/), the copy in [`copy/`](../../copy/), and the guards, side effects and providers for this repository's journeys. It is also an example of a host: a project of your own would replace each of these with its own.

| Class | Role |
| --- | --- |
| `Config` | Reads the [environment variables](../../engines/README.md#configuration) shared by every engine in this repository |
| `Handlers` | Guards, side effects and providers for this repository's journeys, as [engines/README.md](../../engines/README.md#guards-and-side-effects-for-j-014) describes them |
| `Application` | Validates the journeys before Spring starts, and with `--validate` also the [release order](../../design-system/README.md#release-order), so `--validate` needs no server, then defines the `JourneyAtlas` bean that the engine's auto-configuration serves |

```sh
(cd ../../engines/java && mvn install)       # the engine, into the local Maven repository
mvn package                                  # builds target/journey-atlas-host.jar and runs its test
java -jar target/journey-atlas-host.jar      # http://localhost:4003
java -jar target/journey-atlas-host.jar --validate
```

Run it from inside the repository, or set `ATLAS_ROOT` to the repository root, because the default paths are relative to the root. Requires Java 25.

People reach only their own journeys: the host issues [session tokens](../../engines/README.md#tokens), which the renderers carry. To try the API by hand without them, set `SESSIONS=open`.
