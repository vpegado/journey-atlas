# Java engine

`journeyatlas:journey-atlas-engine`: the journey runtime as a library for Spring Boot 4. A host project provides everything that is particular to it: the journeys, its design system's component schemas, its copy, the guards, side effects and context data providers the journeys name, and a Postgres database. It defines a `JourneyAtlas` bean, and the library's auto-configuration serves the journey API in the host's application. The engine follows the [contract](../README.md#contract) shared by all three engines.

The Java/Spring option from [Architecture](../../docs/design/Architecture.md#runtime-engine): our own interpreter, written from scratch. Events on one instance apply one at a time under a lock striped by instance id, and saves also check the instance's version, as in the other engines. Reads and saves borrow one of a pool of Postgres connections, one per CPU, and each save is one statement.

This repository's own host, which serves J-014 to J-019 with the design system in this repository, is in [`hosts/java`](../../hosts/java/).

## Using it in a project

<!-- x-release-please-start-version -->
```xml
<dependency>
  <groupId>journeyatlas</groupId>
  <artifactId>journey-atlas-engine</artifactId>
  <version>0.26.0</version>
</dependency>
```
<!-- x-release-please-end -->

```java
@Bean
JourneyAtlas journeyAtlas() throws SQLException {
    return JourneyAtlas.builder()
            .journeys(JourneyFiles.readJourneyDirs(List.of(Path.of("journeys"))))
            .components(JourneyFiles.readJsonDir(Path.of("design-system/schemas")))
            .copy(JourneyFiles.readCopyFiles(List.of(Path.of("copy/en.json"), Path.of("copy/sv.json"))))
            .guard("hasFunds", ctx -> Json.getPath(ctx, "account.balance") instanceof Number n && n.doubleValue() > 0)
            .service("payments.send", payments::send)
            .provider("accounts.balance", ctx -> Map.of("account", accounts.get(ctx.get("accountId"))))
            .databaseUrl(System.getenv("DATABASE_URL"))
            .basePath("/journeys-api")
            .identify(sessions::callerOf)
            .analytics(JourneyFiles.ndjsonSink("analytics.ndjson"))
            .build();
}
```

A side effect or a provider gets the context and returns what to merge into it, or null for nothing; anything it throws fails it. The auto-configuration serves the API under the base path whenever the application has a `JourneyAtlas` bean, and leaves every other path to the rest of the application. With the property `journey-atlas.pass-through=false` the engine answers other paths 404 itself, for an application that serves only the engine. The bean closes, stopping its timer sweeper and change streams, when the application does.

A journey that does not validate makes `build()` throw a `JourneyValidationException` listing every error, which stops the application. `builder.validate()` runs the same checks without a database, for CI.

### What the host provides

| Builder method | What it is |
| --- | --- |
| `journeys` | Journey definitions, as parsed JSON, or as `JourneyAtlas.Source(source, definition)`, where `source` prefixes the definition's validation errors. `JourneyFiles.readJourneyDirs` reads every `*.json` in the folders |
| `candidates` | Candidate versions of those journeys, at most one of each, which get the share of new instances you give them with `JourneyAtlas.release`. Default none. See [Gradual release](../README.md#gradual-release) |
| `components` | The component schemas of your design system, as parsed JSON in the format of [`schemas/component.schema.json`](../../schemas/component.schema.json). Views are validated against these and nothing else. `JourneyFiles.readJsonDir` reads a folder of them |
| `copy` | Copy catalogs, merged in order. `JourneyFiles.readCopyFiles` reads them |
| `guard`, `guards` | `Guard`: `context -> boolean`, or `SessionGuard`: `(context, session) -> boolean`, by the names journeys use in `guard`. `session` is who acts or reads, or null |
| `service`, `services` | `Service`: side effects, by the names transitions use in `invoke` |
| `provider`, `providers` | `Provider`: context data providers, by the names states use in `load` |
| `databaseUrl` | Postgres, where instances live. The engine creates its tables |

### Other options

| Builder method | Default | Meaning |
| --- | --- | --- |
| `basePath` | `""` | The path the API is served under |
| `defaultLocale` | `"en"` | Used when no requested language is supported |
| `identify` | none | Required, unless `open()` is called. `request -> new Caller(session, user)`, or null: turns sessions on, so people reach only their own instances. See [Sessions and access](../README.md#sessions-and-access) |
| `open()` | not called | In place of `identify`: anyone who can reach the API may use any instance. `build()` throws without one of the two |
| `access` | `Access::own` | With sessions on, a predicate of an `Access`: who may read and act on an instance |
| `healthAccess` | none | With sessions on, a predicate of the request: who may read `/health` |
| `onSignIn` | none | With sessions on, `(request, session) -> headers`: called once a step that signed its session in is saved. The headers go with the answer, such as the token that replaces the old one |
| `analytics` | none kept | Receives one event per transition. `JourneyFiles.ndjsonSink(file)` appends them to a file, or to stdout for `"-"` |
| `coverage` | none | Returns analytics events from test runs, for the health dashboard. `() -> JourneyFiles.readNdjson(files)` reads them from files |
| `inspector` | `false` | Whether to serve the inspector's and the journey editor's endpoints, which show how journeys work inside; see [Inspector](../README.md#inspector) |
| `journeySources`, `copySources` | none | The journey and copy files as read, as `SourceFile(path, text)`, for the journey editor; see [Authoring](../README.md#authoring) |
| `supportedApps` | `null` | The oldest supported apps, for the journey editor |
| `invokeTimeout` | 10 s | How long a side effect or a provider may run |
| `sweepTimers` | `true` | Whether this process fires due timers |
| `timerPoll` | 1 s | How often due timers are looked for |
| `install` | `true` | Whether to store every journey version before serving |

`JourneyAtlas.start(journeyId, context, channel, owner)` starts an instance from the host's own code, for the `Caller` it gives or for no one, and returns its id and URL. `signIn(session, user, level)` and `signOut(session)` sign a session in and out from the host's own code.

## Developing it

```sh
mvn install    # builds target/journey-atlas-engine.jar, runs the tests, and installs it for hosts/java
```

`mvn install` needs the local Postgres (`engines/postgres.sh start`), or a server in `DATABASE_URL`: the tests create throwaway databases on it. [`Fixture`](src/test/java/journeyatlas/engine/Fixture.java) is a small host of the tests' own, with a three-component design system that is not this repository's. Requires Java 25. Dependencies: Spring Web MVC and the PostgreSQL JDBC driver.

| Class | Role |
| --- | --- |
| `JourneyAtlas` | The public API: the builder a host configures, and the bean it defines |
| `JourneyAtlasAutoConfiguration` | Serves the API of the application's `JourneyAtlas` bean under its base path |
| `Guard`, `Service`, `Provider`, `ServiceException` | What a host implements |
| `SessionGuard`, `SessionService`, `Session`, `ActingSession` | The same with the session that acts, which a side effect can sign in or out: see [Sessions and access](../README.md#sessions-and-access) |
| `JourneyFiles` | Helpers for hosts that keep journeys, schemas, copy and analytics in files |
| `JourneyCompiler`, `Journey` | Compiles and validates a journey |
| `Schemas` | Validates views against the host's component schemas |
| `Copy`, `Icu` | Copy catalog, locale negotiation, ICU message subset |
| `Engine` | Transition rules, providers, timers, representation, analytics |
| `Store` | Postgres tables shared by all engines |
| `Changes` | Change streams, with Spring's `SseEmitter`: announces saved transitions, and listens for those of any engine process |
| `JourneyController`, `NotFoundController` | The journey API |

JSON is handled as plain maps and lists, and the controller writes responses itself, so Spring's content negotiation cannot change the media type or error bodies the contract requires.

**Not yet:** Restate or Temporal. Restate virtual objects would replace the striped lock, `Store` and the sweeper with keyed state and durable timers, behind the same API.
