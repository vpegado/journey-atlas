# Contributing

## Setting up

The tool versions are in [`mise.toml`](mise.toml): `mise install` installs them. The engines' tests and the conformance suite need Postgres, which `engines/postgres.sh start` runs locally. How to build and test each part is in its README, and [`AGENTS.md`](AGENTS.md) lists the commands in one place.

A change to the [shared contract](engines/README.md#contract) goes into all three engines and `engines/README.md` together, with a test in the [conformance suite](conformance/README.md). CI runs the suite on every engine.

## Commits

Commits follow [Conventional Commits 1.0](https://www.conventionalcommits.org/en/v1.0.0/):

```
<type>(<scope>): <description>

<body>

<footer>
```

- **Description:** imperative mood, starting with a lower-case letter, with no full stop, e.g. `feat(elixir): load data on entering a state`.
- **Body:** optional. It says why the change is made and anything a reviewer would not see in the diff.
- **Footer:** optional. `BREAKING CHANGE: <what breaks and what to do>`, `Refs: #12`, `Co-Authored-By: …`.

### Types

| Type | For | Release |
| --- | --- | --- |
| `feat` | Something new for people who use a package, write journeys or call the API | minor |
| `fix` | A bug fix | patch |
| `perf` | Faster or lighter, with no change in behaviour | patch |
| `refactor` | Code changes with no change in behaviour | none |
| `docs` | Documentation only | none |
| `test` | Tests only | none |
| `build` | Build files, packaging, dependencies | none |
| `ci` | GitHub Actions workflows | none |
| `chore` | Anything else that does not touch what is shipped | none |
| `revert` | Reverts an earlier commit, named in the body | as the reverted commit |

### Scopes

The scope is optional. Leave it out when a change spans several areas.

| Scope | Area |
| --- | --- |
| `engines` | The shared contract, or all three engines at once |
| `node`, `elixir`, `java` | One engine library |
| `hosts` | This repository's hosts in `hosts/`, including the web front end |
| `conformance` | The conformance suite |
| `bench` | The benchmark |
| `design-system` | Tokens, component schemas and web components |
| `renderer` | The web renderer library |
| `ios`, `android` | The iOS or Android renderer library |
| `journeys`, `schemas`, `copy` | This repository's journeys, JSON Schemas and copy catalog |
| `deps` | Dependency updates |
| `release` | Release pull requests, written by release-please |

### Breaking changes

Mark a breaking change with `!` after the type or scope, and say in a `BREAKING CHANGE:` footer what breaks and what to do about it:

```
feat(engines)!: name providers in "load" by their full path

BREAKING CHANGE: a journey's "load" now names "accounts.balance" where it
named "balance"; rename the providers in every host.
```

A change is breaking when a project that uses the engines must change something to upgrade:

- the HTTP API or its media types, a problem type, or an analytics event;
- the journey format, the component schema format or the copy catalog format, when a definition that was valid stops being valid or behaves differently;
- an engine library's public API: options, functions, classes, or what a guard, side effect or provider receives or returns;
- the database tables, when existing data needs a migration.

Journey definitions have their own `version` field. It counts versions of one journey and is not the release version.

## Pull requests

Pull requests are squash-merged, so the **pull request title becomes the commit on `main`**. It must follow the format above; a CI check enforces it. When a pull request has only one commit, that commit's message must match the title too, because GitHub may use it instead. The pull request description becomes the commit body.

CI builds and tests every engine and runs the conformance suite on each of them. A pull request merges when CI passes.

## Versions and releases

The whole repository has one version, following [Semantic Versioning 2.0](https://semver.org/spec/v2.0.0.html). Every package carries it: the three engines, the hosts, the design system's web package, the web renderer and the Android renderer. The Swift package takes its version from the tag. A release is a Git tag `vX.Y.Z` on `main` with a GitHub release of the same name.

Releases are made by [release-please](https://github.com/googleapis/release-please), from the commits:

1. Each push to `main` updates an open release pull request, titled `chore(release): release X.Y.Z`. It bumps the version in every file listed in [`release-please-config.json`](release-please-config.json) and adds the release's commits to [`CHANGELOG.md`](CHANGELOG.md).
2. The version follows the commits since the last release: a breaking change bumps the major version, `feat` the minor version, and `fix` or `perf` the patch version. Other types alone make no release.
3. Merging the release pull request tags the merge commit `vX.Y.Z` and publishes the GitHub release with the changelog.
4. The Release workflow then builds, tests and packs the engines and the web renderer from that commit, and attaches their packages to the release.

If a release is published without its packages, for example because the workflow failed after publishing it, run the Release workflow by hand with the release's tag: `gh workflow run release.yml -f tag=vX.Y.Z`, or **Run workflow** on its page in GitHub Actions. It builds the tag's code and attaches the packages again, replacing any that are there.

While the version is below 1.0.0, a breaking change bumps the minor version instead of the major version, as SemVer allows for initial development.

Do not edit version numbers, tags or `CHANGELOG.md` by hand. A new file that holds the version goes in the `extra-files` of `release-please-config.json`, with an `x-release-please-version` comment on its version line, or `x-release-please-start-version` and `x-release-please-end` comments around it, when the file is not JSON. To release a specific version, add a `Release-As: X.Y.Z` footer to a commit.
