// Renderer fixtures: every step and final state of this repository's journeys, as an instance's
// representation, for each example and locale, drawn by an engine's preview endpoint. Renderers
// that cannot run an engine in their tests, such as the iOS and Android libraries, read them.
//
// Usage, with an engine running with INSPECTOR on:
//   BASE_URL=http://localhost:4101 node conformance/renderer-fixtures.mjs check   # compare with the files
//   BASE_URL=http://localhost:4101 node conformance/renderer-fixtures.mjs write   # write the files again
//
// conformance/run.sh runs the check on every engine, so the files also show that the three agree.
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const JOURNEYS = ['J-014', 'J-015'];
const CHANNELS = ['ios', 'android'];
const INSTANCE = 'fixture';

const mode = process.argv[2];
const base = process.env.BASE_URL;
if (!['check', 'write'].includes(mode) || !base) {
  console.error('usage: BASE_URL=<engine> node conformance/renderer-fixtures.mjs check|write');
  process.exit(2);
}
const root = join(dirname(fileURLToPath(import.meta.url)), 'renderer-fixtures');

async function call(path, init = {}) {
  const res = await fetch(base + path, { ...init, headers: { Accept: 'application/json', ...init.headers } });
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path}: ${res.status} ${await res.text()}`);
  return { body: await res.json(), headers: res.headers };
}

/** JSON with every object's keys sorted, so files do not depend on an engine's key order. */
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])]));
  }
  return value;
}
const serialise = (value) => `${JSON.stringify(canonical(value), null, 2)}\n`;

/** Whether a view has an input field: a component, at any depth, with a `bind` prop. */
function hasInputs(node) {
  if (Array.isArray(node)) return node.some(hasInputs);
  if (!node || typeof node !== 'object') return false;
  if (typeof node.component === 'string' && typeof node.props?.bind === 'string') return true;
  return Object.values(node).some(hasInputs);
}

/**
 * The representation an instance in this state, on this context, would have. An instance offers
 * the events whose guard holds, or every event on a step with input fields; see "Inspector" and
 * "Representation" in engines/README.md.
 */
function representation(preview, journeyHref) {
  const self = `${journeyHref}/instances/${INSTANCE}`;
  const inputs = hasInputs(preview.view);
  const actions = {};
  for (const [event, tr] of Object.entries(preview.actions ?? {})) {
    if (tr.passes || inputs) actions[event] = { method: 'POST', href: `${self}/events/${encodeURIComponent(event)}` };
  }
  return {
    journey: preview.journey,
    version: preview.version,
    instance: INSTANCE,
    state: preview.state,
    ...(preview.outcome === undefined ? {} : { outcome: preview.outcome }),
    view: preview.view,
    context: preview.context,
    actions,
    links: { self: { href: self }, journey: { href: journeyHref }, history: { href: `${self}/history` } },
  };
}

/** Every fixture, by its path under renderer-fixtures/, as the text of its file. */
async function build() {
  const files = new Map();
  for (const id of JOURNEYS) {
    const { body: def } = await call(`/journeys/${id}/definition`);
    for (const [name, state] of Object.entries(def.machine.states)) {
      if (state.always) continue; // An instance never rests in a decision state.
      const examples = { ...(state.examples ?? {}), ...(def.examples ?? {}) };
      if (Object.keys(examples).length === 0) examples.none = {};
      for (const [example, context] of Object.entries(examples)) {
        for (const locale of def.locales) {
          for (const channel of CHANNELS) {
            const { body: preview, headers } = await call(`/journeys/${id}/states/${encodeURIComponent(name)}/preview`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'Accept-Language': locale, 'Journey-Channel': channel },
              body: JSON.stringify(context),
            });
            files.set(join(id, name, `${example}.${locale}.${channel}.json`), serialise({
              request: { journey: id, state: name, example, locale, channel },
              headers: { 'Content-Language': headers.get('content-language'), ETag: '"v1"' },
              representation: representation(preview, preview.links.journey.href),
            }));
          }
        }
      }
    }
  }
  return files;
}

async function onDisk(dir = root) {
  const found = [];
  let entries = [];
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return found; }
  for (const e of entries) {
    const path = join(dir, e.name);
    if (e.isDirectory()) found.push(...await onDisk(path));
    else if (e.name.endsWith('.json')) found.push(relative(root, path));
  }
  return found;
}

const files = await build();

if (mode === 'write') {
  await rm(root, { recursive: true, force: true });
  for (const [path, text] of files) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  console.log(`wrote ${files.size} renderer fixtures to ${relative(process.cwd(), root) || '.'}`);
} else {
  const problems = [];
  for (const [path, text] of files) {
    let current = null;
    try { current = await readFile(join(root, path), 'utf8'); } catch { /* missing */ }
    if (current === null) problems.push(`missing ${path}`);
    else if (current !== text) problems.push(`out of date ${path}`);
  }
  for (const path of await onDisk()) if (!files.has(path)) problems.push(`no longer made ${path}`);
  if (problems.length === 0) {
    console.log(`✔ renderer fixtures: ${files.size} up to date`);
  } else {
    console.log(`✖ renderer fixtures: ${problems.length} of ${files.size} differ; run them again with "write"`);
    for (const p of problems.slice(0, 20)) console.log(`    ${p}`);
    if (problems.length > 20) console.log(`    … and ${problems.length - 20} more`);
    process.exitCode = 1;
  }
}
