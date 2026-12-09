import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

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
`;

export class Store {
  constructor(path) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA);
  }

  // Stores a journey version the first time it is seen. A changed file under the same version
  // replaces the stored copy, but the change should have bumped the version.
  saveDefinition(journey, version, body) {
    const existing = this.db.prepare('SELECT body FROM definitions WHERE journey = ? AND version = ?').get(journey, version);
    if (existing && existing.body === body) return false;
    this.db.prepare('INSERT OR REPLACE INTO definitions (journey, version, body) VALUES (?, ?, ?)').run(journey, version, body);
    return Boolean(existing);
  }

  definition(journey, version) {
    const row = this.db.prepare('SELECT body FROM definitions WHERE journey = ? AND version = ?').get(journey, version);
    return row ? JSON.parse(row.body) : null;
  }

  insert(instance, historyEntry) {
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(`INSERT INTO instances (id, journey, version, state, context, etag, final, outcome, timer_event, timer_due, created_at, updated_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(instance.id, instance.journey, instance.version, instance.state, JSON.stringify(instance.context), instance.etag,
          instance.final ? 1 : 0, instance.outcome, instance.timerEvent, instance.timerDue, instance.createdAt, instance.updatedAt);
      this.addHistory(instance.id, historyEntry);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  get(id) {
    const row = this.db.prepare('SELECT * FROM instances WHERE id = ?').get(id);
    return row ? fromRow(row) : null;
  }

  // Saves a transition if the instance is still at `expectedEtag`. Returns false on a conflict.
  update(instance, expectedEtag, historyEntry) {
    this.db.exec('BEGIN');
    try {
      const res = this.db
        .prepare(`UPDATE instances SET state = ?, context = ?, etag = ?, final = ?, outcome = ?, timer_event = ?, timer_due = ?, updated_at = ?
                  WHERE id = ? AND etag = ?`)
        .run(instance.state, JSON.stringify(instance.context), instance.etag, instance.final ? 1 : 0, instance.outcome,
          instance.timerEvent, instance.timerDue, instance.updatedAt, instance.id, expectedEtag);
      if (res.changes !== 1) {
        this.db.exec('ROLLBACK');
        return false;
      }
      this.addHistory(instance.id, historyEntry);
      this.db.exec('COMMIT');
      return true;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  addHistory(id, h) {
    const { n } = this.db.prepare('SELECT COUNT(*) AS n FROM history WHERE instance = ?').get(id);
    this.db
      .prepare('INSERT INTO history (instance, seq, event, from_state, to_state, channel, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, n + 1, h.event, h.from, h.to, h.channel, h.at);
  }

  history(id) {
    return this.db
      .prepare('SELECT seq, event, from_state, to_state, channel, at FROM history WHERE instance = ? ORDER BY seq')
      .all(id)
      .map((r) => ({ seq: r.seq, event: r.event, from: r.from_state, to: r.to_state, channel: r.channel, at: r.at }));
  }

  dueTimers(now) {
    return this.db.prepare('SELECT id FROM instances WHERE timer_due IS NOT NULL AND timer_due <= ? ORDER BY timer_due').all(now).map((r) => r.id);
  }

  close() { this.db.close(); }
}

function fromRow(r) {
  return {
    id: r.id, journey: r.journey, version: r.version, state: r.state, context: JSON.parse(r.context), etag: r.etag,
    final: r.final === 1, outcome: r.outcome, timerEvent: r.timer_event, timerDue: r.timer_due,
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
