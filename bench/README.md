# Engine benchmark

Runs the same workloads against the Node, Elixir and Java engines and prints a comparison.

```sh
node bench/bench.mjs                                   # all engines, 10 s per run after 5 s of warm-up
node bench/bench.mjs --engines node,java --duration 30 --concurrency 1,8,64
node bench/bench.mjs --workloads journey               # read, get, journey
node bench/bench.mjs --clients 4                        # client threads; default one per CPU on the client's half
node bench/bench.mjs --no-pin                           # let the engine and the client share all cores
```

It runs the engines one at a time, each pinned with `taskset` to half of the physical cores, both hardware threads of each, while the client runs on the other half. Unpinned, the operating system sometimes put the client and the engine on cores that made single-connection runs a third slower, at random. Pinning made them repeatable, but it also caps the engine at half the machine. Each engine is built as `conformance/run.sh` builds it, with Elixir in `MIX_ENV=prod`. It then starts on its own port (4201–4203), with a throwaway database and analytics log and the real journeys only. The dev servers on 4001–4003 can keep running.

The database is on a Postgres of the benchmark's own, on port 5498, which runs on the engine's cores and keeps its files in the temporary folder. On most Linux systems that folder is in memory, so a commit does not wait for a disk, as it does for the dev Postgres. That keeps the disk out of the comparison, and it is how SQLite was measured before the engines moved to Postgres.

## What it measures

Per engine:

- **Startup**: from launch until `GET /journeys` answers. The build is not counted, but `mix run`'s own start-up is.
- **Memory**: resident memory of the engine and its child processes, once idle after startup, and at its peak over all runs as the kernel records it (`VmHWM`). Nothing samples memory during a run, as that slowed the engines measurably.

Per workload and concurrency level, after a warm-up that is not counted:

- **Requests/s**, and latency at p50, p95 and p99, timed by the client.
- **Engine cores** and **Postgres cores**: the CPU each used during the run, in cores.
- **CPU ms/req**: the engine's and Postgres's CPU time together, divided by the requests the engine answered. This compares cost fairly even when throughput is limited elsewhere.
- **Client busiest**: the load comes from worker threads, each with its own share of the connections. This is the busiest thread's share of a core; near 100 % the client, not the engine, sets the pace. On this machine that still happens for Elixir and Java on `read` with 16 connections: half the machine cannot load them fully on such cheap requests, so compare CPU ms/req there.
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
- Every engine uses the same Postgres, and the `journey` workload measures it as much as the interpreter. Its commits do not wait for a disk here; on the dev Postgres each one takes as long as the disk needs to store it.
- The Erlang VM keeps its schedulers spinning for a moment when they run out of work, and that counts as CPU, so Elixir's CPU figures are higher than the work it does. With `ELIXIR_ERL_OPTIONS="+sbwt none +sbwtdcpu none +sbwtdio none"` it stops spinning: CPU per request falls by a third to a half, but latency rises and throughput drops.
