// This repository's web front end: the web renderer with the design system in design-system/web,
// in front of one engine.
// ENGINE_URL (default http://localhost:4001) is the engine's JSON API; PORT (default 4000) is ours.
// COOKIE_SECURE=false lets the session's cookies work over plain HTTP, which only Safari needs on localhost.
// OIDC_ISSUER signs people in with OpenID Connect instead of a journey; see oidc.ts and README.md.
// IOS_APP_IDS, ANDROID_PACKAGE and ANDROID_CERT_FINGERPRINTS let the apps open journey addresses; see app-links.ts.
// INSPECTOR=true serves the journey inspector, which needs the engine's inspector on too.
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRenderer } from '@journey-atlas/web-renderer';
import type { DesignSystem, RendererHandler, RendererOptions } from '@journey-atlas/web-renderer';
import { appLinkFiles, appLinksFrom } from './app-links.ts';
import type { AppLinks } from './app-links.ts';
import { createLogin } from './oidc.ts';
import type { Login } from './oidc.ts';
import { WEB_MAPPING } from '../../../design-system/web/src/mapping.ts';

const here = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));

/** The design system's build, and the theme that gives the renderer's page its tokens. */
export const DESIGN_SYSTEM: DesignSystem = {
  mapping: WEB_MAPPING,
  actionEvent: 'ds-action',
  assets: {
    'tokens.css': here('../../../design-system/web/dist/tokens.css'),
    'ds.js': here('../../../design-system/web/dist/ds.js'),
    'ds.js.map': here('../../../design-system/web/dist/ds.js.map'),
    'atlas-theme.css': here('../public/atlas-theme.css'),
  },
  stylesheets: ['tokens.css', 'atlas-theme.css'],
  scripts: ['ds.js'],
};

export function renderer(engine: string, log?: RendererOptions['log'], { inspector = false, editor = false, secure = true, login = null as Login | null, apps = null as AppLinks | null } = {}): RendererHandler {
  const appFile = apps ? appLinkFiles(apps) : () => false;
  // People sign in with a journey, J-015, unless the host has a login of its own.
  const sessions = login ? login.sessions : { signIn: 'J-015', secure };
  const render = createRenderer({ engine, designSystem: DESIGN_SYSTEM, inspector, editor, sessions, ...(log ? { log } : {}) });
  if (!login) return (req, res, next) => void (appFile(req, res) || render(req, res, next));
  return (req, res, next) =>
    void (appFile(req, res) || login.handle(req, res).then(
      (done) => done || render(req, res, next),
      (err: unknown) => {
        (log ?? console.log)(`error: ${(err as Error).message}`);
        if (res.headersSent) res.destroy();
        else res.writeHead(500).end();
      },
    ));
}

/** The apps the environment names, or none after a message when a setting is wrong. */
function appsFrom(env: NodeJS.ProcessEnv): AppLinks {
  try {
    return appLinksFrom(env);
  } catch (err) {
    return fail((err as Error).message);
  }
}

/** The login the environment asks for, or null when people sign in with a journey. */
function loginFrom(env: NodeJS.ProcessEnv, port: number, secure: boolean): Login | null {
  if (!env.OIDC_ISSUER) return null;
  const required = (name: string) => env[name] || fail(`${name} is required with OIDC_ISSUER`);
  return createLogin({
    issuer: env.OIDC_ISSUER,
    clientId: required('OIDC_CLIENT_ID'),
    clientSecret: required('OIDC_CLIENT_SECRET'),
    sessionSecret: required('SESSION_SECRET'),
    publicUrl: env.PUBLIC_URL ?? `http://localhost:${port}`,
    secure,
  });
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 4000);
  const engineUrl = process.env.ENGINE_URL ?? 'http://localhost:4001';
  const missing = Object.entries(DESIGN_SYSTEM.assets ?? {}).filter(([, file]) => !existsSync(file));
  if (missing.length) {
    console.error(`Missing assets: ${missing.map(([name]) => name).join(', ')}. Run npm run build:design-system.`);
    process.exit(1);
  }
  const inspector = process.env.INSPECTOR === 'true';
  // EDITOR=true offers the journey editor in the inspector; it changes nothing on the server.
  const editor = inspector && process.env.EDITOR === 'true';
  const secure = process.env.COOKIE_SECURE !== 'false';
  const login = loginFrom(process.env, port, secure);
  const server = createServer(renderer(engineUrl, undefined, { inspector, editor, secure, login, apps: appsFrom(process.env) }));
  server.listen(port, () => {
    console.log(`Web renderer on http://localhost:${port}, engine ${engineUrl}`);
    if (login) console.log(`Signing in with ${process.env.OIDC_ISSUER}`);
    if (inspector) console.log(`Journey inspector on http://localhost:${port}/inspector/${editor ? ', with the editor' : ''}`);
  });
  // Change streams stay open until the browser closes them, so close every connection.
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      server.close(() => process.exit(0));
      server.closeAllConnections();
    });
  }
}
