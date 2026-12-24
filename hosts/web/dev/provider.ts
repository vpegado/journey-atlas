// A small OpenID Connect provider for trying sign-in on this computer and for the tests. Anyone can be
// anyone here: never use it for real. `npm run provider` starts it on http://localhost:4005.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

export interface ProviderOptions {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** The web front end's URL, which people are sent back to. */
  publicUrl: string;
}

export const PEOPLE = { kim: 'Kim Berg', robin: 'Robin Ek' };

const html = (body: string) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Test provider</title><h1>Test provider</h1>${body}</html>`;
const escape = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const same = (a: string, b: string) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

export async function createProvider({ issuer, clientId, clientSecret, publicUrl }: ProviderOptions): Promise<Server> {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test', alg: 'RS256', use: 'sig' };
  const redirectUri = `${publicUrl}/sign-in/callback`;
  const codes = new Map<string, { sub: string; nonce: string; challenge: string; expires: number }>();

  const page = (res: ServerResponse, status: number, body: string) => void res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' }).end(html(body));
  const json = (res: ServerResponse, status: number, body: unknown) => void res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));

  /** Asks who to be, then sends the person back with a code for them, or without one. */
  const authorize = (res: ServerResponse, query: URLSearchParams) => {
    if (query.get('client_id') !== clientId || query.get('redirect_uri') !== redirectUri) return page(res, 400, '<p>Unknown client or redirect URI.</p>');
    const as = query.get('as');
    if (as === null) {
      const hidden = [...query].map(([name, value]) => `<input type="hidden" name="${escape(name)}" value="${escape(value)}">`).join('');
      const people = Object.entries(PEOPLE).map(([sub, name]) => `<p><button name="as" value="${sub}">${name}</button></p>`).join('');
      return page(res, 200, `<p>Who do you want to be?</p><form action="/authorize">${hidden}${people}<p><button name="as" value="">Cancel</button></p></form>`);
    }
    const back = new URL(redirectUri);
    back.searchParams.set('state', query.get('state') ?? '');
    if (!Object.hasOwn(PEOPLE, as)) back.searchParams.set('error', 'access_denied');
    else if (query.get('code_challenge_method') !== 'S256') back.searchParams.set('error', 'invalid_request');
    else {
      const code = randomBytes(24).toString('base64url');
      codes.set(code, { sub: as, nonce: query.get('nonce') ?? '', challenge: query.get('code_challenge') ?? '', expires: Date.now() + 60_000 });
      back.searchParams.set('code', code);
    }
    res.writeHead(303, { Location: back.href }).end();
  };

  const token = async (req: IncomingMessage, res: ServerResponse) => {
    let body = '';
    for await (const chunk of req) body += String(chunk);
    const form = new URLSearchParams(body);
    if (!same(form.get('client_id') ?? '', clientId) || !same(form.get('client_secret') ?? '', clientSecret)) return json(res, 401, { error: 'invalid_client' });
    const code = codes.get(form.get('code') ?? '');
    codes.delete(form.get('code') ?? '');
    const challenge = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
    if (!code || code.expires < Date.now() || code.challenge !== challenge || form.get('redirect_uri') !== redirectUri) return json(res, 400, { error: 'invalid_grant' });
    const idToken = await new SignJWT({ nonce: code.nonce })
      .setProtectedHeader({ alg: 'RS256', kid: 'test' })
      .setIssuer(issuer).setAudience(clientId).setSubject(code.sub).setIssuedAt().setExpirationTime('5m')
      .sign(privateKey);
    json(res, 200, { access_token: randomBytes(24).toString('base64url'), token_type: 'Bearer', expires_in: 300, id_token: idToken });
  };

  return createServer((req, res) => {
    const url = new URL(req.url ?? '/', issuer);
    switch (`${req.method} ${url.pathname}`) {
      case 'GET /.well-known/openid-configuration':
        return json(res, 200, {
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          end_session_endpoint: `${issuer}/sign-out`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          token_endpoint_auth_methods_supported: ['client_secret_post'],
          code_challenge_methods_supported: ['S256'],
        });
      case 'GET /jwks':
        return json(res, 200, { keys: [jwk] });
      case 'GET /authorize':
        return authorize(res, url.searchParams);
      case 'POST /token':
        return void token(req, res).catch(() => json(res, 500, { error: 'server_error' }));
      case 'GET /sign-out': {
        // It remembers no one, so there is nothing to end here.
        const to = url.searchParams.get('post_logout_redirect_uri');
        return to === `${publicUrl}/` ? void res.writeHead(303, { Location: to }).end() : page(res, 200, '<p>You are signed out.</p>');
      }
      default:
        return page(res, 404, '<p>Not found.</p>');
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 4005);
  const issuer = `http://localhost:${port}`;
  const server = await createProvider({
    issuer,
    clientId: process.env.OIDC_CLIENT_ID ?? 'journey-atlas',
    clientSecret: process.env.OIDC_CLIENT_SECRET ?? 'test-only',
    publicUrl: process.env.PUBLIC_URL ?? 'http://localhost:4000',
  });
  server.listen(port, 'localhost', () => console.log(`Test provider on ${issuer}: anyone can be anyone, so never use it for real`));
}
