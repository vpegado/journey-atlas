// Session tokens this host issues itself, with no gateway in front: see "Tokens" in
// engines/README.md. A token is 256 random bits; only its hash is stored, so the database holds
// nothing that opens a session.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import pg from 'pg';
import type { Identify } from '@journey-atlas/engine';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS session_tokens (
  hash text PRIMARY KEY, session_id text NOT NULL, signed_in_at bigint, expires_at bigint NOT NULL);
CREATE INDEX IF NOT EXISTS session_tokens_expires_at ON session_tokens (expires_at)`;

// A token is good for the sign-in it was issued for: signing the session in, which the engine
// saves in its own table, ends every token from before at that same moment. One planted on someone
// before they signed in is then worth nothing, with no moment in between.
const FIND = `
SELECT t.session_id FROM session_tokens t LEFT JOIN sessions s ON s.id = t.session_id
WHERE t.hash = $1 AND t.expires_at > $2 AND t.signed_in_at IS NOT DISTINCT FROM s.signed_in_at AND s.ended_at IS NULL`;

// Issuing one also deletes some that have expired, so they do not pile up.
const ISSUE = `
WITH expired AS (DELETE FROM session_tokens WHERE hash IN (SELECT hash FROM session_tokens WHERE expires_at <= $5 LIMIT 100))
INSERT INTO session_tokens (hash, session_id, signed_in_at, expires_at) VALUES ($1, $2, $3, $4)`;

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

export class Tokens {
  private readonly pool: pg.Pool;
  private readonly ttlMs: number;

  constructor(databaseUrl: string, ttlMs: number) {
    // Without sequential scans, as in the engine: a plan made while the table is small is kept.
    this.pool = new pg.Pool({ connectionString: databaseUrl, max: 5, options: '-c enable_seqscan=off' });
    // An idle connection that drops is replaced on the next query.
    this.pool.on('error', () => {});
    this.ttlMs = ttlMs;
  }

  async migrate(): Promise<void> {
    await this.pool.query(SCHEMA);
  }

  /** A new token for a session, as it is now signed in: null when it is not. */
  async issue(session: string, signedInAt: number | null): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    await this.pool.query({ name: 'issue', text: ISSUE, values: [hash(token), session, signedInAt, now + this.ttlMs, now] });
    return token;
  }

  /** The session of a request's `Authorization: Bearer` token, or null without a valid one. */
  readonly identify: Identify = async (req) => {
    const token = /^Bearer +([\w-]+)$/i.exec(req.headers.authorization ?? '')?.[1];
    if (!token) return null;
    const { rows } = await this.pool.query<{ session_id: string }>({ name: 'find', text: FIND, values: [hash(token), Date.now()] });
    // The engine knows the session's user, from when it signed in.
    return rows[0] ? { session: rows[0].session_id } : null;
  };

  /**
   * `POST /sessions` starts an anonymous session, and `DELETE /sessions/current` signs out. False
   * for any other request, which is the engine's.
   */
  async handle(req: IncomingMessage, res: ServerResponse, signOut: (session: string) => Promise<void>): Promise<boolean> {
    const path = (req.url ?? '').split('?')[0];
    if (req.method === 'POST' && path === '/sessions') {
      const body = JSON.stringify({ token: await this.issue(randomUUID(), null) });
      res.writeHead(201, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' }).end(body);
      return true;
    }
    if (req.method === 'DELETE' && path === '/sessions/current') {
      const caller = await this.identify(req);
      if (caller) await signOut(caller.session);
      res.writeHead(204).end();
      return true;
    }
    return false;
  }

  close(): Promise<void> {
    return this.pool.end();
  }
}
