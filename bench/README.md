# Engine benchmark

Runs the same workloads against the Node, Elixir and Java engines and prints a comparison.

```sh
node bench/bench.mjs                                   # all engines, 10 s per run after 5 s of warm-up
node bench/bench.mjs --engines node,java --duration 30 --concurrency 1,8,64
node bench/bench.mjs --workloads journey               # read, get, journey
```

It runs the engines one at a time. Each engine is built as `conformance/run.sh` builds it, with Elixir in `MIX_ENV=prod`. It then starts on its own port (4201–4203), with a throwaway database and analytics log and the real journeys only. The dev servers on 4001–4003 can keep running.

## What it measures

Per engine:

- **Startup**: from launch until `GET /journeys` answers. The build is not counted, but `mix run`'s own start-up is.
- **Memory**: resident memory of the engine and its child processes, once idle after startup and at its peak during the runs.

Per workload and concurrency level, after a warm-up that is not counted:

- **Requests/s**, and latency at p50, p95 and p99, timed by the client.
- **CPU ms/req**: the engine's CPU time divided by the requests it answered. This compares cost fairly even when throughput is limited elsewhere.
- **Client CPU**: the load generator's share of one core. It is a single Node thread; near 100 % it, not the engine, sets the pace, so compare CPU ms/req instead.
- **Errors**: any unexpected status or end state. Should be 0.

| Workload | Requests |
| --- | --- |
| `read` | `GET /journeys/J-014` |
| `get` | `GET` one of 200 J-014 instances at random, with its localized view |
| `journey` | J-014 from start to invoice sent: start, save, next, send. Each run creates new instances, so the database grows |

Results are printed as Markdown and saved in `bench/results/` (gitignored) as `.md` and `.json`.

## Caveats

- Client and engine share the machine, so the numbers are relative, not capacity figures. Close other heavy programs and compare runs from the same machine.
- Memory and CPU come from `/proc`, so the benchmark runs on Linux only.
- Every engine uses SQLite, so writes are serialized: the `journey` workload measures the store as much as the interpreter.
