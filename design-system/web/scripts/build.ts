// Builds dist/: tokens.css, the component bundle ds.js, and the gallery. --serve rebuilds on change
// and serves the gallery at http://localhost:8010/gallery/.
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { loadTokens, toCss } from './tokens.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = `${root}dist`;
const serve = process.argv.includes('--serve');

mkdirSync(`${dist}/gallery`, { recursive: true });
const css = toCss(loadTokens());
writeFileSync(`${dist}/tokens.css`, css);
writeFileSync(`${dist}/gallery/tokens.css`, css);
copyFileSync(`${root}gallery/index.html`, `${dist}/gallery/index.html`);

const common: esbuild.BuildOptions = {
  bundle: true,
  format: 'esm',
  target: 'es2022',
  sourcemap: true,
  minify: !serve,
  logLevel: 'info',
};

await esbuild.build({ ...common, entryPoints: [`${root}src/index.ts`], outfile: `${dist}/ds.js` });
const gallery = await esbuild.context({ ...common, entryPoints: [`${root}gallery/gallery.ts`], outfile: `${dist}/gallery/gallery.js` });
if (serve) {
  await gallery.watch();
  const { port } = await gallery.serve({ servedir: dist, port: 8010 });
  console.log(`Gallery: http://localhost:${port}/gallery/`);
} else {
  await gallery.rebuild();
  await gallery.dispose();
}
