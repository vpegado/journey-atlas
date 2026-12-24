// Benchmarks the three engines on the same workloads, one engine at a time, and prints a comparison.
// Usage: node bench/bench.mjs [--engines node,elixir,java] [--workloads read,get,journey]
//          [--duration 10] [--warmup 5] [--concurrency 1,16] [--clients 8] [--no-pin] [--sessions]
// The load comes from worker threads, so the client is not the limit. Linux only: memory and CPU
// come from /proc. See bench/README.md.
import { spawn, spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

// --- HTTP, used by the workers and for setup -------------------------------------------------

let agent = new http.Agent({ keepAlive: true });
let base;
let session; // the signed Journey-Session header, with --sessions
function call(method, path, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      `${base}${path}`,
      {
        method,
        agent,
        headers: {
          Accept: 'application/vnd.journey-atlas+json',
          'Journey-Channel': 'bench',
          ...(session ? { 'Journey-Session': session } : {}),
          ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString();
          resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null });
        });
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end(data);
  });
}

// --- Workloads -------------------------------------------------------------------------------
// Each run() makes one or more requests through `timed`, which records every request's latency.

const CLIENT = { 'client.name': 'Acme AB', 'client.email': 'billing@acme.example' };
const INVOICE = { 'invoice.lines': [{ description: 'Design work', amount: 12500 }], 'invoice.amount': 12500, 'invoice.dueDate': '2026-12-31' };

const WORKLOADS = {
  read: {
    describe: 'GET a journey definition',
    run: (timed) => timed('GET', '/journeys/J-014', undefined, 200),
  },
  get: {
    describe: 'GET an instance, with its localized view',
    async setup() {
      const ids = [];
      for (let i = 0; i < 200; i++) ids.push((await call('POST', '/journeys/J-014/instances')).body.links.self.href);
      return ids;
    },
    run: (timed, ids) => timed('GET', ids[Math.floor(Math.random() * ids.length)], undefined, 200),
  },
  journey: {
    describe: 'J-014 start to invoice sent: start, save, next, send',
    async run(timed) {
      const s = await timed('POST', '/journeys/J-014/instances', undefined, 201);
      const at = (r) => `/journeys/J-014/instances/${r.body.instance}/events`;
      const c = await timed('POST', `${at(s)}/save`, CLIENT, 200);
      const d = await timed('POST', `${at(c)}/next`, INVOICE, 200);
      const e = await timed('POST', `${at(d)}/send`, {}, 200);
      if (e.body.state !== 'invoice-sent') throw new Error(`journey ended in ${e.body.state}`);
    },
  },
};

// A shared clock for the main thread and the workers.
const clock = () => performance.timeOrigin + performance.now();
const sleepUntil = (t) => new Promise((r) => setTimeout(r, Math.max(0, t - clock())));

// --- Worker: drives `connections` loops of a workload, and reports what it measured ----------

if (!isMainThread) {
  const { url, workload, state, connections, measureFrom, until } = workerData;
  base = url;
  session = workerData.session;
  agent = new http.Agent({ keepAlive: true, maxSockets: connections });
  const latencies = [];
  let errors = 0;
  let iterations = 0;
  let firstError;
  const timed = async (method, path, body, expect) => {
    const t = clock();
    const res = await call(method, path, body);
    if (t >= measureFrom) latencies.push(clock() - t);
    if (res.status !== expect) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(res.body)}`);
    return res;
  };
  // The thread's own CPU over the measured window, to see whether the client is the limit.
  let cpuBefore;
  const cpuMark = sleepUntil(measureFrom).then(() => (cpuBefore = process.threadCpuUsage()));
  await Promise.all(
    Array.from({ length: connections }, async () => {
      while (clock() < until) {
        const started = clock();
        try {
          await WORKLOADS[workload].run(timed, state);
          if (started >= measureFrom) iterations++;
        } catch (e) {
          errors++;
          firstError ??= e.message;
        }
      }
    }),
  );
  await cpuMark;
  const cpu = process.threadCpuUsage(cpuBefore);
  agent.destroy();
  const array = Float64Array.from(latencies);
  parentPort.postMessage({ latencies: array, errors, iterations, firstError, cpuMs: (cpu.user + cpu.system) / 1000 }, [array.buffer]);
} else {
  await main();
}

async function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const { values: args } = parseArgs({
    options: {
      engines: { type: 'string', default: 'node,elixir,java' },
      workloads: { type: 'string', default: 'read,get,journey' },
      duration: { type: 'string', default: '10' },
      warmup: { type: 'string', default: '5' },
      concurrency: { type: 'string', default: '1,16' },
      clients: { type: 'string' },
      pin: { type: 'boolean', default: true },
      sessions: { type: 'boolean', default: false },
    },
    allowNegative: true,
  });
  const DURATION = Number(args.duration) * 1000;
  const WARMUP = Number(args.warmup) * 1000;
  // With --sessions, every request comes from one session, whose access the engine checks.
  const SECRET = 'bench';
  if (args.sessions) {
    const payload = Buffer.from(JSON.stringify({ session: 'bench', exp: Math.floor(Date.now() / 1000) + 24 * 3600 })).toString('base64url');
    session = `${payload}.${createHmac('sha256', SECRET).update(payload).digest('hex')}`;
  }
  const LEVELS = args.concurrency.split(',').map(Number);
  // Pinning: the engine gets half of the physical cores and the client the other half, with both
  // hardware threads of each core, so they never share a core and runs are repeatable.
  const PIN = args.pin ? splitCores() : null;
  if (PIN) {
    // -a: every thread of this process. Worker threads started later inherit the mask.
    spawnSync('taskset', ['-apc', PIN.client, String(process.pid)], { stdio: 'ignore' });
  }
  // Client threads: by default one per CPU on the client's half, or a quarter of the CPUs unpinned.
  const CLIENTS = Number(args.clients ?? (PIN ? PIN.client.split(',').length : Math.max(1, Math.floor(availableParallelism() / 4))));
  const CLK_TCK = Number(spawnSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).stdout.trim() || 100);

  // A Postgres of the benchmark's own, in the temporary folder as the engines' logs are, so on
  // Linux usually in memory, where a commit does not wait for a disk. It runs on the engine's
  // cores, and its CPU is measured with the engine's.
  const PG = join(root, 'engines/postgres.sh');
  const PG_PORT = 5498;
  const pgData = mkdtempSync(join(tmpdir(), 'atlas-bench-postgres-'));
  const pgEnv = { ...process.env, ATLAS_PGDATA: pgData, PGPORT: String(PG_PORT) };
  const pg = (...a) => spawnSync(PIN ? 'taskset' : PG, PIN ? ['-c', PIN.engine, PG, ...a] : a, { env: pgEnv, stdio: ['ignore', 'ignore', 'inherit'] });
  if (pg('start').status !== 0) throw new Error('engines/postgres.sh start failed');
  const postmaster = Number(readFileSync(join(pgData, 'postmaster.pid'), 'utf8').split('\n')[0]);
  let running = null; // the engine being measured
  let runningWork = null; // and its folder
  // Interrupted, the benchmark still stops the engine and its Postgres.
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      if (running) {
        try {
          process.kill(-running.pid, 'SIGKILL');
        } catch {
          // Already gone.
        }
      }
      pg('stop');
      rmSync(pgData, { recursive: true, force: true });
      if (runningWork) rmSync(runningWork, { recursive: true, force: true });
      process.exit(130);
    });
  }

  const ENGINES = {
    node: { port: 4201, dir: 'hosts/node', cmd: ['node', '--conditions=source', 'src/main.ts'] },
    elixir: {
      port: 4202,
      dir: 'hosts/elixir',
      cmd: ['mix', 'run', '--no-halt'],
      env: { MIX_ENV: 'prod' },
      build: [['mix', 'deps.get'], ['mix', 'compile']],
    },
    java: {
      port: 4203,
      dir: 'hosts/java',
      cmd: ['java', '-jar', 'target/journey-atlas-host.jar'],
      build: [['mvn', '-q', '-DskipTests', '-f', '../../engines/java/pom.xml', 'install'], ['mvn', '-q', '-DskipTests', 'package']],
    },
  };

  // Spreads `concurrency` connections over up to CLIENTS worker threads and runs one warm-up
  // and measurement. Returns the merged measurements and the busiest thread's CPU share.
  async function drive(workload, state, concurrency, sampleEngine) {
    const threads = Math.min(CLIENTS, concurrency);
    const measureFrom = clock() + 300 + WARMUP; // 300 ms for the threads to start
    const until = measureFrom + DURATION;
    const workers = Array.from({ length: threads }, (_, i) => {
      const connections = Math.floor(concurrency / threads) + (i < concurrency % threads ? 1 : 0);
      const w = new Worker(new URL(import.meta.url), { workerData: { url: base, session, workload, state, connections, measureFrom, until } });
      return new Promise((resolve, reject) => {
        w.once('message', resolve);
        w.once('error', reject);
      });
    });
    await sleepUntil(measureFrom);
    const engine = sampleEngine();
    await sleepUntil(until);
    const engineUse = engine.stop();
    const results = await Promise.all(workers);
    const latencies = new Float64Array(results.reduce((n, r) => n + r.latencies.length, 0));
    let offset = 0;
    for (const r of results) {
      latencies.set(r.latencies, offset);
      offset += r.latencies.length;
    }
    const errors = results.reduce((n, r) => n + r.errors, 0);
    const first = results.find((r) => r.firstError)?.firstError;
    if (first) console.error(`  ${errors} errors, the first: ${first}`);
    return {
      latencies: latencies.sort(),
      errors,
      iterations: results.reduce((n, r) => n + r.iterations, 0),
      threads,
      clientBusiest: Math.max(...results.map((r) => r.cpuMs)) / DURATION,
      engineCpu: engineUse.cpu,
      postgresCpu: engineUse.postgresCpu,
    };
  }

  /** Splits the CPUs by physical core into two halves, as taskset lists; null if that is not possible. */
  function splitCores() {
    const out = spawnSync('lscpu', ['-p=CPU,CORE,SOCKET'], { encoding: 'utf8' });
    if (out.status !== 0 || spawnSync('taskset', ['-V']).status !== 0) return null;
    const cores = new Map();
    for (const line of out.stdout.split('\n')) {
      if (!line || line.startsWith('#')) continue;
      const [cpu, core, socket] = line.split(',');
      const key = `${socket}:${core}`;
      (cores.get(key) ?? cores.set(key, []).get(key)).push(Number(cpu));
    }
    const list = [...cores.values()];
    if (list.length < 2) return null;
    const half = Math.ceil(list.length / 2);
    const cpus = (group) => group.flat().sort((a, b) => a - b).join(',');
    return { engine: cpus(list.slice(0, half)), client: cpus(list.slice(half)), engineCores: half, clientCores: list.length - half };
  }

  // --- Process measurement (Linux /proc) -----------------------------------------------------

  function tree(pid) {
    const children = new Map();
    for (const entry of readdirSync('/proc')) {
      if (!/^\d+$/.test(entry)) continue;
      try {
        const stat = readFileSync(`/proc/${entry}/stat`, 'utf8');
        const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
        (children.get(ppid) ?? children.set(ppid, []).get(ppid)).push(Number(entry));
      } catch {
        // The process ended while listing.
      }
    }
    const out = [];
    const walk = (p) => {
      out.push(p);
      for (const c of children.get(p) ?? []) walk(c);
    };
    walk(pid);
    return out;
  }

  /**
   * Summed over the process and its children: resident memory now and at its peak (the kernel's
   * high-water mark, so nothing samples during a run), in MiB, and CPU seconds used so far, also by
   * children that have ended.
   */
  function usage(pid) {
    let rss = 0;
    let peak = 0;
    let cpu = 0;
    for (const p of tree(pid)) {
      try {
        const fields = readFileSync(`/proc/${p}/stat`, 'utf8').split(') ')[1].split(' ');
        // utime and stime, plus cutime and cstime: the CPU of children that have ended, such as the
        // Postgres backend of a connection that closed, which would otherwise drop out of the sum.
        cpu += (Number(fields[11]) + Number(fields[12]) + Number(fields[13]) + Number(fields[14])) / CLK_TCK;
        const status = readFileSync(`/proc/${p}/status`, 'utf8');
        rss += Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] ?? 0);
        peak += Number(/^VmHWM:\s+(\d+)/m.exec(status)?.[1] ?? 0);
      } catch {
        // The process ended.
      }
    }
    return { rss: rss / 1024, peak: peak / 1024, cpu };
  }

  // --- Engine lifecycle ----------------------------------------------------------------------

  function build(name, e) {
    for (const cmd of e.build ?? []) {
      const r = spawnSync(cmd[0], cmd.slice(1), { cwd: join(root, e.dir), env: { ...process.env, ...e.env }, stdio: ['ignore', 'ignore', 'inherit'] });
      if (r.status !== 0) throw new Error(`${name}: ${cmd.join(' ')} failed`);
    }
  }

  async function startEngine(name, e, work) {
    const t = performance.now();
    const cmd = PIN ? ['taskset', '-c', PIN.engine, ...e.cmd] : e.cmd;
    const child = spawn(cmd[0], cmd.slice(1), {
      cwd: join(root, e.dir),
      detached: true,
      stdio: ['ignore', 'ignore', 'pipe'],
      env: {
        ...process.env,
        ...e.env,
        PORT: String(e.port),
        JOURNEY_DIRS: 'journeys',
        DATABASE_URL: `postgres://atlas@localhost:${PG_PORT}/atlas_bench_${name}?host=${encodeURIComponent(pgData)}`,
        ANALYTICS_LOG: join(work, 'analytics.ndjson'),
        ...(args.sessions ? { SESSIONS: 'gateway', SESSION_SECRET: SECRET } : { SESSIONS: 'open' }),
      },
    });
    let log = '';
    child.stderr.on('data', (d) => (log += d));
    base = `http://localhost:${e.port}`;
    while (performance.now() - t < 120_000) {
      if (child.exitCode !== null) throw new Error(`${name} exited during startup:\n${log}`);
      try {
        if ((await call('GET', '/journeys')).status === 200) return { child, startup: (performance.now() - t) / 1000 };
      } catch {
        // Not listening yet.
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`${name} did not answer within 120 s`);
  }

  function stopEngine(child) {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      // Already gone.
    }
    return new Promise((r) => (child.exitCode !== null ? r() : child.on('exit', r)));
  }

  // --- Report --------------------------------------------------------------------------------

  const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : NaN);
  const f = (n, d = 1) => (Number.isFinite(n) ? n.toFixed(d) : '–');

  async function benchEngine(name) {
    const e = ENGINES[name];
    console.error(`${name}: building`);
    build(name, e);
    const work = mkdtempSync(join(tmpdir(), `atlas-bench-${name}-`));
    runningWork = work;
    const db = `atlas_bench_${name}`;
    if (pg('createdb', db).status !== 0) throw new Error(`createdb ${db} failed`);
    try {
      const { child, startup } = await startEngine(name, e, work);
      running = child;
      const idle = usage(child.pid).rss;
      console.error(`${name}: up in ${f(startup, 2)} s, ${f(idle, 0)} MiB`);
      const results = [];
      // The engine's and Postgres's CPU over a measurement.
      const sampleEngine = () => {
        const before = usage(child.pid);
        const postgresBefore = usage(postmaster);
        return { stop: () => ({ cpu: usage(child.pid).cpu - before.cpu, postgresCpu: usage(postmaster).cpu - postgresBefore.cpu }) };
      };
      for (const w of args.workloads.split(',')) {
        const workload = WORKLOADS[w];
        for (const concurrency of LEVELS) {
          const state = await workload.setup?.();
          const r = await drive(w, state, concurrency, sampleEngine);
          const seconds = DURATION / 1000;
          const row = {
            workload: w,
            concurrency,
            requests: r.latencies.length,
            perSecond: r.latencies.length / seconds,
            iterationsPerSecond: r.iterations / seconds,
            p50: pct(r.latencies, 50),
            p95: pct(r.latencies, 95),
            p99: pct(r.latencies, 99),
            engineCores: r.engineCpu / seconds,
            postgresCores: r.postgresCpu / seconds,
            cpuMsPerRequest: ((r.engineCpu + r.postgresCpu) * 1000) / r.latencies.length,
            clientThreads: r.threads,
            clientBusiestPercent: r.clientBusiest * 100,
            errors: r.errors,
          };
          results.push(row);
          console.error(
            `${name}: ${w} ×${concurrency}: ${f(row.perSecond, 0)} req/s, p50 ${f(row.p50, 2)} ms, p99 ${f(row.p99, 2)} ms, ` +
              `engine ${f(row.engineCores, 1)} cores, postgres ${f(row.postgresCores, 1)}, client busiest ${f(row.clientBusiestPercent, 0)} %`,
          );
        }
      }
      const peak = usage(child.pid).peak;
      await stopEngine(child);
      return { engine: name, startup, idleMiB: idle, peakMiB: peak, results };
    } finally {
      rmSync(work, { recursive: true, force: true });
      pg('dropdb', '--if-exists', db);
    }
  }

  const report = [];
  try {
    for (const name of args.engines.split(',')) report.push(await benchEngine(name));
  } finally {
    pg('stop');
    rmSync(pgData, { recursive: true, force: true });
  }

  const lines = [];
  lines.push(`# Engine benchmark, ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`, '');
  lines.push(
    `${DURATION / 1000} s per run after ${WARMUP / 1000} s of warm-up, with up to ${CLIENTS} client threads. ` +
      (PIN
        ? `The engine and Postgres ran on ${PIN.engineCores} physical cores (CPUs ${PIN.engine}) and the client on the other ${PIN.clientCores} (CPUs ${PIN.client}). `
        : `Engine and client shared ${availableParallelism()} CPUs, unpinned. `) +
      'Latency in ms. Engine cores and Postgres cores are the CPU each used, in cores; CPU ms/req is both together per request. ' +
      'Client busiest is the busiest client thread: near 100 % the client, not the engine, sets the pace.',
    '',
  );
  lines.push('| Engine | Startup (s) | Memory idle (MiB) | Memory peak (MiB) |', '| --- | ---: | ---: | ---: |');
  for (const r of report) lines.push(`| ${r.engine} | ${f(r.startup, 2)} | ${f(r.idleMiB, 0)} | ${f(r.peakMiB, 0)} |`);
  for (const w of args.workloads.split(',')) {
    lines.push('', `## ${w}: ${WORKLOADS[w].describe}`, '');
    lines.push(
      '| Engine | Concurrency | Requests/s | p50 | p95 | p99 | Engine cores | Postgres cores | CPU ms/req | Client busiest | Errors |',
      '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    );
    for (const concurrency of LEVELS) {
      for (const r of report) {
        const x = r.results.find((y) => y.workload === w && y.concurrency === concurrency);
        lines.push(
          `| ${r.engine} | ${concurrency} | ${f(x.perSecond, 0)} | ${f(x.p50, 2)} | ${f(x.p95, 2)} | ${f(x.p99, 2)} | ` +
            `${f(x.engineCores, 1)} | ${f(x.postgresCores, 1)} | ${f(x.cpuMsPerRequest, 3)} | ${f(x.clientBusiestPercent, 0)} % | ${x.errors} |`,
        );
      }
    }
  }
  console.log(lines.join('\n'));

  mkdirSync(join(root, 'bench/results'), { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  writeFileSync(join(root, `bench/results/${stamp}.json`), JSON.stringify({ args, report }, null, 2) + '\n');
  writeFileSync(join(root, `bench/results/${stamp}.md`), lines.join('\n') + '\n');
  console.error(`\nSaved bench/results/${stamp}.md and .json`);
}
