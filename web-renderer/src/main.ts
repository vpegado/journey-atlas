// Starts the web renderer in front of one engine.
// ENGINE_URL (default http://localhost:4001) is the engine's JSON API; PORT (default 4000) is ours.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { EngineClient } from './engine.ts';
import { createRenderer } from './server.ts';

const here = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));

export const ASSETS: Record<string, string> = {
  'tokens.css': here('../../design-system/web/dist/tokens.css'),
  'ds.js': here('../../design-system/web/dist/ds.js'),
  'ds.js.map': here('../../design-system/web/dist/ds.js.map'),
  'htmx.min.js': here('../node_modules/htmx.org/dist/htmx.min.js'),
  'idiomorph-ext.min.js': here('../node_modules/idiomorph/dist/idiomorph-ext.min.js'),
  'journey.js': here('../public/journey.js'),
  'renderer.css': here('../public/renderer.css'),
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 4000);
  const engineUrl = process.env.ENGINE_URL ?? 'http://localhost:4001';
  const missing = Object.entries(ASSETS).filter(([, file]) => !existsSync(file));
  if (missing.length) {
    console.error(`Missing assets: ${missing.map(([name]) => name).join(', ')}. Run npm install and npm run build:design-system.`);
    process.exit(1);
  }
  const server = createRenderer({ engine: new EngineClient(engineUrl), assets: ASSETS });
  server.listen(port, () => console.log(`Web renderer on http://localhost:${port}, engine ${engineUrl}`));
  // Change streams stay open until the browser closes them, so close every connection.
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      server.close(() => process.exit(0));
      server.closeAllConnections();
    });
  }
}
