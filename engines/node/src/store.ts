import pg from 'pg';
import type { PoolClient, QueryResultRow } from 'pg';
import { createHash } from 'node:crypto';
import type { InstanceRow as InstanceRowForHealth } from './health.ts';
import type { HistoryEntry, Instance, Json, JsonObject } from './types.ts';
import { CHANNEL, ENDED_CHANNEL, REMOVED_CHANNEL } from './changes.ts';

// Deadlines are milliseconds since 1970, which fit a JavaScript number; pg returns bigint as text.
pg.types.setTypeParser(pg.types.builtins.INT8, Number);

// The same tables in every engine; see engines/README.md.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS definitions (
  journey text NOT NULL, version integer NOT NULL, body text NOT NULL,
  PRIMARY KEY (journey, version));
CREATE TABLE IF NOT EXISTS instances (
  id text PRIMARY KEY, journey text NOT NULL, version integer NOT NULL,
  state text NOT NULL, context text NOT NULL, etag integer NOT NULL,
  final boolean NOT NULL DEFAULT false, outcome text,
  timer_event text, timer_due bigint,
  created_at text NOT NULL, updated_at text NOT NULL);
ALTER TABLE instances ADD COLUMN IF NOT EXISTS timer_left bigint;
ALTER TABLE instances ADD COLUMN IF NOT EXISTS fallback_since bigint;
ALTER TABLE instances ADD COLUMN IF NOT EXISTS fallback_ms bigint NOT NULL DEFAULT 0;
ALTER TABLE instances ADD COLUMN IF NOT EXISTS fallbacks integer NOT NULL DEFAULT 0;
ALTER TABLE instances ADD COLUMN IF NOT EXISTS next_journey text;
ALTER TABLE instances ADD COLUMN IF NOT EXISTS next_id text;
ALTER TABLE instances ADD COLUMN IF NOT EXISTS call_journey text;
ALTER TABLE instances ADD COLUMN IF NOT EXISTS call_id text;
ALTER TABLE instances ADD COLUMN IF NOT EXISTS caller_journey text;
ALTER TABLE instances ADD COLUMN IF NOT EXISTS caller_id text;
ALTER TABLE instances ADD COLUMN IF NOT EXISTS session_id text;
CREATE INDEX IF NOT EXISTS instances_call_id ON instances (call_id) WHERE call_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS instances_timer_due ON instances (timer_due) WHERE timer_due IS NOT NULL;
CREATE TABLE IF NOT EXISTS history (
  instance text NOT NULL, seq integer NOT NULL, event text NOT NULL,
  from_state text, to_state text NOT NULL, channel text NOT NULL, at text NOT NULL,
  PRIMARY KEY (instance, seq));
ALTER TABLE history ADD COLUMN IF NOT EXISTS client text;
ALTER TABLE history ADD COLUMN IF NOT EXISTS actor text;
CREATE TABLE IF NOT EXISTS sessions (
  id text PRIMARY KEY, user_id text, created_at text NOT NULL, ended_at text);
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS signed_in_at bigint;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS sign_in_level text;
ALTER TABLE instances ADD COLUMN IF NOT EXISTS redacted_at text;
CREATE TABLE IF NOT EXISTS past_instances (
  journey text NOT NULL, final boolean NOT NULL, outcome text, created_at text NOT NULL, updated_at text NOT NULL,
  channel text, fallbacks integer NOT NULL, fallback_ms bigint NOT NULL);
ALTER TABLE past_instances ADD COLUMN IF NOT EXISTS version integer;
ALTER TABLE instances ADD COLUMN IF NOT EXISTS erase_requested_at text;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS erase_requested_at text;
ALTER TABLE instances ADD COLUMN IF NOT EXISTS release_key text;
CREATE TABLE IF NOT EXISTS releases (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, journey text NOT NULL, version integer NOT NULL, share integer NOT NULL,
  changed_by text NOT NULL, reason text NOT NULL, at text NOT NULL);
CREATE INDEX IF NOT EXISTS releases_journey ON releases (journey, version, id);
CREATE INDEX IF NOT EXISTS instances_next_id ON instances (next_id) WHERE next_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS instances_caller_id ON instances (caller_id) WHERE caller_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS instances_session_id ON instances (session_id) WHERE session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS instances_erase_requested_at ON instances (erase_requested_at) WHERE erase_requested_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS sessions_user_id ON sessions (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS sessions_erase_requested_at ON sessions (erase_requested_at) WHERE erase_requested_at IS NOT NULL;
`;

// The instance and its history entry are saved by one statement, so together and in one round
// trip. An entry's seq is the etag its transition produced: every instance starts at etag 1 with
// one entry, and every saved transition adds one entry and one to the etag. created_at and
// updated_at are the time of the instance's first and latest entry; only the health dashboard
// reads them. A transition ends a fallback: the time since fallback_since is added to fallback_ms.
const INSERT = `
WITH i AS (
  INSERT INTO instances (id, journey, version, state, context, etag, final, outcome, timer_event, timer_due, created_at, updated_at, caller_journey, caller_id, session_id, release_key)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $15, $15, $17, $18, $19, COALESCE($21, (SELECT f.release_key FROM instances f WHERE f.id = $22))))
INSERT INTO history (instance, seq, event, from_state, to_state, channel, client, at, actor) VALUES ($1, $6, $11, $12, $13, $14, $16, $15, $20)`;

const UPDATE = `
WITH u AS (
  UPDATE instances SET state = $3, context = $4, etag = $5, final = $6, outcome = $7, timer_event = $8, timer_due = $9, timer_left = NULL,
    fallback_ms = fallback_ms + COALESCE($16::bigint - fallback_since, 0), fallback_since = NULL, updated_at = $14,
    next_journey = $17, next_id = $18, call_journey = $19, call_id = $20
  WHERE id = $1 AND etag = $2 RETURNING id)
INSERT INTO history (instance, seq, event, from_state, to_state, channel, client, at, actor)
SELECT id, $5, $10, $11, $12, $13, $15, $14, $21 FROM u`;

// What decides the version a new instance of journey $1 starts on, when it has a candidate, version $2: the
// share it has, the key the instance $3 that led to it was started with, and the user of session $4.
const CHOICE = `
SELECT (SELECT share FROM releases WHERE journey = $1 AND version = $2 ORDER BY id DESC LIMIT 1) AS share,
  (SELECT release_key FROM instances WHERE id = $3) AS key, (SELECT user_id FROM sessions WHERE id = $4) AS user_id`;

// Announces several saves in one statement; see announcement below.
const NOTIFY = `SELECT pg_notify('${CHANNEL}', p) FROM unnest($1::text[]) AS p`;
// Only the columns an instance needs, which makes each read cheaper to decode.
const SELECT = 'SELECT journey, version, state, context, etag, final, outcome, timer_event, timer_due, timer_left, fallback_since, next_journey, next_id, call_journey, call_id, caller_journey, caller_id, session_id FROM instances WHERE id = $1 AND redacted_at IS NULL';

// A session, and an instance with the user of the session it belongs to, in one round trip.
const ACCESS = `
SELECT c.id AS caller, c.user_id AS caller_user, c.ended_at, c.signed_in_at, c.sign_in_level, i.journey, i.session_id, o.user_id AS owner
FROM (SELECT 1) AS one LEFT JOIN sessions c ON c.id = $1 LEFT JOIN instances i ON i.id = $2 AND i.redacted_at IS NULL LEFT JOIN sessions o ON o.id = i.session_id`;
// A session keeps its first user, and takes none once it has ended.
const SAVE_SESSION = `
INSERT INTO sessions (id, user_id, created_at) VALUES ($1, $2, $3)
ON CONFLICT (id) DO UPDATE SET user_id = CASE WHEN sessions.ended_at IS NULL THEN COALESCE(sessions.user_id, excluded.user_id) ELSE sessions.user_id END
RETURNING user_id, ended_at, signed_in_at, sign_in_level`;
// Neither changes a session that has ended or has another user: no row then.
const SIGN_IN = `
INSERT INTO sessions (id, user_id, created_at, signed_in_at, sign_in_level) VALUES ($1, $2, $3, $4, $5)
ON CONFLICT (id) DO UPDATE SET user_id = excluded.user_id, signed_in_at = excluded.signed_in_at, sign_in_level = excluded.sign_in_level
WHERE sessions.ended_at IS NULL AND (sessions.user_id IS NULL OR sessions.user_id = excluded.user_id) RETURNING id`;
const END_SESSION = `
INSERT INTO sessions (id, user_id, created_at, ended_at) VALUES ($1, $2, $3, $3)
ON CONFLICT (id) DO UPDATE SET ended_at = COALESCE(sessions.ended_at, excluded.ended_at)`;

// The instances of journey $1 whose last event was before $2, and that ended in any other outcome
// than "abandoned" ($3 false); or that ended in it, or still run with neither a timer to come after
// $4 nor a called journey to wait for ($3 true). One a caller has yet to take the outcome of is left.
// With a version $6, only the instances on it ($7 true), or only the others.
const EXPIRED = `
i.journey = $1 AND i.redacted_at IS NULL AND i.updated_at COLLATE "C" < $2
AND CASE WHEN i.final THEN (i.outcome IS NOT DISTINCT FROM 'abandoned') = $3::boolean AND NOT EXISTS (SELECT 1 FROM instances c WHERE c.call_id = i.id)
  ELSE $3::boolean AND i.call_id IS NULL AND COALESCE(i.timer_due, 0) <= $4::bigint END
AND ($6::integer IS NULL OR (i.version = $6) = $7::boolean)`;
// Removes up to $5 of them with their history, in one statement. What health counts is kept, without
// anything that says whose they were. One that is being changed is left for the next time.
const REMOVE = `
WITH gone AS (
  DELETE FROM instances WHERE id = ANY(ARRAY(SELECT i.id FROM instances i WHERE ${EXPIRED} LIMIT $5 FOR UPDATE SKIP LOCKED))
  RETURNING id, etag, journey, version, final, outcome, created_at, updated_at, fallbacks, fallback_ms),
kept AS (
  INSERT INTO past_instances (journey, version, final, outcome, created_at, updated_at, channel, fallbacks, fallback_ms)
  SELECT g.journey, g.version, g.final, g.outcome, g.created_at, g.updated_at, h.channel, g.fallbacks, g.fallback_ms
  FROM gone g LEFT JOIN history h ON h.instance = g.id AND h.seq = 1),
entries AS (DELETE FROM history h USING gone g WHERE h.instance = g.id)
SELECT id, etag FROM gone`;
// A redacted instance has no session and no timer, and its history no longer says who acted.
// updated_at stays, as health measures by it.
const REDACT = `
WITH u AS (
  UPDATE instances SET context = $3, etag = etag + 1, redacted_at = $4, session_id = NULL, release_key = NULL, timer_event = NULL, timer_due = NULL, timer_left = NULL
  WHERE id = $1 AND etag = $2 AND redacted_at IS NULL RETURNING id, etag, state),
actors AS (UPDATE history SET actor = NULL WHERE instance IN (SELECT id FROM u) AND actor <> 'system')
INSERT INTO history (instance, seq, event, from_state, to_state, channel, client, at, actor)
SELECT id, etag, 'redacted', state, state, 'system', NULL, $4, 'system' FROM u`;
// Sessions no instance belongs to, that started, signed in and ended, if they did, before $1, which is $2 in milliseconds.
const REMOVE_SESSIONS = `
DELETE FROM sessions s WHERE s.created_at COLLATE "C" < $1 AND COALESCE(s.ended_at, '') COLLATE "C" < $1 AND COALESCE(s.signed_in_at, 0) < $2::bigint
AND NOT EXISTS (SELECT 1 FROM instances i WHERE i.session_id = s.id)`;

// Records at $4 that instance $1, or those of session $2 or of user $3's sessions, are to be erased, with
// every instance linked to them by then or call, either way. Returns them all, also those asked for before.
const REQUEST_ERASURE = `
WITH RECURSIVE found(id) AS (
  (SELECT id FROM instances WHERE id = $1::text
   UNION ALL SELECT id FROM instances WHERE session_id = $2::text
   UNION ALL SELECT i.id FROM sessions s JOIN instances i ON i.session_id = s.id WHERE s.user_id = $3::text)
  UNION
  SELECT l.id FROM found f CROSS JOIN LATERAL (
    SELECT unnest(ARRAY[a.next_id, a.call_id, a.caller_id]) AS id FROM instances a WHERE a.id = f.id
    UNION ALL SELECT b.id FROM instances b WHERE b.next_id = f.id
    UNION ALL SELECT b.id FROM instances b WHERE b.call_id = f.id
    UNION ALL SELECT b.id FROM instances b WHERE b.caller_id = f.id) l WHERE l.id IS NOT NULL)
UPDATE instances SET erase_requested_at = COALESCE(erase_requested_at, $4) WHERE id IN (SELECT id FROM found)
RETURNING id, journey, version, updated_at, final AND outcome IS DISTINCT FROM 'abandoned' AS finished`;
// Deletes those of $1, at $3. With $2, the finished ones only if their last event was before it. It waits for a step
// being saved, and returns the instances that step may have started. One that still ran counts as started
// but not finished, with the outcome "erased", so it does not weigh on its journey's health.
const ERASE = `
WITH gone AS (
  DELETE FROM instances WHERE id = ANY($1::text[]) AND ($2::text IS NULL OR updated_at COLLATE "C" < $2 OR NOT (final AND outcome IS DISTINCT FROM 'abandoned'))
  RETURNING id, etag, journey, version, final, outcome, created_at, updated_at, fallbacks, fallback_ms, redacted_at, next_id, call_id),
kept AS (
  INSERT INTO past_instances (journey, version, final, outcome, created_at, updated_at, channel, fallbacks, fallback_ms)
  SELECT g.journey, g.version, g.final, CASE WHEN g.final OR g.redacted_at IS NOT NULL THEN g.outcome ELSE 'erased' END, g.created_at,
    CASE WHEN g.final OR g.redacted_at IS NOT NULL THEN g.updated_at ELSE $3 END, h.channel, g.fallbacks, g.fallback_ms
  FROM gone g LEFT JOIN history h ON h.instance = g.id AND h.seq = 1),
entries AS (DELETE FROM history h USING gone g WHERE h.instance = g.id)
SELECT id, etag, next_id, call_id FROM gone`;
// A session to be erased ends and forgets its user once no instance belongs to it. Its id stays, so that
// it stays ended, and says nothing about whose it was.
const FORGET_SESSIONS = `
UPDATE sessions s SET user_id = NULL, signed_in_at = NULL, sign_in_level = NULL, ended_at = COALESCE(s.ended_at, $1), erase_requested_at = NULL
WHERE s.erase_requested_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM instances i WHERE i.session_id = s.id) RETURNING s.id`;

/** An instance to erase, once the time its journey must keep it has passed. */
export interface ToErase {
  id: string;
  journey: string;
  version: number;
  updatedAt: string;
  /** Whether it ended in any other outcome than `abandoned`. */
  finished: boolean;
}

interface InstanceRow {
  journey: string;
  version: number;
  state: string;
  context: string;
  etag: number;
  final: boolean;
  outcome: string | null;
  timer_event: string | null;
  timer_due: number | null;
  timer_left: number | null;
  fallback_since: number | null;
  next_journey: string | null;
  next_id: string | null;
  call_journey: string | null;
  call_id: string | null;
  caller_journey: string | null;
  caller_id: string | null;
  session_id: string | null;
}

/** A session as stored. */
export interface StoredSession {
  user: string | null;
  ended: boolean;
  signedInAt: number | null;
  level: string | null;
}

/** A sign-in, a sign-out or both, to save. */
export interface SessionChange {
  id: string;
  user: string | null;
  signIn: { at: number; level: string | null } | null;
  end: boolean;
  /** Now, as history has it. */
  at: string;
}

/** A sign-in that was not saved, as the session has ended or has another user by now. */
export class SessionTaken extends Error {}

/** Which of a journey's instances: only those on this version, or only those on any other. */
export interface OnVersion {
  version: number;
  only: boolean;
}

export interface StoredEntry extends HistoryEntry {
  seq: number;
}

/** Saves a transition of the locked instance, and what it does to the session that acts, in the same transaction. */
export type Save = (instance: Instance, entry: HistoryEntry, change?: SessionChange | null) => Promise<void>;

type Queryable = pg.Pool | PoolClient;

export class Store {
  private readonly pool: pg.Pool;

  constructor(url: string, max = 10) {
    this.pool = new pg.Pool({
      connectionString: url,
      max,
      // Lookups by id always use the index. Postgres keeps a statement's plan, and one made while a
      // table is small reads all of it, on every request, until the table is next analyzed.
      onConnect: async (client) => void (await client.query('SET enable_seqscan = off')),
    });
    // An idle connection that breaks, as when Postgres restarts, is dropped and replaced on demand.
    this.pool.on('error', (e) => console.error('postgres connection lost:', e.message));
  }

  /** Creates the tables. Only one process should call it at a time. */
  async migrate(): Promise<void> {
    await this.pool.query(SCHEMA);
  }

  // Stores a journey version the first time it is seen. A changed file under the same version
  // replaces the stored copy, but the change should have bumped the version.
  async saveDefinition(journey: string, version: number, body: string): Promise<boolean> {
    const existing = await this.definitionBody(journey, version);
    if (existing === body) return false;
    await this.query(this.pool, `INSERT INTO definitions (journey, version, body) VALUES ($1, $2, $3)
      ON CONFLICT (journey, version) DO UPDATE SET body = excluded.body`, [journey, version, body]);
    return existing !== null;
  }

  async definition(journey: string, version: number): Promise<Json | null> {
    const body = await this.definitionBody(journey, version);
    return body === null ? null : (JSON.parse(body) as Json);
  }

  private async definitionBody(journey: string, version: number): Promise<string | null> {
    const rows = await this.query<{ body: string }>(this.pool, 'SELECT body FROM definitions WHERE journey = $1 AND version = $2', [journey, version]);
    return rows[0]?.body ?? null;
  }

  /**
   * Stores a new instance. `key` is what the host gave to choose its version by; without one, it
   * takes on that of the instance `from`, which led to it.
   */
  async insert(i: Instance, h: HistoryEntry, key: string | null = null, from: string | null = null): Promise<void> {
    await this.query(this.pool, INSERT, [i.id, i.journey, i.version, i.state, JSON.stringify(i.context), i.etag, i.final, i.outcome,
      i.timerEvent, i.timerDue, h.event, h.from, h.to, h.channel, h.at, h.client, i.caller?.journey ?? null, i.caller?.id ?? null, i.session, h.actor, key, from]);
  }

  /** The share of a journey's candidate, as stored, and what is known of who a new instance is for. */
  async choice(journey: string, version: number, from: string | null, session: string | null): Promise<{ share: number; key: string | null; user: string | null }> {
    const [r] = await this.query<{ share: number | null; key: string | null; user_id: string | null }>(this.pool, CHOICE, [journey, version, from, session]);
    return { share: r!.share ?? 0, key: r!.key, user: r!.user_id };
  }

  async addShare(journey: string, version: number, share: number, by: string, reason: string, at: string): Promise<void> {
    await this.query(this.pool, 'INSERT INTO releases (journey, version, share, changed_by, reason, at) VALUES ($1, $2, $3, $4, $5, $6)',
      [journey, version, share, by, reason, at]);
  }

  /** Every change to a candidate's share, as stored, the latest first. */
  async shares(journey: string, version: number): Promise<{ share: number; by: string; reason: string; at: string }[]> {
    return this.query(this.pool, 'SELECT share, changed_by AS by, reason, at FROM releases WHERE journey = $1 AND version = $2 ORDER BY id DESC', [journey, version]);
  }

  /** The stored session with this id, and the instance with this id and whose it is; null for each there is none of. */
  async access(session: string, instance: string | null): Promise<{ session: StoredSession | null; instance: { journey: string; session: string | null; user: string | null } | null }> {
    const rows = await this.query<{ caller: string | null; caller_user: string | null; ended_at: string | null; signed_in_at: number | null; sign_in_level: string | null; journey: string | null; session_id: string | null; owner: string | null }>(
      this.pool, ACCESS, [session, instance]);
    const r = rows[0]!;
    return {
      session: r.caller === null ? null : { user: r.caller_user, ended: r.ended_at !== null, signedInAt: r.signed_in_at, level: r.sign_in_level },
      instance: r.journey === null ? null : { journey: r.journey, session: r.session_id, user: r.owner },
    };
  }

  /** Stores a session, or gives a stored one without a user this one, and returns it as it then is. */
  async saveSession(id: string, user: string | null, at: string): Promise<StoredSession> {
    const rows = await this.query<{ user_id: string | null; ended_at: string | null; signed_in_at: number | null; sign_in_level: string | null }>(this.pool, SAVE_SESSION, [id, user, at]);
    const r = rows[0]!;
    return { user: r.user_id, ended: r.ended_at !== null, signedInAt: r.signed_in_at, level: r.sign_in_level };
  }

  /** Signs a session in or out outside any transition, and ends its streams in every process if it ended. */
  async changeSession(change: SessionChange): Promise<void> {
    await this.applyChange(this.pool, change);
    if (change.end) await this.query(this.pool, 'SELECT pg_notify($1, $2)', [ENDED_CHANNEL, change.id]);
  }

  private async applyChange(db: Queryable, { id, user, signIn, end, at }: SessionChange): Promise<void> {
    if (signIn && (await this.query(db, SIGN_IN, [id, user, at, signIn.at, signIn.level])).length !== 1) {
      throw new SessionTaken('the session has ended or has another user');
    }
    if (end) await this.query(db, END_SESSION, [id, user, at]);
  }

  async get(id: string): Promise<Instance | null> {
    const rows = await this.query<InstanceRow>(this.pool, SELECT, [id]);
    return rows[0] ? fromRow(id, rows[0]) : null;
  }

  /**
   * Saves a transition of an instance read without a lock, in one statement, if it is still at
   * expected: returns false when another process saved one first. Announced once it is saved.
   */
  async saveIf(i: Instance, expected: number, h: HistoryEntry): Promise<boolean> {
    const res = await this.pool.query({
      name: statementName(UPDATE),
      text: UPDATE,
      values: [i.id, expected, i.state, JSON.stringify(i.context), i.etag, i.final, i.outcome, i.timerEvent, i.timerDue,
        h.event, h.from, h.to, h.channel, h.at, h.client, Date.parse(h.at), i.next?.journey ?? null, i.next?.id ?? null,
        i.call?.journey ?? null, i.call?.id ?? null, h.actor],
    });
    if (res.rowCount !== 1) return false;
    this.announce(`${i.id} ${i.etag}`);
    return true;
  }

  // Announcements of saves made outside a transaction: sent one batch at a time, each as one
  // statement, so under load many saves share a round trip, as in Elixir and Java.
  private pending: string[] = [];
  private announcing = false;

  private announce(payload: string): void {
    this.pending.push(payload);
    if (!this.announcing) void this.flush();
  }

  private async flush(): Promise<void> {
    this.announcing = true;
    try {
      while (this.pending.length) {
        const batch = this.pending;
        this.pending = [];
        await this.query(this.pool, NOTIFY, [batch]).catch((e: Error) => console.error('pg_notify failed:', e.message));
      }
    } finally {
      this.announcing = false;
    }
  }

  // Runs work in a transaction that holds the instance's row lock, so an event on the instance
  // in another process waits until this one commits. work gets the instance, or null when there
  // is none, and a function that saves its transition. A throw rolls everything back. A saved
  // transition is announced to change streams once it is committed.
  async locked<T>(id: string, work: (instance: Instance | null, save: Save) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let saved: number | null = null;
    let endedSession: string | null = null;
    try {
      await client.query('BEGIN');
      const rows = await this.query<InstanceRow>(client, `${SELECT} FOR UPDATE`, [id]);
      const instance = rows[0] ? fromRow(id, rows[0]) : null;
      const result = await work(instance, async (i, h, change) => {
        const res = await client.query({
          name: statementName(UPDATE),
          text: UPDATE,
          values: [i.id, instance?.etag, i.state, JSON.stringify(i.context), i.etag, i.final, i.outcome, i.timerEvent, i.timerDue,
            h.event, h.from, h.to, h.channel, h.at, h.client, Date.parse(h.at), i.next?.journey ?? null, i.next?.id ?? null,
        i.call?.journey ?? null, i.call?.id ?? null, h.actor],
        });
        if (res.rowCount !== 1) throw new Error(`instance ${id} changed while locked`);
        if (change) await this.applyChange(client, change);
        saved = i.etag;
        if (change?.end) endedSession = change.id;
      });
      await client.query(saved === null ? 'COMMIT' : `COMMIT; ${announcement(client, id, saved, endedSession)}`);
      return result;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  /**
   * Marks the step a fallback from `now`, and counts it, pausing the timer when `pause` gives its
   * new deadline and the time it had left. Only while the instance is still at `etag` and not
   * already a fallback, so two answers at once count it once: true when this call marked it.
   */
  async startFallback(id: string, etag: number, now: number, pause: { due: number; left: number } | null): Promise<boolean> {
    const rows = await this.query<{ id: string }>(this.pool,
      `UPDATE instances SET fallback_since = $3, fallbacks = fallbacks + 1,
         timer_due = COALESCE($4::bigint, timer_due), timer_left = COALESCE($5::bigint, timer_left)
       WHERE id = $1 AND etag = $2 AND fallback_since IS NULL RETURNING id`,
      [id, etag, now, pause?.due ?? null, pause?.left ?? null]);
    return rows.length === 1;
  }

  /**
   * Ends a fallback at `now`: its time is added to fallback_ms, and the timer resumes with `due`
   * when it was paused. Only while the instance is still at `etag` and in the fallback that was read.
   */
  async endFallback(id: string, etag: number, since: number | null, now: number, due: number | null): Promise<void> {
    await this.query(this.pool,
      `UPDATE instances SET fallback_ms = fallback_ms + COALESCE($4::bigint - fallback_since, 0), fallback_since = NULL,
         timer_due = COALESCE($5::bigint, timer_due), timer_left = NULL
       WHERE id = $1 AND etag = $2 AND fallback_since IS NOT DISTINCT FROM $3::bigint`,
      [id, etag, since, now, due]);
  }

  async history(id: string): Promise<StoredEntry[]> {
    const rows = await this.query<{ seq: number; event: string; from_state: string | null; to_state: string; channel: string; client: string | null; actor: string | null; at: string }>(
      this.pool, 'SELECT seq, event, from_state, to_state, channel, client, actor, at FROM history WHERE instance = $1 ORDER BY seq', [id]);
    return rows.map((r) => ({ seq: r.seq, event: r.event, from: r.from_state, to: r.to_state, channel: r.channel, client: r.client, actor: r.actor, at: r.at }));
  }

  async dueTimers(now: number): Promise<string[]> {
    const rows = await this.query<{ id: string }>(this.pool,
      'SELECT id FROM instances WHERE timer_due IS NOT NULL AND timer_due <= $1 ORDER BY timer_due', [now]);
    return rows.map((r) => r.id);
  }

  /** The ended instances whose caller still waits for them. */
  async endedCalls(): Promise<string[]> {
    const rows = await this.query<{ id: string }>(this.pool,
      'SELECT called.id FROM instances caller JOIN instances called ON called.id = caller.call_id WHERE caller.call_id IS NOT NULL AND called.final', []);
    return rows.map((r) => r.id);
  }

  /** Removes up to `limit` instances of a journey whose last event was before `before`; returns how many. */
  async remove(journey: string, abandoned: boolean, before: string, now: number, limit: number, of: OnVersion | null = null): Promise<number> {
    const rows = await this.query<{ id: string; etag: number }>(this.pool, REMOVE, [journey, before, abandoned, now, limit, of?.version ?? null, of?.only ?? null]);
    // Open streams hear of it as of any change, and find the instance gone.
    for (const r of rows) this.announce(`${r.id} ${r.etag + 1}`);
    await this.announceRemoved(rows.map((r) => r.id));
    return rows.length;
  }

  /** Up to `limit` instances that remove would take, with what it takes to redact them instead. */
  async expired(journey: string, abandoned: boolean, before: string, now: number, limit: number, of: OnVersion | null = null): Promise<{ id: string; journey: string; version: number; etag: number; context: JsonObject }[]> {
    const rows = await this.query<{ id: string; version: number; etag: number; context: string }>(this.pool,
      `SELECT i.id, i.version, i.etag, i.context FROM instances i WHERE ${EXPIRED} LIMIT $5`, [journey, before, abandoned, now, limit, of?.version ?? null, of?.only ?? null]);
    return rows.map((r) => ({ id: r.id, journey, version: r.version, etag: r.etag, context: JSON.parse(r.context) as JsonObject }));
  }

  /** Leaves an instance only this context, and no one it belongs to, if it is still at `etag`: false when it is not. */
  async redact(id: string, etag: number, context: JsonObject, at: string): Promise<boolean> {
    const res = await this.pool.query({ name: statementName(REDACT), text: REDACT, values: [id, etag, JSON.stringify(context), at] });
    if (res.rowCount !== 1) return false;
    this.announce(`${id} ${etag + 1}`);
    await this.announceRemoved([id]);
    return true;
  }

  // An engine that does not hear it finds out by itself within a minute.
  private async announceRemoved(ids: string[]): Promise<void> {
    if (!ids.length) return;
    await this.query(this.pool, 'SELECT pg_notify($1, p) FROM unnest($2::text[]) AS p', [REMOVED_CHANNEL, ids])
      .catch((e: Error) => console.error('pg_notify failed:', e.message));
  }

  /** Records that a session, or a user's sessions, are to be erased. */
  async requestSessionErasure(session: string | null, user: string | null, at: string): Promise<void> {
    await this.query(this.pool, 'UPDATE sessions SET erase_requested_at = $3 WHERE id = $1::text OR user_id = $2::text', [session, user, at]);
  }

  /** Records that instances are to be erased, and returns them with those linked to them. */
  async requestErasure({ instance = null, session = null, user = null }: { instance?: string | null; session?: string | null; user?: string | null }, at: string): Promise<ToErase[]> {
    return (await this.query<ToEraseRow>(this.pool, REQUEST_ERASURE, [instance, session, user, at])).map(toErase);
  }

  /** The journeys and versions of the instances still to be erased. */
  async erasureJourneys(): Promise<{ journey: string; version: number }[]> {
    return this.query(this.pool, 'SELECT DISTINCT journey, version FROM instances WHERE erase_requested_at IS NOT NULL', []);
  }

  /** Up to `limit` of those of one. With `before`, the finished ones only if their last event was before it. */
  async dueErasures(journey: string, version: number, before: string | null, limit: number): Promise<ToErase[]> {
    return (await this.query<ToEraseRow>(this.pool,
      `SELECT id, journey, version, updated_at, final AND outcome IS DISTINCT FROM 'abandoned' AS finished FROM instances
       WHERE erase_requested_at IS NOT NULL AND journey = $1 AND version = $2 AND ($3::text IS NULL OR updated_at COLLATE "C" < $3 OR NOT (final AND outcome IS DISTINCT FROM 'abandoned')) LIMIT $4`,
      [journey, version, before, limit])).map(toErase);
  }

  /** Deletes instances and their history, and returns how many, with the ids of those they had started. */
  async erase(ids: string[], before: string | null, at: string): Promise<{ erased: number; linked: string[] }> {
    const rows = await this.query<{ id: string; etag: number; next_id: string | null; call_id: string | null }>(this.pool, ERASE, [ids, before, at]);
    for (const r of rows) this.announce(`${r.id} ${r.etag + 1}`);
    await this.announceRemoved(rows.map((r) => r.id));
    return { erased: rows.length, linked: rows.flatMap((r) => [r.next_id, r.call_id]).filter((id) => id !== null) };
  }

  /** Ends the sessions to be erased that no instance belongs to any more, and forgets whose they were. */
  async forgetSessions(at: string): Promise<void> {
    for (const { id } of await this.query<{ id: string }>(this.pool, FORGET_SESSIONS, [at])) {
      await this.query(this.pool, 'SELECT pg_notify($1, $2)', [ENDED_CHANNEL, id]);
    }
  }

  /** The instances that wait for a journey they called whose instance is gone. */
  async lostCalls(): Promise<string[]> {
    const rows = await this.query<{ id: string }>(this.pool,
      `SELECT c.id FROM instances c WHERE c.call_id IS NOT NULL AND NOT c.final
       AND NOT EXISTS (SELECT 1 FROM instances called WHERE called.id = c.call_id AND called.redacted_at IS NULL)`, []);
    return rows.map((r) => r.id);
  }

  /** Removes the sessions no instance belongs to that nothing has happened to since `before`. */
  async removeSessions(before: number): Promise<void> {
    await this.query(this.pool, REMOVE_SESSIONS, [new Date(before).toISOString(), before]);
  }

  /** Every instance with the channel that started it, for the health dashboard, also those since removed. */
  async healthRows(): Promise<InstanceRowForHealth[]> {
    const rows = await this.query<{ journey: string; version: number | null; final: boolean; outcome: string | null; created_at: string; updated_at: string; channel: string | null;
      fallbacks: number; fallback_ms: number }>(
      this.pool, `SELECT i.journey, i.version, i.final, i.outcome, i.created_at, i.updated_at, h.channel, i.fallbacks, i.fallback_ms
                  FROM instances i LEFT JOIN history h ON h.instance = i.id AND h.seq = 1
                  UNION ALL SELECT journey, version, final, outcome, created_at, updated_at, channel, fallbacks, fallback_ms FROM past_instances`, []);
    return rows.map((r) => ({
      journey: r.journey,
      version: r.version,
      final: r.final,
      outcome: r.outcome,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      channel: r.channel ?? 'unknown',
      fallbacks: r.fallbacks,
      fallbackMs: r.fallback_ms,
    }));
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  // Named statements are prepared once per connection and reused.
  private async query<R extends QueryResultRow>(db: Queryable, text: string, values: unknown[]): Promise<R[]> {
    return (await db.query<R>({ name: statementName(text), text, values })).rows;
  }
}

// Tells change streams in every engine process on this database, in the same round trip as the
// COMMIT before it but as a transaction of its own: a NOTIFY inside the transaction would make
// Postgres commit every notifying transaction one at a time. See "Changes" in engines/README.md.
// pg_notify fails only when Postgres's notification queue is full, which takes listeners that
// stop reading while gigabytes of notifications pile up.
function announcement(client: PoolClient, id: string, etag: number, endedSession: string | null): string {
  const change = `SELECT pg_notify('${CHANNEL}', ${client.escapeLiteral(`${id} ${etag}`)})`;
  return endedSession === null ? change : `${change}; SELECT pg_notify('${ENDED_CHANNEL}', ${client.escapeLiteral(endedSession)})`;
}

const names = new Map<string, string>();
function statementName(sql: string): string {
  let name = names.get(sql);
  if (!name) {
    name = `s${createHash('sha1').update(sql).digest('hex').slice(0, 16)}`;
    names.set(sql, name);
  }
  return name;
}

interface ToEraseRow {
  id: string;
  journey: string;
  version: number;
  updated_at: string;
  finished: boolean;
}
const toErase = (r: ToEraseRow): ToErase => ({ id: r.id, journey: r.journey, version: r.version, updatedAt: r.updated_at, finished: r.finished });

function fromRow(id: string, r: InstanceRow): Instance {
  return {
    id,
    journey: r.journey,
    version: r.version,
    state: r.state,
    context: JSON.parse(r.context) as JsonObject,
    etag: r.etag,
    final: r.final,
    outcome: r.outcome,
    timerEvent: r.timer_event,
    timerDue: r.timer_due,
    timerLeft: r.timer_left,
    fallbackSince: r.fallback_since,
    next: r.next_journey && r.next_id ? { journey: r.next_journey, id: r.next_id } : null,
    call: r.call_journey && r.call_id ? { journey: r.call_journey, id: r.call_id } : null,
    caller: r.caller_journey && r.caller_id ? { journey: r.caller_journey, id: r.caller_id } : null,
    session: r.session_id,
  };
}
