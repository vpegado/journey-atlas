#!/usr/bin/env bash
# Prints the UDID of an iPhone simulator on the newest iOS runtime the runner has. The simulator
# service sometimes lists no devices at first, so this asks again a few times.
set -euo pipefail
for attempt in 1 2 3 4 5; do
  udid=$(xcrun simctl list devices available --json | python3 -c '
import json, sys
runtimes = json.load(sys.stdin)["devices"]
ios = sorted((k for k in runtimes if ".iOS-" in k), key=lambda k: [int(p) for p in k.split(".iOS-")[1].split("-")], reverse=True)
print(next((d["udid"] for k in ios for d in runtimes[k] if d["name"].startswith("iPhone")), ""))')
  if [ -n "$udid" ]; then
    xcrun simctl list devices | grep "$udid" >&2
    echo "$udid"
    exit 0
  fi
  sleep 15
done
xcrun simctl list >&2
echo "No iPhone simulator found" >&2
exit 1
