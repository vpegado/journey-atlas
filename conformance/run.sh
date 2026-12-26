#!/usr/bin/env bash
# Starts one engine on a throwaway database, on the local Postgres (engines/postgres.sh), and runs
# the conformance suite against it.
# Usage: conformance/run.sh node|elixir|java
# With POSTGRES_URL=postgres://user@host:port, the throwaway database is made on that server instead,
# with psql, as in CI.
# With RENDERER_FIXTURES=write, the renderer fixtures are written from this engine instead of checked.
# With ANALYTICS_OUT=<file>, the run's analytics events are appended there, so the health
# dashboard can measure which transitions the suite covers; see conformance/coverage.sh.
set -euo pipefail

engine="${1:?usage: conformance/run.sh node|elixir|java}"
root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
db="atlas_conformance_${engine}_$$"
pid=""
admin() { psql "$POSTGRES_URL/postgres" -qXc "$1"; }
cleanup() {
  if [ -n "$pid" ]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  if [ -n "${POSTGRES_URL:-}" ]; then admin "DROP DATABASE IF EXISTS $db WITH (FORCE)" 2>/dev/null || true
  else "$root/engines/postgres.sh" dropdb --if-exists "$db" 2>/dev/null || true; fi
  rm -rf "$work"
}
trap cleanup EXIT

case "$engine" in
  node)   port=4101; dir="$root/hosts/node";     cmd=(node --conditions=source src/main.ts); validate=(node --conditions=source src/main.ts --validate) ;;
  elixir) port=4102; dir="$root/hosts/elixir";   cmd=(mix run --no-halt); validate=(mix atlas.validate) ;;
  java)   port=4103; dir="$root/hosts/java";     cmd=(java -jar target/journey-atlas-host.jar); validate=(java -jar target/journey-atlas-host.jar --validate) ;;
  *) echo "unknown engine: $engine" >&2; exit 2 ;;
esac

if [ "$engine" = java ]; then (cd "$root/engines/java" && mvn -q -DskipTests install) && (cd "$dir" && mvn -q -DskipTests package); fi
if [ "$engine" = elixir ]; then (cd "$dir" && mix deps.get >/dev/null && mix compile >/dev/null); fi

# The component schemas: this repository's, and the suite's own test components in conformance/schemas.
mkdir -p "$work/schemas" && cp "$root"/schemas/components/*.json "$root"/conformance/schemas/*.json "$work/schemas/"
export SCHEMA_DIR="$work/schemas"

# Validation: the real journeys pass, and every fixture in conformance/invalid fails with its expected
# message, as does every one in conformance/invalid-candidates as a candidate beside them.
export COPY_FILES="copy/catalog.json:conformance/copy.json"
all="journeys:conformance/journeys"
failures=0
if ! out=$(cd "$dir" && JOURNEY_DIRS="$all" CANDIDATE_DIRS=conformance/candidates "${validate[@]}" 2>&1); then
  echo "✖ validation: the conformance journeys should be valid"; echo "$out" | sed 's/^/    /'; failures=$((failures + 1))
fi
for fixture in "$root"/conformance/invalid/*.json "$root"/conformance/invalid-candidates/*.json; do
  name="$(basename "$(dirname "$fixture")")/$(basename "$fixture" .json)"
  name="${name#invalid/}"
  expect="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))["$expect"])' "$fixture")"
  mkdir -p "$work/invalid/$name" && cp "$fixture" "$work/invalid/$name/"
  case "$name" in
    invalid-candidates/*) journeys="$all" candidates="$work/invalid/$name" ;;
    *) journeys="$work/invalid/$name" candidates="" ;;
  esac
  if out=$(cd "$dir" && JOURNEY_DIRS="$journeys" CANDIDATE_DIRS="$candidates" "${validate[@]}" 2>&1); then
    echo "✖ validation: $name was accepted"; failures=$((failures + 1))
  elif ! grep -qF -- "$expect" <<< "$out"; then
    echo "✖ validation: $name failed without \"$expect\""; echo "$out" | sed 's/^/    /'; failures=$((failures + 1))
  else
    echo "✔ validation: $name"
  fi
done

export PORT="$port"
export JOURNEY_DIRS="$all"
export CANDIDATE_DIRS="conformance/candidates"
export COPY_FILES="copy/catalog.json:conformance/copy.json"
if [ -n "${POSTGRES_URL:-}" ]; then
  admin "CREATE DATABASE $db"
  export DATABASE_URL="$POSTGRES_URL/$db"
else
  "$root/engines/postgres.sh" start > /dev/null
  "$root/engines/postgres.sh" createdb "$db"
  socket_dir="$(node -p 'encodeURIComponent(process.argv[1])' "$root/engines/.postgres")"
  export DATABASE_URL="postgres://atlas@localhost:${PGPORT:-5432}/$db?host=$socket_dir"
fi
export ANALYTICS_LOG="$work/analytics.ndjson"
export TIMER_POLL_MS=200
export INVOKE_TIMEOUT_MS=300
# A fallback step pauses a timer for at most 4 s, so the suite can see a pause end.
export FALLBACK_PAUSE_MAX_MS=4000
export RETENTION_POLL_MS=200
export COVERAGE_FILES="conformance/coverage-fixture.ndjson"
export INSPECTOR=true
export SESSIONS=open

start_engine() {
  (cd "$dir" && exec "${cmd[@]}") >> "$work/engine.log" 2>&1 &
  pid=$!
  for _ in $(seq 1 120); do
    if curl -sf -H 'Accept: application/json' "http://localhost:$port/journeys" > /dev/null; then return; fi
    if ! kill -0 "$pid" 2>/dev/null; then cat "$work/engine.log" >&2; echo "$engine engine exited during startup" >&2; exit 1; fi
    sleep 0.5
  done
  echo "$engine engine did not answer within 60 s" >&2; exit 1
}

start_engine

status=0
[ "$failures" -eq 0 ] || status=1
BASE_URL="http://localhost:$port" ANALYTICS_FILE="$ANALYTICS_LOG" \
  node --test --test-concurrency=1 "$root/conformance/suite.test.mjs" || status=$?
# Renderer fixtures: this engine's previews match the files, so every engine draws them alike.
# RENDERER_FIXTURES=write writes the files again instead.
BASE_URL="http://localhost:$port" node "$root/conformance/renderer-fixtures.mjs" "${RENDERER_FIXTURES:-check}" || status=1
# Durable timers: an instance whose deadline passes while the engine is down expires after restart.
self=$(curl -sf -X POST -H 'Accept: application/json' -H 'Content-Type: application/json' \
  -d '{"count": 1}' "http://localhost:$port/journeys/J-900/instances" | node -pe 'JSON.parse(require("fs").readFileSync(0)).links.self.href')
kill "$pid"; wait "$pid" 2>/dev/null || true
sleep 2.5
start_engine
state=""
for _ in $(seq 1 20); do
  state=$(curl -sf -H 'Accept: application/json' "http://localhost:$port$self" | node -pe 'JSON.parse(require("fs").readFileSync(0)).state')
  [ "$state" = expired ] && break
  sleep 0.25
done
if [ "$state" = expired ]; then echo "✔ restart: a timer that fell due while stopped fires after restart"
else echo "✖ restart: instance is \"$state\", expected \"expired\""; status=1; fi

# Without INSPECTOR, the inspector's endpoints do not exist.
kill "$pid"; wait "$pid" 2>/dev/null || true
INSPECTOR=false start_engine
off=$(curl -s -o /dev/null -w '%{http_code}' -H 'Accept: application/json' "http://localhost:$port/journeys/J-014/definition")
off_preview=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Accept: application/json' "http://localhost:$port/journeys/J-014/states/add-client/preview")
if [ "$off" = 404 ] && [ "$off_preview" = 404 ]; then echo "✔ inspector: off without INSPECTOR"
else echo "✖ inspector: without INSPECTOR, definition answered $off and preview $off_preview, expected 404"; status=1; fi
authoring_off=""
for path in "GET /journeys/J-014/source" "GET /copy/source" "GET /authoring" "POST /drafts/validate" "POST /drafts/preview"; do
  authoring_off+="$(curl -s -o /dev/null -w '%{http_code}' -X "${path%% *}" -H 'Accept: application/json' -H 'Content-Type: application/json' -d '{}' "http://localhost:$port${path#* }") "
done
if [ "$authoring_off" = "404 404 404 404 404 " ]; then echo "✔ authoring: off without INSPECTOR"
else echo "✖ authoring: without INSPECTOR, the editor's endpoints answered $authoring_off, expected 404 for each"; status=1; fi

# With sessions, instances belong to them: who may see and act on them, with a gateway in front that
# says whose session a request is, then with tokens the host issues itself, which last 8 s here.
export INSPECTOR=false
kill "$pid"; wait "$pid" 2>/dev/null || true
export SESSIONS=gateway SESSION_SECRET="conformance-$$"
start_engine
BASE_URL="http://localhost:$port" node --test --test-concurrency=1 "$root/conformance/sessions.test.mjs" || status=1
kill "$pid"; wait "$pid" 2>/dev/null || true
unset SESSION_SECRET
export SESSIONS=tokens SESSION_TTL_MS=8000
start_engine
BASE_URL="http://localhost:$port" SESSION_TTL_MS=8000 node --test --test-concurrency=1 "$root/conformance/tokens.test.mjs" || status=1

if [ -n "${ANALYTICS_OUT:-}" ]; then cat "$work/analytics.ndjson" >> "$ANALYTICS_OUT"; fi

if [ "$status" -ne 0 ]; then echo "--- $engine engine log ---" >&2; tail -40 "$work/engine.log" >&2; fi
exit "$status"
