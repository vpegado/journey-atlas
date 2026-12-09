// Benchmarks the three engines on the same workloads, one engine at a time, and prints a comparison.
// Usage: node bench/bench.mjs [--engines node,elixir,java] [--duration 10] [--warmup 5] [--concurrency 1,16]
// Linux only: memory and CPU come from /proc. See bench/README.md.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { values: args } = parseArgs({
  options: {
    engines: { type: 'string', default: 'node,elixir,java' },
    workloads: { type: 'string', default: 'read,get,journey' },
    duration: { type: 'string', default: '10' },
    warmup: { type: 'string', default: '5' },
    concurrency: { type: 'string', default: '1,16' },
  },
});
const DURATION = Number(args.duration) * 1000;
const WARMUP = Number(args.warmup) * 1000;
const LEVELS = args.concurrency.split(',').map(Number);
const CLK_TCK = Number(spawnSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).stdout.trim() || 100);
const PAGE = 4096;

const ENGINES = {
  node: { port: 4201, dir: 'engines/node', cmd: ['node', 'src/main.ts'] },
  elixir: {
    port: 4202,
    dir: 'engines/elixir',
    cmd: ['mix', 'run', '--no-halt'],
    env: { MIX_ENV: 'prod' },
    build: [['mix', 'deps.get'], ['mix', 'compile']],
  },
  java: { port: 4203, dir: 'engines/java', cmd: ['java', '-jar', 'target/journey-atlas-engine.jar'], build: [['mvn', '-q', '-DskipTests', 'package']] },
};

// --- HTTP ------------------------------------------------------------------------------------

let agent;
let base;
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

async function drive(workload, state, concurrency, ms) {
  const latencies = [];
  let errors = 0;
  let iterations = 0;
  const timed = async (method, path, body, expect) => {
    const t = performance.now();
    const res = await call(method, path, body);
    latencies.push(performance.now() - t);
    if (res.status !== expect) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(res.body)}`);
    return res;
  };
  const deadline = performance.now() + ms;
  let firstError;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (performance.now() < deadline) {
        try {
          await workload.run(timed, state);
          iterations++;
        } catch (e) {
          errors++;
          firstError ??= e;
        }
      }
    }),
  );
  if (firstError) console.error(`  ${errors} errors, the first: ${firstError.message}`);
  return { latencies, errors, iterations };
}

// --- Process measurement (Linux /proc) -------------------------------------------------------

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

/** Resident memory in MiB and CPU seconds used so far, summed over the process and its children. */
function usage(pid) {
  let rss = 0;
  let cpu = 0;
  for (const p of tree(pid)) {
    try {
      const fields = readFileSync(`/proc/${p}/stat`, 'utf8').split(') ')[1].split(' ');
      cpu += (Number(fields[11]) + Number(fields[12])) / CLK_TCK; // utime, stime
      rss += Number(readFileSync(`/proc/${p}/statm`, 'utf8').split(' ')[1]) * PAGE;
    } catch {
      // The process ended.
    }
  }
  return { rss: rss / 1048576, cpu };
}

// --- Engine lifecycle ------------------------------------------------------------------------

function build(name, e) {
  for (const cmd of e.build ?? []) {
    const r = spawnSync(cmd[0], cmd.slice(1), { cwd: join(root, e.dir), env: { ...process.env, ...e.env }, stdio: ['ignore', 'ignore', 'inherit'] });
    if (r.status !== 0) throw new Error(`${name}: ${cmd.join(' ')} failed`);
  }
}

async function startEngine(name, e, work) {
  const t = performance.now();
  const child = spawn(e.cmd[0], e.cmd.slice(1), {
    cwd: join(root, e.dir),
    detached: true,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...process.env,
      ...e.env,
      PORT: String(e.port),
      JOURNEY_DIRS: 'journeys',
      DATABASE: join(work, 'atlas.db'),
      ANALYTICS_LOG: join(work, 'analytics.ndjson'),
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

// --- Report ----------------------------------------------------------------------------------

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : NaN);
const f = (n, d = 1) => (Number.isFinite(n) ? n.toFixed(d) : '–');

async function benchEngine(name) {
  const e = ENGINES[name];
  console.error(`${name}: building`);
  build(name, e);
  const work = mkdtempSync(join(tmpdir(), `atlas-bench-${name}-`));
  try {
    const { child, startup } = await startEngine(name, e, work);
    const idle = usage(child.pid).rss;
    console.error(`${name}: up in ${f(startup, 2)} s, ${f(idle, 0)} MiB`);
    const results = [];
    let peak = idle;
    for (const w of args.workloads.split(',')) {
      const workload = WORKLOADS[w];
      for (const concurrency of LEVELS) {
        agent = new http.Agent({ keepAlive: true, maxSockets: concurrency });
        const state = await workload.setup?.();
        await drive(workload, state, concurrency, WARMUP);
        const before = usage(child.pid);
        const sampler = setInterval(() => (peak = Math.max(peak, usage(child.pid).rss)), 250);
        const clientBefore = process.cpuUsage();
        const t = performance.now();
        const r = await drive(workload, state, concurrency, DURATION);
        const seconds = (performance.now() - t) / 1000;
        const client = process.cpuUsage(clientBefore);
        clearInterval(sampler);
        const after = usage(child.pid);
        peak = Math.max(peak, after.rss);
        agent.destroy();
        const sorted = r.latencies.sort((a, b) => a - b);
        const row = {
          workload: w,
          concurrency,
          requests: sorted.length,
          perSecond: sorted.length / seconds,
          iterationsPerSecond: r.iterations / seconds,
          p50: pct(sorted, 50),
          p95: pct(sorted, 95),
          p99: pct(sorted, 99),
          cpuMsPerRequest: ((after.cpu - before.cpu) * 1000) / sorted.length,
          clientCpuPercent: ((client.user + client.system) / 1e6 / seconds) * 100,
          errors: r.errors,
        };
        results.push(row);
        console.error(`${name}: ${w} ×${concurrency}: ${f(row.perSecond, 0)} req/s, p50 ${f(row.p50, 2)} ms, p99 ${f(row.p99, 2)} ms`);
      }
    }
    await stopEngine(child);
    return { engine: name, startup, idleMiB: idle, peakMiB: peak, results };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const report = [];
for (const name of args.engines.split(',')) report.push(await benchEngine(name));

const lines = [];
lines.push(`# Engine benchmark, ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`, '');
lines.push(`${DURATION / 1000} s per run after ${WARMUP / 1000} s of warm-up. Latency in ms. CPU ms/req is the engine's CPU time per request. Client CPU is the load generator's, a single thread: near 100 % it, not the engine, sets the pace.`, '');
lines.push('| Engine | Startup (s) | Memory idle (MiB) | Memory peak (MiB) |', '| --- | ---: | ---: | ---: |');
for (const r of report) lines.push(`| ${r.engine} | ${f(r.startup, 2)} | ${f(r.idleMiB, 0)} | ${f(r.peakMiB, 0)} |`);
for (const w of args.workloads.split(',')) {
  lines.push('', `## ${w}: ${WORKLOADS[w].describe}`, '');
  lines.push('| Engine | Concurrency | Requests/s | p50 | p95 | p99 | CPU ms/req | Client CPU | Errors |', '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const concurrency of LEVELS) {
    for (const r of report) {
      const x = r.results.find((y) => y.workload === w && y.concurrency === concurrency);
      lines.push(`| ${r.engine} | ${concurrency} | ${f(x.perSecond, 0)} | ${f(x.p50, 2)} | ${f(x.p95, 2)} | ${f(x.p99, 2)} | ${f(x.cpuMsPerRequest, 3)} | ${f(x.clientCpuPercent, 0)} % | ${x.errors} |`);
    }
  }
}
console.log(lines.join('\n'));

mkdirSync(join(root, 'bench/results'), { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
writeFileSync(join(root, `bench/results/${stamp}.json`), JSON.stringify({ args, report }, null, 2) + '\n');
writeFileSync(join(root, `bench/results/${stamp}.md`), lines.join('\n') + '\n');
console.error(`\nSaved bench/results/${stamp}.md and .json`);
