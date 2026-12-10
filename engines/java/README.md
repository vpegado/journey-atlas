# Java engine

The Java/Spring option from [Architecture](../../docs/design/Architecture.md#runtime-engine): our own interpreter, written from scratch, in Spring Boot 4. Events on one instance apply one at a time under a lock striped by instance id, and saves also check the instance's version, as in the other engines. Reads and saves borrow one of a pool of Postgres connections, one per CPU, and each save is one statement.

```sh
mvn package                                    # builds target/journey-atlas-engine.jar and runs unit tests
java -jar target/journey-atlas-engine.jar      # http://localhost:4003
java -jar target/journey-atlas-engine.jar --validate
```

Run it from inside the repository, or set `ATLAS_ROOT` to the repository root, because the default paths are relative to the root. Requires Java 25. Dependencies: Spring Web MVC and the PostgreSQL JDBC driver.

| Class | Role |
| --- | --- |
| `JourneyCompiler`, `Journey` | Compiles and validates a journey |
| `Schemas` | Validates views against the component schemas |
| `Copy`, `Icu` | Copy catalog, locale negotiation, ICU message subset |
| `Engine` | Transition rules, timers, representation, analytics |
| `Handlers` | Guards and side effects that journeys name |
| `Store` | Postgres tables shared by all engines |
| `Changes` | Change streams, with Spring's `SseEmitter`: announces saved transitions, and listens for those of any engine process |
| `JourneyController` | Journey API |
| `Application` | Validates journeys before Spring starts, then starts the API and the timer sweeper |

JSON is handled as plain maps and lists, and the controller writes responses itself, so Spring's content negotiation cannot change the media type or error bodies the contract requires.

**Not yet:** Restate or Temporal. Restate virtual objects would replace the striped lock, `Store` and the sweeper with keyed state and durable timers, behind the same API.
