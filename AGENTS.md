# Agent guide

Journey Atlas is a framework for journey portfolio management. Start with [README.md](README.md); the full contributor rules are in [CONTRIBUTING.md](CONTRIBUTING.md), and this file summarises what an agent needs.

## Layout

| Folder | What it is |
| --- | --- |
| `engines/` | The journey runtime as libraries in Node, Elixir and Java, and their shared contract in `engines/README.md` |
| `hosts/` | This repository's projects on each library: its journeys' handlers, configuration and startup on each engine, its web front end in `hosts/web`, and sample apps in `hosts/ios` and `hosts/android` |
| `conformance/` | Black-box tests every engine must pass |
| `journeys/`, `schemas/`, `copy/` | This repository's journeys, JSON Schemas and copy catalog |
| `design-system/` | This repository's design system: tokens, component schemas and web components |
| `renderers/` | The renderers in front of any engine, as libraries with the host's design system: for the web as HTML in `node`, for iOS (SwiftUI) in `swift` and for Android (Compose) in `kotlin`; the Swift package's `Package.swift` is at the root |
| `bench/` | The benchmark |
| `docs/design/` | Design documents |

## Building and testing

Tool versions are in `mise.toml`. Start Postgres first with `engines/postgres.sh start`: the engine tests and the conformance suite need it.

| Area | Commands, run in that folder |
| --- | --- |
| `engines/node` | `npm install`, `npm run typecheck`, `npm test` |
| `engines/elixir` | `mix deps.get`, `mix compile --warnings-as-errors`, `mix test` |
| `engines/java` | `mvn install` (builds, tests, and installs the jar for `hosts/java`) |
| `hosts/node` | `npm install`, `npm run typecheck`, `npm test`, `npm run validate` |
| `hosts/elixir` | `mix deps.get`, `mix test`, `mix atlas.validate` |
| `hosts/java` | `mvn package`, `java -jar target/journey-atlas-host.jar --validate` |
| Conformance | `conformance/run.sh node` (or `elixir`, `java`), from the repository root |
| `design-system/web` | `npm install`, `npm run typecheck`, `npm test`, `npm run build`, `npm run schema-changes` (compares the component schemas with `origin/main`) |
| `renderers/node` | `npm install`, `npm run typecheck`, `npm test` |
| `renderers/swift` | `swift test` from the repository root (the SwiftUI views build only on macOS) |
| `renderers/kotlin` | `./gradlew build` (needs a JDK and the Android SDK) |
| `hosts/web` | `npm install`, `npm run typecheck`, `npm test` (needs the design system built, `hosts/node` installed and Postgres) |
| `hosts/android` | `./gradlew build`; add `-Patlas.test-engine=http://localhost:4001/` with the Node host running for the end-to-end test |
| `hosts/ios` | `xcodegen`, then `xcodebuild test` with `TEST_RUNNER_ATLAS_ENGINE` set (macOS only; see its README) |

A change to the shared contract goes into all three engines and `engines/README.md` together, with a conformance test, and must pass `conformance/run.sh` on every engine.

A change to a journey, its copy or what the engines draw also changes the [renderer fixtures](conformance/README.md#renderer-fixtures): write them again with `RENDERER_FIXTURES=write conformance/run.sh node`, or the conformance suite fails.

Journey files and the copy catalog keep one JSON layout, which the journey editor writes and the renderer's tests check: write it with `node renderers/node/scripts/json-layout.ts --write journeys/*.json copy/catalog.json`.

A journey on iOS or Android must be drawable by the oldest supported app in [`design-system/supported.json`](design-system/supported.json), or the hosts' validation fails: see [Release order](design-system/README.md#release-order).

## Commits and pull requests

- Use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/): `<type>(<scope>): <description>`, the description in the imperative, starting lower-case, with no full stop.
- Types: `feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `build`, `ci`, `chore`, `revert`.
- Scopes, optional: `engines`, `node`, `elixir`, `java`, `hosts`, `conformance`, `bench`, `design-system`, `renderer`, `ios`, `android`, `journeys`, `schemas`, `copy`, `deps`, `release`.
- Mark a breaking change with `!` and a `BREAKING CHANGE:` footer saying what breaks and what to do. What counts as breaking is in [CONTRIBUTING.md](CONTRIBUTING.md#breaking-changes).
- Pull requests are squash-merged, so the pull request title is the commit on `main` and must follow the same format.

## Versions and releases

One SemVer version covers the whole repository, released as tags `vX.Y.Z` by release-please from the commits. Do not change version numbers, tags or `CHANGELOG.md` by hand: see [CONTRIBUTING.md](CONTRIBUTING.md#versions-and-releases).
