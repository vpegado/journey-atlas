#!/usr/bin/env bash
# The local Postgres that the engines and the conformance suite use. It runs from engines/.postgres
# (or ATLAS_PGDATA), on localhost:${PGPORT:-5432}, with user atlas and no password.
# Usage: engines/postgres.sh start|stop|status|psql [database]
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
data="${ATLAS_PGDATA:-$root/engines/.postgres}"
port="${PGPORT:-5432}"
# Installed by mise but kept off the PATH: the package also carries tools such as openssl and tput.
mise install -q postgres@18 >/dev/null
bin="$(mise where postgres@18)/bin"
export PGHOST=localhost PGPORT="$port" PGUSER=atlas

running() { "$bin/pg_ctl" -D "$data" status > /dev/null 2>&1; }

case "${1:-}" in
  start)
    if [ ! -f "$data/PG_VERSION" ]; then
      "$bin/initdb" -D "$data" -U atlas --auth=trust -E UTF8 --locale=C > /dev/null
    fi
    if ! running; then
      # Every engine, the conformance runs and the benchmark connect at once; Node opens a pool per worker.
      "$bin/pg_ctl" -D "$data" -l "$data/server.log" -w \
        -o "-p $port -k '$data' -c listen_addresses=localhost -c max_connections=400" start > /dev/null
    fi
    for db in atlas_node atlas_elixir atlas_java; do
      if [ -z "$("$bin/psql" -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '$db'")" ]; then
        "$bin/createdb" "$db"
      fi
    done
    echo "postgres on localhost:$port"
    ;;
  stop) if running; then "$bin/pg_ctl" -D "$data" -m fast -w stop > /dev/null; fi ;;
  status) if running; then echo "postgres on localhost:$port"; else echo "postgres is stopped"; exit 1; fi ;;
  psql) shift; exec "$bin/psql" -d "${1:-postgres}" "${@:2}" ;;
  # Used by conformance/run.sh and the benchmark for throwaway databases.
  createdb | dropdb) exec "$bin/$1" "${@:2}" ;;
  *) echo "usage: engines/postgres.sh start|stop|status|psql [database]" >&2; exit 2 ;;
esac
