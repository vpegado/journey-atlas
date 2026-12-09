import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setup } from 'xstate';
import { isPlainObject, parseDuration } from './util.js';

const STRICT_TIERS = new Set(['golden', 'core']);

// Compiles and validates one journey definition. Returns { journey, errors }.
export function compileJourney(raw, { schemas, copy, registry }) {
  const errors = [];
  const id = typeof raw?.id === 'string' ? raw.id : '(no id)';
  const err = (msg) => errors.push(`${id}: ${msg}`);

  if (!isPlainObject(raw)) return { errors: ['journey must be a JSON object'] };
  if (typeof raw.id !== 'string') err('id is required');
  if (!Number.isInteger(raw.version)) err('version must be an integer');
  if (!Array.isArray(raw.locales) || raw.locales.length === 0) err('locales must list at least one locale');
  const machine = raw.machine;
  if (!isPlainObject(machine) || !isPlainObject(machine.states)) {
    err('machine.states is required');
    return { errors };
  }
  const stateNames = Object.keys(machine.states);
  if (!stateNames.includes(machine.initial)) err(`machine.initial "${machine.initial}" is not a state`);

  const declaredGuards = isPlainObject(machine.guards) ? Object.keys(machine.guards) : [];
  const checkTransition = (t, at) => {
    const tr = typeof t === 'string' ? { target: t } : t;
    if (!isPlainObject(tr) || typeof tr.target !== 'string') {
      err(`${at}: must be a state name or an object with a target`);
      return null;
    }
    if (!stateNames.includes(tr.target)) err(`${at}: target "${tr.target}" is not a state`);
    if (tr.onError !== undefined && !stateNames.includes(tr.onError)) err(`${at}: onError "${tr.onError}" is not a state`);
    if (tr.guard !== undefined) {
      if (!declaredGuards.includes(tr.guard)) err(`${at}: guard "${tr.guard}" is not declared in machine.guards`);
      if (!registry.guards[tr.guard]) err(`${at}: guard "${tr.guard}" has no implementation in this engine`);
    }
    if (tr.invoke !== undefined && !registry.services[tr.invoke]) err(`${at}: invoke "${tr.invoke}" has no implementation in this engine`);
    return { target: tr.target, guard: tr.guard ?? null, invoke: tr.invoke ?? null, onError: tr.onError ?? null };
  };

  // anyState: entries with "after" are timers; the rest are events allowed in every non-final state.
  const anyEvents = {};
  const timers = [];
  for (const [event, t] of Object.entries(machine.anyState ?? {})) {
    const at = `machine.anyState.${event}`;
    if (isPlainObject(t) && t.after !== undefined) {
      const ms = parseDuration(t.after);
      if (ms === null) err(`${at}.after: "${t.after}" is not a supported ISO 8601 duration`);
      if (!stateNames.includes(t.target)) err(`${at}: target "${t.target}" is not a state`);
      timers.push({ event, after: ms, target: t.target });
    } else {
      const tr = checkTransition(t, at);
      if (tr) anyEvents[event] = tr;
    }
  }

  const states = {};
  const usedKeys = [];
  for (const [name, s] of Object.entries(machine.states)) {
    const at = `machine.states.${name}`;
    const final = s.type === 'final';
    const on = {};
    for (const [event, t] of Object.entries(s.on ?? {})) {
      const tr = checkTransition(t, `${at}.on.${event}`);
      if (tr) on[event] = tr;
    }
    if (final && Object.keys(on).length > 0) err(`${at}: a final state cannot have transitions`);
    if (!final && Object.keys(on).length === 0) err(`${at}: dead end; a state that is not final needs a transition`);
    const found = { copyKeys: [], actions: [], inputs: [] };
    if (s.view !== undefined) {
      schemas.validate(s.view, `${at}.view`, errors, found);
      for (const { action, at: where } of found.actions) {
        if (!(action in on) && !(action in anyEvents)) err(`${where}: action "${action}" is not a transition of ${name}`);
      }
      usedKeys.push(...found.copyKeys);
    }
    states[name] = { name, final, outcome: final ? (s.outcome ?? null) : null, view: s.view ?? null, on, inputs: found.inputs };
  }

  // Reachability from the initial state; anyState targets are reachable once any non-final state is.
  const reached = new Set();
  const queue = stateNames.includes(machine.initial) ? [machine.initial] : [];
  while (queue.length) {
    const name = queue.shift();
    if (reached.has(name)) continue;
    reached.add(name);
    const s = states[name];
    const next = Object.values(s.on).flatMap((t) => [t.target, t.onError]);
    if (!s.final) next.push(...Object.values(anyEvents).flatMap((t) => [t.target, t.onError]), ...timers.map((t) => t.target));
    for (const n of next) if (n && states[n] && !reached.has(n)) queue.push(n);
  }
  for (const name of stateNames) if (!reached.has(name)) err(`machine.states.${name}: unreachable from ${machine.initial}`);

  for (const { key, at } of usedKeys) {
    if (!copy.has(key)) err(`${at}: copy key "${key}" is not in the catalog`);
    else if (STRICT_TIERS.has(raw.tier)) {
      for (const locale of raw.locales ?? []) {
        if (!copy.hasLocale(key, locale)) err(`${at}: copy key "${key}" has no "${locale}" text, required for ${raw.tier} journeys`);
      }
    }
  }

  if (errors.length) return { errors };
  const journey = {
    id: raw.id,
    name: raw.name ?? raw.id,
    version: raw.version,
    tier: raw.tier ?? null,
    channels: raw.channels ?? [],
    locales: raw.locales,
    contextKeys: Object.keys(raw.context ?? {}),
    initial: machine.initial,
    states,
    anyEvents,
    timers,
    raw,
  };
  journey.machine = buildMachine(journey, registry);
  return { journey, errors };
}

// The XState machine the interpreter drives. A transition that invokes a side effect also gets an
// internal "<event>:error" transition to its onError state; timers are root-level events.
function buildMachine(journey, registry) {
  const guards = {};
  const states = {};
  for (const s of Object.values(journey.states)) {
    if (s.final) {
      states[s.name] = { type: 'final' };
      continue;
    }
    const on = {};
    for (const [event, t] of Object.entries(s.on)) {
      on[event] = t.guard ? { target: t.target, guard: t.guard } : { target: t.target };
      if (t.onError) on[`${event}:error`] = { target: t.onError };
      if (t.guard) guards[t.guard] = ({ context }) => registry.guards[t.guard](context);
    }
    states[s.name] = { on };
  }
  const rootOn = {};
  for (const [event, t] of Object.entries(journey.anyEvents)) {
    rootOn[event] = t.guard ? { target: `.${t.target}`, guard: t.guard } : { target: `.${t.target}` };
    if (t.onError) rootOn[`${event}:error`] = { target: `.${t.onError}` };
    if (t.guard) guards[t.guard] = ({ context }) => registry.guards[t.guard](context);
  }
  for (const t of journey.timers) rootOn[t.event] = { target: `.${t.target}` };
  return setup({ guards }).createMachine({ id: journey.id, initial: journey.initial, context: {}, on: rootOn, states });
}

export function readJourneyFiles(dirs) {
  const files = [];
  for (const dir of dirs) {
    for (const f of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) files.push(join(dir, f));
  }
  return files.map((file) => ({ file, raw: JSON.parse(readFileSync(file, 'utf8')) }));
}
