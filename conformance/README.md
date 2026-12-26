# Conformance

Checks that every runtime engine implements the same [contract](../engines/README.md#contract).

```sh
conformance/run.sh node     # or elixir, java
```

The runner does six things against a throwaway database on the local Postgres, which it starts with `engines/postgres.sh` if it is not running. With `POSTGRES_URL=postgres://user@host:port` it makes the database on that server instead, with `psql`, as CI does:

1. **Validation.** The real journeys must pass validation, and each file in [`invalid/`](invalid/) must fail with the message in its `$expect` field, as must each in [`invalid-candidates/`](invalid-candidates/) as a [candidate](../engines/README.md#gradual-release) beside the suite's journeys. There is one fixture per validation rule. The engine is given this repository's component schemas and the suite's own test components in [`schemas/`](schemas/): `Stamp`, at version 3 with versions 1 and 2 kept beside it, which J-904 uses in each version. Each version of `Stamp` declares a downgrade to the one before, so the suite also checks how a step is drawn for an app that sends `Journey-Components` with older versions.
2. **API.** It starts the engine and runs [`suite.test.mjs`](suite.test.mjs), black-box HTTP tests over J-014 and J-900, including analytics events read from the engine's log.
3. **Renderer fixtures.** It draws every state in [`renderer-fixtures/`](renderer-fixtures/) with the engine's preview endpoint and compares the result with the files. See below.
4. **Restart.** It starts a J-900 instance, stops the engine, waits past the instance's two-second timeout, and checks that the timer fires after the restart.
5. **Inspector off.** The API tests run with `INSPECTOR=true`. It restarts the engine without it, and checks that the inspector's and the journey editor's endpoints answer 404.
6. **Sessions.** It restarts the engine with `SESSIONS=gateway` and runs [`sessions.test.mjs`](sessions.test.mjs), which checks who may reach an instance with [sessions](../engines/README.md#sessions-and-access) on, signing in and out part-way through J-910 and J-911, erasing a person with J-916, and who a candidate version is given to with J-919 to J-921, then with `SESSIONS=tokens` and runs [`tokens.test.mjs`](tokens.test.mjs), which checks the [tokens](../engines/README.md#tokens) the hosts issue: replaced at sign-in, ended at sign-out, and expired after a while.

## Renderer fixtures

[`renderer-fixtures/`](renderer-fixtures/) holds every step and final state of J-014 to J-017 and J-019 as the representation an instance in that state would have: one file per example, locale and native channel, such as `J-014/confirm-details/filled-in.sv.ios.json`. Renderers that cannot run an engine in their tests, such as the planned [iOS and Android libraries](../docs/design/Native%20renderers.md), render these files instead.

Each file has the `request` it was made for, the response `headers` (`Content-Language`, and `ETag` as `"v1"`), and the `representation`. Its instance id is `fixture`, so action and link URLs are stable. A state's own examples come first, then the journey's. The actions are those an instance would offer: the events whose guard holds, or every event on a step with input fields.

[`renderer-fixtures.mjs`](renderer-fixtures.mjs) makes them from an engine's preview endpoint. Every object's keys are sorted, so the files do not depend on an engine's key order, and since the runner checks them on every engine, they also show that the three engines draw every state alike. After changing a journey, its copy or the engines' output, write them again from any engine:

```sh
RENDERER_FIXTURES=write conformance/run.sh node
```

Each step of a journey offered on iOS or Android is drawn a second time for the oldest supported app on that platform, with the components in [`design-system/supported.json`](../design-system/supported.json) as `Journey-Components`. Where that differs, as after a downgrade, the file is kept under `oldest/` at the same path, with `"components": "oldest"` in its `request`. A step that app would get as a fallback fails the check, unless `supported.json` accepts it; see [Release order](../design-system/README.md#release-order).

## Conformance journeys

[`journeys/J-900.json`](journeys/J-900.json) exists only for these tests: it has a two-second timeout and messages that use ICU `plural` and `select`. Its copy is in [`copy.json`](copy.json). The suite also uses it for [fallback steps](../engines/README.md#fallback-steps): an app that sends only `Notice@1` lacks the `Button` inside it, and the runner sets `FALLBACK_PAUSE_MAX_MS` to 4 seconds, so the tests can see a paused timer resume and a pause end. [`journeys/J-905.json`](journeys/J-905.json) is the same journey with `"pausesOnFallback": false`. With `Journey-Client`, the suite checks that a fallback is one analytics event until the step is drawn again, and the health test sends five J-901 instances through a fallback to check they are counted apart.

To run the API tests against an engine you started yourself, load the conformance journeys and copy:

```sh
JOURNEY_DIRS=journeys:conformance/journeys CANDIDATE_DIRS=conformance/candidates COPY_FILES=copy/catalog.json:conformance/copy.json TIMER_POLL_MS=200 INVOKE_TIMEOUT_MS=300 INSPECTOR=true <start the engine>
BASE_URL=http://localhost:4001 node --test --test-concurrency=1 conformance/suite.test.mjs
BASE_URL=http://localhost:4001 node conformance/renderer-fixtures.mjs check
```
