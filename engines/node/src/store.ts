import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { InstanceRow as InstanceRowForHealth } from './health.ts';
import type { HistoryEntry, Instance, Json, JsonObject } from './types.ts';

// The same tables in every engine; see engines/README.md.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS definitions (
  journey TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL,
  PRIMARY KEY (journey, version));
CREATE TABLE IF NOT EXISTS instances (
  id TEXT PRIMARY KEY, journey TEXT NOT NULL, version INTEGER NOT NULL,
  state TEXT NOT NULL, context TEXT NOT NULL, etag INTEGER NOT NULL,
  final INTEGER NOT NULL DEFAULT 0, outcome TEXT,
  timer_event TEXT, timer_due INTEGER,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS instances_timer_due ON instances (timer_due) WHERE timer_due IS NOT NULL;
CREATE TABLE IF NOT EXISTS history (
  instance TEXT NOT NULL, seq INTEGER NOT NULL, event TEXT NOT NULL,
  from_state TEXT, to_state TEXT NOT NULL, channel TEXT NOT NULL, at TEXT NOT NULL,
  PRIMARY KEY (instance, seq));
-- Node only: which process is calling a side effect for an instance. See Store.acquireLease.
CREATE TABLE IF NOT EXISTS leases (
  instance TEXT PRIMARY KEY, holder TEXT NOT NULL, until INTEGER NOT NULL);
`;

interface InstanceRow {
  id: string;
  journey: string;
  version: number;
  state: string;
  context: string;
  etag: number;
  final: number;
  outcome: string | null;
  timer_event: string | null;
  timer_due: number | null;
  created_at: string;
  updated_at: string;
}

export interface StoredEntry extends HistoryEntry {
  seq: number;
}

export class Store {
  private readonly db: DatabaseSync;
  // Compiled statements, by SQL text, so each is prepared once.
  private readonly statements = new Map<string, StatementSync>();

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA);
  }

  // Stores a journey version the first time it is seen. A changed file under the same version
  // replaces the stored copy, but the change should have bumped the version.
  saveDefinition(journey: string, version: number, body: string): boolean {
    const existing = this.prepare('SELECT body FROM definitions WHERE journey = ? AND version = ?').get(journey, version) as
      | { body: string }
      | undefined;
    if (existing && existing.body === body) return false;
    this.prepare('INSERT OR REPLACE INTO definitions (journey, version, body) VALUES (?, ?, ?)').run(journey, version, body);
    return Boolean(existing);
  }

  definition(journey: string, version: number): Json | null {
    const row = this.prepare('SELECT body FROM definitions WHERE journey = ? AND version = ?').get(journey, version) as
      | { body: string }
      | undefined;
    return row ? (JSON.parse(row.body) as Json) : null;
  }

  insert(instance: Instance, entry: HistoryEntry): void {
    this.transaction(() => {
      this.prepare(`INSERT INTO instances (id, journey, version, state, context, etag, final, outcome, timer_event, timer_due, created_at, updated_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(instance.id, instance.journey, instance.version, instance.state, JSON.stringify(instance.context), instance.etag,
          instance.final ? 1 : 0, instance.outcome, instance.timerEvent, instance.timerDue, instance.createdAt, instance.updatedAt);
      this.addHistory(instance.id, instance.etag, entry);
      return true;
    });
  }

  get(id: string): Instance | null {
    const row = this.prepare('SELECT * FROM instances WHERE id = ?').get(id) as InstanceRow | undefined;
    return row ? fromRow(row) : null;
  }

  // Saves a transition if the instance is still at `expectedEtag` and no other process holds a
  // lease on it. Returns false on a conflict. A lease the caller holds is released with it.
  update(instance: Instance, expectedEtag: number, entry: HistoryEntry, lease: string | null = null): boolean {
    return this.transaction(() => {
      const res = this.prepare(`UPDATE instances SET state = ?, context = ?, etag = ?, final = ?, outcome = ?, timer_event = ?, timer_due = ?, updated_at = ?
                  WHERE id = ? AND etag = ?
                    AND NOT EXISTS (SELECT 1 FROM leases WHERE instance = ? AND holder <> ? AND until > ?)`)
        .run(instance.state, JSON.stringify(instance.context), instance.etag, instance.final ? 1 : 0, instance.outcome,
          instance.timerEvent, instance.timerDue, instance.updatedAt, instance.id, expectedEtag, instance.id, lease ?? '', Date.now());
      if (res.changes !== 1) return false;
      this.addHistory(instance.id, instance.etag, entry);
      if (lease) this.releaseLease(instance.id, lease);
      return true;
    });
  }

  // A lease lets one process call a side effect for an instance while other processes' updates
  // to it wait, so an event never calls a side effect twice. It lapses after `ms` in case its
  // holder dies. Returns whether `holder` got it.
  acquireLease(id: string, holder: string, ms: number): boolean {
    const now = Date.now();
    const res = this.prepare(`INSERT INTO leases (instance, holder, until) VALUES (?, ?, ?)
                  ON CONFLICT (instance) DO UPDATE SET holder = excluded.holder, until = excluded.until WHERE leases.until <= ?`)
      .run(id, holder, now + ms, now);
    return res.changes === 1;
  }

  releaseLease(id: string, holder: string): void {
    this.prepare('DELETE FROM leases WHERE instance = ? AND holder = ?').run(id, holder);
  }

  history(id: string): StoredEntry[] {
    const rows = this.prepare('SELECT seq, event, from_state, to_state, channel, at FROM history WHERE instance = ? ORDER BY seq')
      .all(id) as { seq: number; event: string; from_state: string | null; to_state: string; channel: string; at: string }[];
    return rows.map((r) => ({ seq: r.seq, event: r.event, from: r.from_state, to: r.to_state, channel: r.channel, at: r.at }));
  }

  dueTimers(now: number): string[] {
    const rows = this.prepare('SELECT id FROM instances WHERE timer_due IS NOT NULL AND timer_due <= ? ORDER BY timer_due')
      .all(now) as { id: string }[];
    return rows.map((r) => r.id);
  }

  /** Every instance with the channel that started it, for the health dashboard. */
  healthRows(): InstanceRowForHealth[] {
    const rows = this.prepare(`SELECT i.journey, i.final, i.outcome, i.created_at, i.updated_at, h.channel
                FROM instances i LEFT JOIN history h ON h.instance = i.id AND h.seq = 1`)
      .all() as { journey: string; final: number; outcome: string | null; created_at: string; updated_at: string; channel: string | null }[];
    return rows.map((r) => ({
      journey: r.journey,
      final: r.final === 1,
      outcome: r.outcome,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      channel: r.channel ?? 'unknown',
    }));
  }

  close(): void {
    this.db.close();
  }

  // An entry's seq is the etag its transition produced: every instance starts at etag 1 with one
  // entry, and every saved transition adds one entry and one to the etag.
  private addHistory(id: string, seq: number, h: HistoryEntry): void {
    this.prepare('INSERT INTO history (instance, seq, event, from_state, to_state, channel, at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      id, seq, h.event, h.from, h.to, h.channel, h.at);
  }

  private prepare(sql: string): StatementSync {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  // Runs work in a transaction; it commits when work returns true and rolls back otherwise.
  // IMMEDIATE takes the write lock at the start, so with several processes a transaction waits
  // for another to finish (busy_timeout) rather than failing when it first writes.
  private transaction(work: () => boolean): boolean {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const ok = work();
      this.db.exec(ok ? 'COMMIT' : 'ROLLBACK');
      return ok;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
}

function fromRow(r: InstanceRow): Instance {
  return {
    id: r.id,
    journey: r.journey,
    version: r.version,
    state: r.state,
    context: JSON.parse(r.context) as JsonObject,
    etag: r.etag,
    final: r.final === 1,
    outcome: r.outcome,
    timerEvent: r.timer_event,
    timerDue: r.timer_due,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
