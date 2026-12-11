# Conformance

Checks that every runtime engine implements the same [contract](../engines/README.md#contract).

```sh
conformance/run.sh node     # or elixir, java
```

The runner does four things against a throwaway database on the local Postgres, which it starts with `engines/postgres.sh` if it is not running. With `POSTGRES_URL=postgres://user@host:port` it makes the database on that server instead, with `psql`, as CI does:

1. **Validation.** The real journeys must pass validation, and each file in [`invalid/`](invalid/) must fail with the message in its `$expect` field. There is one fixture per validation rule.
2. **API.** It starts the engine and runs [`suite.test.mjs`](suite.test.mjs), black-box HTTP tests over J-014 and J-900, including analytics events read from the engine's log.
3. **Restart.** It starts a J-900 instance, stops the engine, waits past the instance's two-second timeout, and checks that the timer fires after the restart.
4. **Inspector off.** The API tests run with `INSPECTOR=true`. It restarts the engine without it, and checks that the definition and preview endpoints answer 404.

[`journeys/J-900.json`](journeys/J-900.json) exists only for these tests: it has a two-second timeout and messages that use ICU `plural` and `select`. Its copy is in [`copy.json`](copy.json).

To run the API tests against an engine you started yourself, load the conformance journeys and copy:

```sh
JOURNEY_DIRS=journeys:conformance/journeys COPY_FILES=copy/catalog.json:conformance/copy.json TIMER_POLL_MS=200 INVOKE_TIMEOUT_MS=300 INSPECTOR=true <start the engine>
BASE_URL=http://localhost:4001 node --test --test-concurrency=1 conformance/suite.test.mjs
```
