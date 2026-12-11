#!/usr/bin/env bash
# Writes conformance/coverage.ndjson: the analytics of the conformance suite on the Node engine and
# of the web renderer's end-to-end test in hosts/web. The engines' health dashboards read it for
# coverage.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
out="$root/conformance/coverage.ndjson"
rm -f "$out"
ANALYTICS_OUT="$out" "$root/conformance/run.sh" node
ANALYTICS_OUT="$out" npm --prefix "$root/hosts/web" test
echo "Wrote $(wc -l < "$out") events to conformance/coverage.ndjson"
