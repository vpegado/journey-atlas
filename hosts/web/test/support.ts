// What the end-to-end tests share: a throwaway database on the local Postgres (engines/postgres.sh),
// and the Node engine on it.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
// With POSTGRES_URL=postgres://user@host:port, as in CI, the database is made on that server with psql.
const postgresUrl = process.env.POSTGRES_URL;
const sql = (statement: string) => spawnSync('psql', [`${postgresUrl}/postgres`, '-qXc', statement], { stdio: ['ignore', 'ignore', 'inherit'] });
const postgres = (...args: string[]) => {
  if (!postgresUrl) return spawnSync(join(root, 'engines/postgres.sh'), args, { stdio: ['ignore', 'ignore', 'inherit'] });
  if (args[0] === 'start') return { status: 0 };
  return sql(args[0] === 'createdb' ? `CREATE DATABASE ${args[1]}` : `DROP DATABASE IF EXISTS ${args.at(-1)} WITH (FORCE)`);
};

export function createDatabase(name: string): void {
  assert.equal(postgres('start').status, 0, 'engines/postgres.sh start failed');
  assert.equal(postgres('createdb', name).status, 0, `createdb ${name} failed`);
}

export function dropDatabase(name: string): void {
  postgres('dropdb', '--if-exists', '--force', name);
}

/** The Node host's engine on a database, once it answers. */
export async function startEngine(database: string, port: number, env: Record<string, string>): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['--conditions=source', 'src/main.ts'], {
    cwd: join(root, 'hosts/node'),
    env: {
      ...process.env,
      PORT: String(port),
      WORKERS: '1',
      DATABASE_URL: postgresUrl
        ? `${postgresUrl}/${database}`
        : `postgres://atlas@localhost:${process.env.PGPORT ?? 5432}/${database}?host=${encodeURIComponent(join(root, 'engines/.postgres'))}`,
      ...env,
    },
    stdio: 'ignore',
  });
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(`http://localhost:${port}/journeys`, { headers: { Accept: 'application/json' } })).ok) return child;
    } catch {
      if (i > 100) throw new Error('engine did not start');
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}
