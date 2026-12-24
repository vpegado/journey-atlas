# Engine benchmark

Runs the same workloads against the Node, Elixir and Java engines and prints a comparison.

```sh
node bench/bench.mjs                                   # all engines, 10 s per run after 5 s of warm-up
node bench/bench.mjs --engines node,java --duration 30 --concurrency 1,8,64
node bench/bench.mjs --workloads journey               # read, get, journey
node bench/bench.mjs --clients 4                        # client threads; default one per CPU on the client's half
node bench/bench.mjs --sessions                         # with sessions on, so each request's access is checked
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

## Latest results

Run on 15 December 2026 at v0.22.0 (`9e78ca1`), on the same 8-core machine as earlier runs, with the default settings: `node bench/bench.mjs`. The full output is in `bench/results/2026-12-15T21-23-49.md`.

10 s per run after 5 s of warm-up, with up to 8 client threads. The engine and Postgres ran on 4 physical cores (CPUs 0,1,2,3,8,9,10,11) and the client on the other 4 (CPUs 4,5,6,7,12,13,14,15). Latency in ms. Engine cores and Postgres cores are the CPU each used, in cores; CPU ms/req is both together per request. Client busiest is the busiest client thread: near 100 % the client, not the engine, sets the pace.

| Engine | Startup (s) | Memory idle (MiB) | Memory peak (MiB) |
| --- | ---: | ---: | ---: |
| node | 0.36 | 965 | 2214 |
| elixir | 0.55 | 171 | 196 |
| java | 1.52 | 256 | 516 |

### read: GET a journey definition

| Engine | Concurrency | Requests/s | p50 | p95 | p99 | Engine cores | Postgres cores | CPU ms/req | Client busiest | Errors |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| node | 1 | 12242 | 0.08 | 0.09 | 0.11 | 0.4 | 0.0 | 0.029 | 72 % | 0 |
| elixir | 1 | 10315 | 0.09 | 0.10 | 0.12 | 1.0 | 0.0 | 0.096 | 58 % | 0 |
| java | 1 | 10290 | 0.09 | 0.11 | 0.41 | 0.4 | 0.0 | 0.043 | 64 % | 0 |
| node | 16 | 82163 | 0.18 | 0.23 | 0.51 | 3.2 | 0.0 | 0.039 | 90 % | 0 |
| elixir | 16 | 81243 | 0.18 | 0.26 | 0.46 | 5.9 | 0.0 | 0.073 | 87 % | 0 |
| java | 16 | 72831 | 0.19 | 0.36 | 0.98 | 3.2 | 0.0 | 0.044 | 84 % | 0 |

### get: GET an instance, with its localized view

| Engine | Concurrency | Requests/s | p50 | p95 | p99 | Engine cores | Postgres cores | CPU ms/req | Client busiest | Errors |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| node | 1 | 5223 | 0.19 | 0.22 | 0.26 | 0.5 | 0.1 | 0.123 | 38 % | 0 |
| elixir | 1 | 7437 | 0.13 | 0.17 | 0.22 | 1.0 | 0.0 | 0.133 | 49 % | 0 |
| java | 1 | 5616 | 0.17 | 0.20 | 0.56 | 0.5 | 0.2 | 0.110 | 41 % | 0 |
| node | 16 | 42477 | 0.35 | 0.55 | 0.73 | 5.8 | 1.5 | 0.172 | 45 % | 0 |
| elixir | 16 | 59038 | 0.25 | 0.40 | 0.49 | 7.1 | 0.0 | 0.120 | 65 % | 0 |
| java | 16 | 53698 | 0.27 | 0.47 | 0.88 | 4.6 | 1.7 | 0.117 | 66 % | 0 |

### journey: J-014 start to invoice sent: start, save, next, send

| Engine | Concurrency | Requests/s | p50 | p95 | p99 | Engine cores | Postgres cores | CPU ms/req | Client busiest | Errors |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| node | 1 | 2456 | 0.43 | 0.53 | 0.60 | 0.6 | 0.3 | 0.357 | 20 % | 0 |
| elixir | 1 | 3047 | 0.32 | 0.38 | 0.42 | 1.4 | 0.2 | 0.547 | 23 % | 0 |
| java | 1 | 3453 | 0.28 | 0.37 | 0.69 | 0.5 | 0.4 | 0.255 | 29 % | 0 |
| node | 16 | 14466 | 1.08 | 1.82 | 2.57 | 5.0 | 2.2 | 0.503 | 21 % | 0 |
| elixir | 16 | 18094 | 0.86 | 1.21 | 1.49 | 6.3 | 1.5 | 0.430 | 22 % | 0 |
| java | 16 | 28672 | 0.52 | 0.90 | 1.24 | 4.2 | 3.1 | 0.253 | 34 % | 0 |

Compared with the last runs of 9 December, before the engines became libraries (Node and Java from `results/2026-12-09T19-50-12.md`, Elixir from `results/2026-12-09T19-55-00.md`, after it began reading instances from its processes):

| Workload | Concurrency | Node | Elixir | Java |
| --- | ---: | ---: | ---: | ---: |
| `read` | 1 / 16 | −3 % / −6 % | −4 % / −3 % | −5 % / −7 % |
| `get` | 1 / 16 | −1 % / −5 % | −10 % / −9 % | −5 % / −7 % |
| `journey` | 1 / 16 | −10 % / −14 % | +7 % / −6 % | −11 % / −15 % |
| Memory idle | | +10 % | +24 % | +11 % |

Almost everything is a little slower, most of all `journey`, probably because each step now also fits its view to the app's components and records which app asked; nothing here measures that directly. These are single runs, so differences of a few percent may be noise.

## Caveats

- Client and engine share the machine, so the numbers are relative, not capacity figures. Close other heavy programs and compare runs from the same machine.
- Memory and CPU come from `/proc`, so the benchmark runs on Linux only.
- Every engine uses the same Postgres, and the `journey` workload measures it as much as the interpreter. Its commits do not wait for a disk here; on the dev Postgres each one takes as long as the disk needs to store it.
- The Erlang VM keeps its schedulers spinning for a moment when they run out of work, and that counts as CPU, so Elixir's CPU figures are higher than the work it does. With `ELIXIR_ERL_OPTIONS="+sbwt none +sbwtdcpu none +sbwtdio none"` it stops spinning: CPU per request falls by a third to a half, but latency rises and throughput drops.
