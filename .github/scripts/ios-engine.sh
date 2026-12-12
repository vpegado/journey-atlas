#!/usr/bin/env bash
# Installs Postgres and starts this repository's Node host on :4001, for the iOS sample app's
# end-to-end test. The iOS job runs it in the background while the app builds; the engine's own
# output goes to $RUNNER_TEMP/engine.log.
set -euo pipefail
export HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 HOMEBREW_NO_ENV_HINTS=1
brew install postgresql@18
pg="$(brew --prefix postgresql@18)/bin"
"$pg/initdb" -D "$RUNNER_TEMP/pg" -U atlas --auth=trust -E UTF8 --locale=C > /dev/null
"$pg/pg_ctl" -D "$RUNNER_TEMP/pg" -l "$RUNNER_TEMP/pg.log" -w -o "-p 5432 -c listen_addresses=localhost" start
"$pg/createdb" -h localhost -U atlas atlas_node
npm ci --prefix engines/node
npm ci --prefix hosts/node
cd hosts/node
PORT=4001 WORKERS=1 ANALYTICS_LOG=- DATABASE_URL=postgres://atlas@localhost:5432/atlas_node \
  nohup node --conditions=source src/main.ts > "$RUNNER_TEMP/engine.log" 2>&1 &
