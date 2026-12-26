// Who a request comes from, when a gateway in front of the engine has checked it: the gateway signs
// the Journey-Session header with a secret it shares with this host. See "Sessions and access" in
// engines/README.md.
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Caller, Identify } from '@journey-atlas/engine';

/** The caller a header names, or null when it is missing, expired or not signed with the secret. */
export function readSession(header: string | undefined, secret: string, now = Date.now()): Caller | null {
  const [payload = '', signature = '', ...rest] = (header ?? '').split('.');
  const expected = createHmac('sha256', secret).update(payload).digest();
  const given = Buffer.from(signature, 'hex');
  if (rest.length || given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const { session, user = null, key = null, exp } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { session: string; user?: string | null; key?: string | null; exp: number };
  return typeof exp === 'number' && exp * 1000 > now ? { session, user, key } : null;
}

export const signedHeader = (secret: string): Identify => (req) => readSession(req.headers['journey-session'] as string | undefined, secret);
