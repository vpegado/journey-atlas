// Signing in with OpenID Connect, as a worked example: this web front end is the gateway in front of
// the engine. It sends the person to the provider, checks who comes back, keeps the session, and tells
// the engine who asks with the Journey-Session header, which an engine host with SESSIONS=gateway
// trusts. The engines and the journeys know nothing about it. See "Signing in with OpenID Connect" in
// README.md.
//
// Sessions are kept in memory, so a restart signs everyone out and only one process can serve. A
// project of your own would keep them in a store its processes share, such as Redis or Postgres.
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import * as oidc from 'openid-client';
import { localPath } from '@journey-atlas/web-renderer';
import type { HostSessions } from '@journey-atlas/web-renderer';

export interface OidcOptions {
  /** The provider's issuer URL, such as `https://login.example.com`. Its discovery document gives the rest. */
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** This site's own URL, as browsers see it. The provider must allow `<publicUrl>/sign-in/callback`. */
  publicUrl: string;
  /** Shared with the engine's host: its SESSION_SECRET. */
  sessionSecret: string;
  /** Only for HTTPS, as the cookies must be in production. Default true. */
  secure?: boolean;
  log?: (line: string) => void;
}

export interface Login {
  /** For the renderer's `sessions` option. */
  sessions: HostSessions;
  /** Answers the requests that sign a person in and out; false for any other. */
  handle(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
}

/** A browser's session. Its id goes to the engine, and is not a secret; the cookie that finds it is. */
interface Session {
  id: string;
  /** The provider's issuer and its id for the person, or null before they have signed in. */
  user: string | null;
  /** Tells the provider whom to sign out. */
  idToken?: string;
  expires: number;
}

/** Someone who is at the provider: what must come back with them, and where they were going. */
interface Attempt {
  state: string;
  nonce: string;
  verifier: string;
  back: string;
  expires: number;
}

const SESSION_MS = 12 * 3600 * 1000;
const ATTEMPT_MS = 10 * 60 * 1000;
/** How long the engine may trust one header: it is made anew for each request. */
const HEADER_SECONDS = 60;

const FAILED = {
  en: ['Signing in failed', "We couldn't sign you in. Try again in a moment.", 'Back'],
  sv: ['Inloggningen misslyckades', 'Vi kunde inte logga in dig. Försök igen om en stund.', 'Tillbaka'],
} as const;

/** Values kept under a random secret, which only a cookie holds, until they expire. */
class Kept<T extends { expires: number }> {
  private readonly values = new Map<string, T>();

  add(value: T): string {
    const now = Date.now();
    for (const [key, { expires }] of this.values) if (expires <= now) this.values.delete(key);
    const key = randomBytes(32).toString('base64url');
    this.values.set(key, value);
    return key;
  }

  get(key: string | null): T | null {
    const value = key === null ? undefined : this.values.get(key);
    return value && value.expires > Date.now() ? value : null;
  }

  /** Takes a value out, so it can be used once. */
  take(key: string | null): T | null {
    const value = this.get(key);
    if (key !== null) this.values.delete(key);
    return value;
  }
}

export function createLogin(options: OidcOptions): Login {
  const { issuer, clientId, clientSecret, sessionSecret, secure = true, log = console.log } = options;
  const publicUrl = options.publicUrl.replace(/\/+$/, '');
  const redirectUri = `${publicUrl}/sign-in/callback`;
  const sessions = new Kept<Session>();
  const attempts = new Kept<Attempt>();

  // The provider is asked once, when first needed, and again if it could not be reached.
  let found: Promise<oidc.Configuration> | null = null;
  const provider = () => {
    const url = new URL(issuer);
    // Plain HTTP is only for a provider on this computer, such as dev/provider.ts.
    const local = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
    found ??= oidc
      .discovery(url, clientId, clientSecret, undefined, {
        // Also checks the ID token's signature, which TLS alone would otherwise vouch for.
        execute: [oidc.enableNonRepudiationChecks, ...(local ? [oidc.allowInsecureRequests] : [])],
      })
      .catch((err: unknown) => {
        found = null;
        throw err;
      });
    return found;
  };

  const cookie = (name: string) => `${secure ? '__Host-' : ''}${name}`;
  const setCookie = (res: ServerResponse, name: string, value: string, ms: number) =>
    res.appendHeader('Set-Cookie', `${cookie(name)}=${value}; Path=/; Max-Age=${ms / 1000}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
  const readCookie = (req: IncomingMessage, name: string): string | null => {
    const start = `${cookie(name)}=`;
    return (req.headers.cookie ?? '').split(';').map((c) => c.trim()).find((c) => c.startsWith(start))?.slice(start.length) ?? null;
  };
  const redirect = (res: ServerResponse, to: string) => void res.writeHead(303, { Location: to, 'Cache-Control': 'no-store' }).end();

  const startSession = (res: ServerResponse, session: Omit<Session, 'expires'>): Session => {
    const started = { ...session, expires: Date.now() + SESSION_MS };
    setCookie(res, 'web-session', sessions.add(started), SESSION_MS);
    return started;
  };

  /** `<payload>.<signature>`, as "Sessions and access" in engines/README.md describes it. */
  const header = ({ id, user }: Session): string => {
    const claims = { session: id, ...(user === null ? {} : { user }), exp: Math.floor(Date.now() / 1000) + HEADER_SECONDS };
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    return `${payload}.${createHmac('sha256', sessionSecret).update(payload).digest('hex')}`;
  };

  const failed = (req: IncomingMessage, res: ServerResponse, back: string, err: unknown) => {
    // The provider's own error code, never the tokens or the code in the address.
    const { error, code, message } = err as { error?: string; code?: string; message?: string };
    log(`error: signing in failed: ${[error, code, message].filter(Boolean).join(': ')}`);
    const lang = /^\s*sv\b/i.test(req.headers['accept-language'] ?? '') ? 'sv' : 'en';
    const [title, text, link] = FAILED[lang];
    res
      .writeHead(502, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
      .end(`<!doctype html><html lang="${lang}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><h1>${title}</h1><p>${text}</p><p><a href="${back}">${link}</a></p></html>`);
  };

  /** Sends the person to the provider, and remembers what must come back. */
  const signIn = async (req: IncomingMessage, res: ServerResponse) => {
    let body = '';
    for await (const chunk of req) if ((body += String(chunk)).length > 10_000) return void res.writeHead(413).end();
    const back = localPath(new URLSearchParams(body).get('return')) ?? '/';
    try {
      const config = await provider();
      const attempt = { state: oidc.randomState(), nonce: oidc.randomNonce(), verifier: oidc.randomPKCECodeVerifier() };
      const to = oidc.buildAuthorizationUrl(config, {
        redirect_uri: redirectUri,
        scope: 'openid',
        state: attempt.state,
        nonce: attempt.nonce,
        code_challenge: await oidc.calculatePKCECodeChallenge(attempt.verifier),
        code_challenge_method: 'S256',
      });
      setCookie(res, 'web-login', attempts.add({ ...attempt, back, expires: Date.now() + ATTEMPT_MS }), ATTEMPT_MS);
      redirect(res, to.href);
    } catch (err) {
      failed(req, res, back, err);
    }
  };

  /** The person is back from the provider: checks who they are, and signs their session in. */
  const callback = async (req: IncomingMessage, res: ServerResponse) => {
    const attempt = attempts.take(readCookie(req, 'web-login'));
    setCookie(res, 'web-login', '', 0);
    // Not a sign-in this browser started, or it took too long.
    if (!attempt) return redirect(res, '/');
    try {
      const config = await provider();
      const tokens = await oidc.authorizationCodeGrant(config, new URL(`${publicUrl}${req.url}`), {
        expectedState: attempt.state,
        expectedNonce: attempt.nonce,
        pkceCodeVerifier: attempt.verifier,
        idTokenExpected: true,
      });
      const { iss, sub } = tokens.claims()!;
      const user = `${iss}|${sub}`;
      // The session keeps its id, so the journeys started before signing in become the person's. Its
      // cookie is replaced, so one planted on them before is worth nothing now. Someone else signing in
      // gets a session of their own.
      const before = sessions.take(readCookie(req, 'web-session'));
      const id = before && (before.user === null || before.user === user) ? before.id : randomUUID();
      startSession(res, { id, user, ...(tokens.id_token ? { idToken: tokens.id_token } : {}) });
      redirect(res, attempt.back);
    } catch (err) {
      // The person changed their mind at the provider: back to where they were, as they were.
      if (err instanceof oidc.AuthorizationResponseError && err.error === 'access_denied') return redirect(res, attempt.back);
      failed(req, res, attempt.back, err);
    }
  };

  /** Ends the session here, and at the provider when it has a page for that. */
  const signOut = async (req: IncomingMessage, res: ServerResponse) => {
    const session = sessions.take(readCookie(req, 'web-session'));
    setCookie(res, 'web-session', '', 0);
    if (!session?.idToken) return redirect(res, '/');
    try {
      const config = await provider();
      if (!config.serverMetadata().end_session_endpoint) return redirect(res, '/');
      redirect(res, oidc.buildEndSessionUrl(config, { id_token_hint: session.idToken, post_logout_redirect_uri: `${publicUrl}/` }).href);
    } catch {
      redirect(res, '/');
    }
  };

  return {
    sessions: {
      visitor(req, res, starting) {
        const session = sessions.get(readCookie(req, 'web-session')) ?? (starting ? startSession(res, { id: randomUUID(), user: null }) : null);
        const headers: Record<string, string> = session ? { 'Journey-Session': header(session) } : {};
        return { headers, signedIn: Boolean(session?.user) };
      },
    },
    async handle(req, res) {
      const { pathname } = new URL(req.url ?? '/', 'http://web');
      if (req.method === 'GET' && pathname === '/sign-in/callback') {
        await callback(req, res);
        return true;
      }
      if (req.method !== 'POST' || (pathname !== '/sign-in' && pathname !== '/sign-out')) return false;
      // Another site may not sign a person in or out.
      if (req.headers['sec-fetch-site'] === 'cross-site') res.writeHead(403).end();
      else await (pathname === '/sign-in' ? signIn : signOut)(req, res);
      return true;
    },
  };
}
