// This repository's web front end: the web renderer with the design system in design-system/web,
// in front of one engine.
// ENGINE_URL (default http://localhost:4001) is the engine's JSON API; PORT (default 4000) is ours.
// COOKIE_SECURE=false lets the session's cookies work over plain HTTP, which only Safari needs on localhost.
// INSPECTOR=true serves the journey inspector, which needs the engine's inspector on too.
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRenderer } from '@journey-atlas/web-renderer';
import type { DesignSystem, RendererOptions } from '@journey-atlas/web-renderer';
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

export function renderer(engine: string, log?: RendererOptions['log'], { inspector = false, editor = false, secure = true } = {}) {
  return createRenderer({ engine, designSystem: DESIGN_SYSTEM, inspector, editor, sessions: { signIn: 'J-015', secure }, ...(log ? { log } : {}) });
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
  const server = createServer(renderer(engineUrl, undefined, { inspector, editor, secure: process.env.COOKIE_SECURE !== 'false' }));
  server.listen(port, () => {
    console.log(`Web renderer on http://localhost:${port}, engine ${engineUrl}`);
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
