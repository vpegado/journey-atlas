// Renderer fixtures: every step and final state of this repository's journeys, as an instance's
// representation, for each example and locale, drawn by an engine's preview endpoint. Renderers
// that cannot run an engine in their tests, such as the iOS and Android libraries, read them.
//
// Usage, with an engine running with INSPECTOR on:
//   BASE_URL=http://localhost:4101 node conformance/renderer-fixtures.mjs check   # compare with the files
//   BASE_URL=http://localhost:4101 node conformance/renderer-fixtures.mjs write   # write the files again
//
// conformance/run.sh runs the check on every engine, so the files also show that the three agree.
//
// Each is drawn a second time for the oldest supported app on its platform, with the components
// in design-system/supported.json as Journey-Components. Where that differs, as after a downgrade,
// it is kept under oldest/ at the same path; a step that app would get as a fallback is an error,
// unless supported.json accepts it.
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const JOURNEYS = ['J-014', 'J-015', 'J-016', 'J-017', 'J-019'];
const CHANNELS = ['ios', 'android'];
const INSTANCE = 'fixture';

const mode = process.argv[2];
const base = process.env.BASE_URL;
if (!['check', 'write'].includes(mode) || !base) {
  console.error('usage: BASE_URL=<engine> node conformance/renderer-fixtures.mjs check|write');
  process.exit(2);
}
const root = join(dirname(fileURLToPath(import.meta.url)), 'renderer-fixtures');
const supported = JSON.parse(await readFile(join(dirname(fileURLToPath(import.meta.url)), '../design-system/supported.json'), 'utf8'));
const unreachable = [];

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
            const draw = (extra = {}) => call(`/journeys/${id}/states/${encodeURIComponent(name)}/preview`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'Accept-Language': locale, 'Journey-Channel': channel, ...extra },
              body: JSON.stringify(context),
            });
            const path = join(id, name, `${example}.${locale}.${channel}.json`);
            const { body: preview, headers } = await draw();
            const plain = representation(preview, preview.links.journey.href);
            files.set(path, serialise({
              request: { journey: id, state: name, example, locale, channel },
              headers: { 'Content-Language': headers.get('content-language'), ETag: '"v1"' },
              representation: plain,
            }));
            // Only for a journey that reaches apps on this platform, as in the hosts' validation.
            const oldest = (def.channels ?? []).includes(channel) ? supported.platforms[channel] : undefined;
            if (!oldest) continue;
            const { body: old } = await draw({ 'Journey-Components': oldest.components.join(', ') });
            if (old.fallback && supported.accepted?.[`${id}.${name}`] === undefined) {
              unreachable.push(`${path}: the oldest supported ${channel} app (${oldest.oldest}) gets a fallback for ${old.fallback.components.join(', ')}`);
            }
            const fitted = { ...representation(old, old.links.journey.href), ...(old.fallback ? { fallback: old.fallback } : {}) };
            if (serialise(fitted) !== serialise(plain)) {
              files.set(join('oldest', path), serialise({
                request: { journey: id, state: name, example, locale, channel, components: 'oldest' },
                headers: { 'Content-Language': headers.get('content-language'), ETag: '"v1"' },
                representation: fitted,
              }));
            }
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
const oldestCount = [...files.keys()].filter((p) => p.startsWith('oldest')).length;
const oldestNote = `, ${oldestCount} of them for the oldest supported apps`;
if (unreachable.length) {
  console.log(`✖ renderer fixtures: ${unreachable.length} steps the oldest supported apps cannot draw`);
  for (const p of unreachable.slice(0, 20)) console.log(`    ${p}`);
  process.exitCode = 1;
}

if (mode === 'write') {
  await rm(root, { recursive: true, force: true });
  for (const [path, text] of files) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  console.log(`wrote ${files.size} renderer fixtures${oldestNote} to ${relative(process.cwd(), root) || '.'}`);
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
    console.log(`✔ renderer fixtures: ${files.size} up to date${oldestNote}`);
  } else {
    console.log(`✖ renderer fixtures: ${problems.length} of ${files.size} differ; run them again with "write"`);
    for (const p of problems.slice(0, 20)) console.log(`    ${p}`);
    if (problems.length > 20) console.log(`    … and ${problems.length - 20} more`);
    process.exitCode = 1;
  }
}
