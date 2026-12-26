import { setup } from 'xstate';
import type { AnyStateMachine } from 'xstate';
import type { Copy } from './copy.ts';
import type { Found, Schemas } from './schemas.ts';
import type { Call, Json, JsonObject, Journey, Registry, Session, Stage, State, TextRef, Timer, Transition, ViewNode } from './types.ts';
import { checkHealth } from './health.ts';
import { checkMarks, lostMarks, withheldBy } from './marks.ts';
import { checkRetention } from './retention.ts';
import { isPlainObject, parseDuration } from './util.ts';

const STRICT_TIERS = new Set(['golden', 'core']);

export interface CompileDeps {
  schemas: Schemas;
  copy: Copy;
  registry: Registry;
}

export type CompileResult = { journey: Journey; errors: [] } | { journey?: undefined; errors: string[] };

const asObject = (v: Json | undefined): JsonObject => (isPlainObject(v) ? v : {});

// Compiles and validates one journey definition.
export function compileJourney(raw: Json, { schemas, copy, registry }: CompileDeps): CompileResult {
  if (!isPlainObject(raw)) return { errors: ['journey must be a JSON object'] };
  const errors: string[] = [];
  const id = typeof raw.id === 'string' ? raw.id : '(no id)';
  const err = (msg: string) => errors.push(`${id}: ${msg}`);

  if (typeof raw.id !== 'string') err('id is required');
  if (!Number.isInteger(raw.version)) err('version must be an integer');
  const locales = Array.isArray(raw.locales) ? raw.locales.map(String) : [];
  if (locales.length === 0) err('locales must list at least one locale');
  if (raw.path !== undefined) {
    if (typeof raw.path !== 'string' || !PATH.test(raw.path)) err('path must be lower-case letters and digits, in words joined by single hyphens');
    else if (RESERVED_PATHS.includes(raw.path)) err(`path "${raw.path}" is reserved`);
  }
  const machine = raw.machine;
  if (!isPlainObject(machine) || !isPlainObject(machine.states)) {
    err('machine.states is required');
    return { errors };
  }
  const rawStates = machine.states;
  const stateNames = Object.keys(rawStates);
  const initial = machine.initial;
  if (typeof initial !== 'string' || !stateNames.includes(initial)) err(`machine.initial "${initial}" is not a state`);

  const declaredGuards = Object.keys(asObject(machine.guards));
  const checkTransition = (t: Json, at: string): Transition | null => {
    const tr = typeof t === 'string' ? { target: t } : t;
    if (!isPlainObject(tr) || typeof tr.target !== 'string') {
      err(`${at}: must be a state name or an object with a target`);
      return null;
    }
    const guard = typeof tr.guard === 'string' ? tr.guard : null;
    const invoke = typeof tr.invoke === 'string' ? tr.invoke : null;
    const onError = typeof tr.onError === 'string' ? tr.onError : null;
    if (tr.checkRequired !== undefined && typeof tr.checkRequired !== 'boolean') err(`${at}: checkRequired must be true or false`);
    if (!stateNames.includes(tr.target)) err(`${at}: target "${tr.target}" is not a state`);
    if (onError !== null && !stateNames.includes(onError)) err(`${at}: onError "${onError}" is not a state`);
    if (guard !== null) {
      if (!declaredGuards.includes(guard)) err(`${at}: guard "${guard}" is not declared in machine.guards`);
      if (!registry.guards[guard]) err(`${at}: guard "${guard}" has no implementation in this engine`);
    }
    if (invoke !== null && !registry.services[invoke]) err(`${at}: invoke "${invoke}" has no implementation in this engine`);
    return { target: tr.target, guard, invoke, onError, checkRequired: tr.checkRequired !== false };
  };

  // anyState: entries with "after" are timers; the rest are events allowed in every non-final state.
  const anyEvents: Record<string, Transition> = {};
  const timers: Timer[] = [];
  for (const [event, t] of Object.entries(asObject(machine.anyState))) {
    const at = `machine.anyState.${event}`;
    if (isPlainObject(t) && t.after !== undefined) {
      const ms = parseDuration(t.after);
      if (ms === null) err(`${at}.after: "${t.after}" is not a supported ISO 8601 duration`);
      const target = String(t.target);
      if (!stateNames.includes(target)) err(`${at}: target "${target}" is not a state`);
      if (t.pausesOnFallback !== undefined && typeof t.pausesOnFallback !== 'boolean') err(`${at}.pausesOnFallback: must be true or false`);
      timers.push({ event, after: ms ?? 0, target, pausesOnFallback: t.pausesOnFallback !== false });
    } else {
      const tr = checkTransition(t, at);
      if (tr) anyEvents[event] = tr;
    }
  }

  const states: Record<string, State> = {};
  const usedKeys: Found['copyKeys'] = [];
  const contextKeys = Object.keys(asObject(raw.context));
  for (const [name, value] of Object.entries(rawStates)) {
    const s = asObject(value);
    const at = `machine.states.${name}`;
    const final = s.type === 'final';
    const on: Record<string, Transition> = {};
    for (const [event, t] of Object.entries(asObject(s.on))) {
      const tr = checkTransition(t, `${at}.on.${event}`);
      if (tr) on[event] = tr;
    }
    // A decision state: "always" instead of "on" and a view.
    let always: Transition[] | null = null;
    if (s.always !== undefined) {
      if (!Array.isArray(s.always) || s.always.length === 0) err(`${at}.always: must be a list of transitions`);
      else {
        always = [];
        s.always.forEach((t, i) => {
          const tr = checkTransition(t, `${at}.always[${i}]`);
          if (!tr) return;
          if (tr.invoke !== null || tr.onError !== null) err(`${at}.always[${i}]: a decision cannot invoke a side effect`);
          always!.push(tr);
        });
        if (always.length && always.at(-1)!.guard !== null) err(`${at}.always: the last entry needs no guard, so the decision always moves on`);
        if (final || Object.keys(on).length > 0 || s.view !== undefined || s.load !== undefined || s.title !== undefined) {
          err(`${at}: a decision state has only "always", no "on", view, title, load or final type`);
        }
        if (name === initial) err(`${at}: the initial state cannot be a decision state`);
      }
    }
    if (final && Object.keys(on).length > 0) err(`${at}: a final state cannot have transitions`);
    // A call state: another journey runs, and its outcome picks where this one goes on.
    const call = s.call === undefined ? null : checkCall(s.call, `${at}.call`, stateNames, contextKeys, err);
    if (s.call !== undefined) {
      if (['on', 'always', 'view', 'title', 'load', 'onLoadError', 'type'].some((k) => s[k] !== undefined)) {
        err(`${at}: a call state has only "call", no "on", "always", view, title, load or final type`);
      }
      if (name === initial) err(`${at}: the initial state cannot be a call state`);
    }
    if (!final && always === null && s.call === undefined && Object.keys(on).length === 0) err(`${at}: dead end; a state that is not final needs a transition`);
    const found: Found = { copyKeys: [], actions: [], inputs: [] };
    if (s.view !== undefined) {
      schemas.validate(s.view, `${at}.view`, errors, found);
      for (const { action, at: where } of found.actions) {
        if (!(action in on) && !(action in anyEvents)) err(`${where}: action "${action}" is not a transition of ${name}`);
      }
      usedKeys.push(...found.copyKeys);
    }
    // What the state is called, for a page title: copy, as a view's text props are.
    let title: TextRef | null = null;
    if (s.title !== undefined) {
      const t = s.title;
      if (!isPlainObject(t) || typeof t.key !== 'string') err(`${at}.title: must be a copy key, such as { "key": "..." }`);
      else if (t.args !== undefined && (!isPlainObject(t.args) || Object.values(t.args).some((v) => typeof v !== 'string'))) {
        err(`${at}.title.args: must map argument names to context paths`);
      } else {
        title = t as unknown as TextRef;
        usedKeys.push({ key: t.key, at: `${at}.title` });
      }
    }
    // Context data providers, run whenever an instance comes to rest here.
    let load: string[] = [];
    if (s.load !== undefined) {
      const names = typeof s.load === 'string' ? [s.load] : s.load;
      if (!Array.isArray(names) || names.length === 0 || names.some((n) => typeof n !== 'string')) {
        err(`${at}.load: must be a provider name or a list of them`);
      } else {
        load = names as string[];
        for (const p of load) if (!registry.providers[p]) err(`${at}.load: provider "${p}" has no implementation in this engine`);
      }
    }
    // A final state may go on to another journey, starting it with values from this one's context.
    let then: State['then'] = null;
    if (s.then !== undefined) {
      const t = asObject(s.then);
      const mapping = asObject(t.context);
      if (!final) err(`${at}.then: only a final state can go on to another journey`);
      else if (typeof t.journey !== 'string' || t.journey === '') err(`${at}.then.journey: must name a journey`);
      else if (t.context !== undefined && (Object.keys(mapping).length === 0 || Object.values(mapping).some((v) => typeof v !== 'string'))) {
        err(`${at}.then.context: must map context paths of ${t.journey} to context paths of this journey`);
      } else {
        for (const from of Object.values(mapping) as string[]) {
          if (!contextKeys.includes(from.split('.')[0]!)) err(`${at}.then.context: "${from}" is not in this journey's context`);
        }
        then = { journey: t.journey, context: mapping as Record<string, string> };
      }
    }
    const onLoadError = typeof s.onLoadError === 'string' ? s.onLoadError : null;
    if (s.onLoadError !== undefined) {
      if (onLoadError === null || !stateNames.includes(onLoadError)) err(`${at}.onLoadError: "${s.onLoadError}" is not a state`);
      if (s.load === undefined) err(`${at}.onLoadError: only a state with "load" can have onLoadError`);
    }
    states[name] = {
      name,
      final,
      outcome: final && typeof s.outcome === 'string' ? s.outcome : null,
      title,
      view: s.view === undefined ? null : (s.view as unknown as ViewNode),
      on,
      always,
      inputs: found.inputs,
      load,
      onLoadError,
      then,
      call,
    };
  }

  // Reachability from the initial state; anyState targets are reachable once any non-final state is.
  const reached = new Set<string>();
  const queue = typeof initial === 'string' && states[initial] ? [initial] : [];
  while (queue.length) {
    const name = queue.shift()!;
    if (reached.has(name)) continue;
    reached.add(name);
    const s = states[name]!;
    const next = [...Object.values(s.on), ...(s.always ?? [])].flatMap((t) => [t.target, t.onError]);
    next.push(s.onLoadError);
    if (s.call) next.push(...Object.values(s.call.on).map((t) => t.target), s.call.onError);
    if (!s.final && !s.call) next.push(...Object.values(anyEvents).flatMap((t) => [t.target, t.onError]));
    if (!s.final) next.push(...timers.map((t) => t.target));
    for (const n of next) if (n && states[n] && !reached.has(n)) queue.push(n);
  }
  for (const name of stateNames) if (!reached.has(name)) err(`machine.states.${name}: unreachable from ${initial}`);

  // Decision states that lead to each other in a loop would never come to rest.
  for (const start of Object.values(states).filter((s) => s.always)) {
    const seen = new Set<string>();
    const walk = (name: string): boolean => {
      if (name === start.name && seen.size > 0) return true;
      if (seen.has(name)) return false;
      seen.add(name);
      return (states[name]?.always ?? []).some((t) => walk(t.target));
    };
    if (walk(start.name)) err(`machine.states.${start.name}.always: decision states lead back to ${start.name} in a loop`);
  }

  // A failed load moves the instance once: its fallback loads nothing and decides nothing, so it rests there.
  // The same holds for a call that fails.
  for (const s of Object.values(states)) {
    for (const [where, target] of [['onLoadError', s.onLoadError], ['call.onError', s.call?.onError]] as const) {
      const fallback = target ? states[target] : undefined;
      if (!fallback) continue;
      const at = `machine.states.${s.name}.${where}: "${fallback.name}"`;
      if (fallback.always) err(`${at} is a decision state`);
      if (fallback.call) err(`${at} is a call state`);
      if (fallback.load.length) err(`${at} has a load of its own`);
    }
  }

  const tier = typeof raw.tier === 'string' ? raw.tier : null;
  for (const { key, at } of usedKeys) {
    if (!copy.has(key)) err(`${at}: copy key "${key}" is not in the catalog`);
    else if (tier && STRICT_TIERS.has(tier)) {
      for (const locale of locales) {
        if (!copy.hasLocale(key, locale)) err(`${at}: copy key "${key}" has no "${locale}" text, required for ${tier} journeys`);
      }
    }
  }

  const events = new Set([...Object.values(states).flatMap((s) => Object.keys(s.on)), ...Object.keys(anyEvents)]);
  const { stageOf, stages } = checkStages(raw.stages, stateNames, events, err);
  const health = checkHealth(raw.health, err);
  const startContext = checkStartContext(raw.startContext, contextKeys, err);
  const marks = checkMarks(raw.data, contextKeys, err);
  const retention = checkRetention(raw.retention, marks, err);
  checkExamples(raw.examples, 'examples', contextKeys, err);
  // A state's own examples sit beside the journey's, so their names must not repeat the journey's.
  const journeyExamples = isPlainObject(raw.examples) ? Object.keys(raw.examples) : [];
  for (const [name, value] of Object.entries(rawStates)) {
    const at = `machine.states.${name}.examples`;
    const own = asObject(value).examples;
    checkExamples(own, at, contextKeys, err);
    if (!isPlainObject(own)) continue;
    for (const example of Object.keys(own)) {
      if (journeyExamples.includes(example)) err(`${at}.${example}: the journey has an example of that name`);
    }
  }

  if (errors.length) return { errors };
  const base = {
    id,
    name: typeof raw.name === 'string' ? raw.name : id,
    version: raw.version as number,
    tier,
    channels: Array.isArray(raw.channels) ? raw.channels : [],
    locales,
    contextKeys: Object.keys(asObject(raw.context)),
    startContext,
    marks,
    withheld: Object.fromEntries(Object.values(states).map((s) => [s.name, withheldBy(marks, s.view, contextKeys)])),
    retention,
    path: typeof raw.path === 'string' ? raw.path : id,
    stageOf,
    stages,
    initial: initial as string,
    states,
    anyEvents,
    timers,
    health,
    raw,
  };
  return { journey: { ...base, machine: buildMachine(base, registry) }, errors: [] };
}

// A state's call: the journey's name, the context it starts with, and a target for each outcome.
// What needs the called journey itself is checked by callErrors.
function checkCall(raw: Json, at: string, stateNames: string[], contextKeys: string[], err: (msg: string) => void): Call | null {
  const c = asObject(raw);
  if (typeof c.journey !== 'string' || c.journey === '') {
    err(`${at}.journey: must name a journey`);
    return null;
  }
  const isMapping = (m: Json | undefined) => m === undefined || (isPlainObject(m) && Object.keys(m).length > 0 && Object.values(m).every((v) => typeof v === 'string'));
  if (!isMapping(c.context)) err(`${at}.context: must map context paths of ${c.journey} to context paths of this journey`);
  else {
    for (const from of Object.values(asObject(c.context)) as string[]) {
      if (!contextKeys.includes(from.split('.')[0]!)) err(`${at}.context: "${from}" is not in this journey's context`);
    }
  }
  const on: Call['on'] = {};
  if (!isPlainObject(c.on) || Object.keys(c.on).length === 0) err(`${at}.on: must map the outcomes of ${c.journey} to where this journey goes on`);
  for (const [outcome, t] of Object.entries(asObject(c.on))) {
    const where = `${at}.on.${outcome}`;
    const tr = typeof t === 'string' ? { target: t } : t;
    if (!isPlainObject(tr) || typeof tr.target !== 'string') {
      err(`${where}: must be a state name or an object with a target`);
      continue;
    }
    if (!stateNames.includes(tr.target)) err(`${where}: target "${tr.target}" is not a state`);
    const context = (tr as JsonObject).context;
    if (!isMapping(context)) err(`${where}.context: must map context paths of this journey to context paths of ${c.journey}`);
    else {
      for (const to of Object.keys(asObject(context))) {
        if (!contextKeys.includes(to.split('.')[0]!)) err(`${where}.context: "${to}" is not in this journey's context`);
      }
    }
    on[outcome] = { target: tr.target, context: asObject(context) as Record<string, string> };
  }
  if (typeof c.onError !== 'string' || !stateNames.includes(c.onError)) err(`${at}.onError: "${c.onError}" is not a state`);
  return { journey: c.journey, context: asObject(c.context) as Record<string, string>, on, onError: String(c.onError) };
}

/** What a journey's `path` may be: lower-case words joined by single hyphens. */
const PATH = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Paths the web renderer serves other things under. */
const RESERVED_PATHS = ['journeys', 'inspector', 'assets'];

// A journey's stages, when present: each names states the journey has, and no state is in two.
function checkStages(
  raw: Json | undefined,
  stateNames: string[],
  events: Set<string>,
  err: (msg: string) => void,
): { stageOf: Record<string, string>; stages: Stage[] } {
  const stageOf: Record<string, string> = {};
  const stages: Stage[] = [];
  if (raw === undefined) return { stageOf, stages };
  if (!Array.isArray(raw)) {
    err('stages must be a list of stages');
    return { stageOf, stages };
  }
  const ids = new Set<string>();
  raw.forEach((stage, i) => {
    const at = `stages[${i}]`;
    if (!isPlainObject(stage) || typeof stage.id !== 'string' || stage.id === '' || !Array.isArray(stage.states)) {
      err(`${at} must have an id and a list of states`);
      return;
    }
    if (ids.has(stage.id)) err(`${at}: there is already a stage "${stage.id}"`);
    ids.add(stage.id);
    for (const state of stage.states) {
      if (typeof state !== 'string' || !stateNames.includes(state)) err(`${at}.states: "${String(state)}" is not a state`);
      else if (stageOf[state] !== undefined) err(`${at}.states: "${state}" is already in stage "${stageOf[state]}"`);
      else stageOf[state] = stage.id;
    }
    // How the stage is entered from another one, such as by an address that names it.
    let enter: Stage['enter'] = null;
    if (stage.enter !== undefined) {
      const e = stage.enter;
      if (!isPlainObject(e) || typeof e.event !== 'string') err(`${at}.enter: must name an event, such as { "event": "..." }`);
      else if (!events.has(e.event)) err(`${at}.enter.event: "${e.event}" is not an event of any state`);
      else if (e.values !== undefined && !isPlainObject(e.values)) err(`${at}.enter.values: must be an object of the values the event is sent`);
      else enter = { event: e.event, values: (e.values as JsonObject | undefined) ?? {} };
    }
    stages.push({ id: stage.id, states: stage.states.filter((s): s is string => typeof s === 'string'), enter });
  });
  return { stageOf, stages };
}

// The context paths a client may set when it starts an instance: none when the journey lists none.
function checkStartContext(raw: Json | undefined, contextKeys: string[], err: (msg: string) => void): string[][] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || !raw.every((p) => typeof p === 'string' && p.split('.').every((key) => key !== ''))) {
    err('startContext must be a list of context paths');
    return [];
  }
  const paths = (raw as string[]).map((p) => p.split('.'));
  for (const path of paths) {
    if (!contextKeys.includes(path[0]!)) err(`startContext: "${path.join('.')}" is not in this journey's context`);
  }
  return paths;
}

// A journey's or a state's examples, at `at`: named contexts for previews, each using only keys the journey declares.
function checkExamples(examples: Json | undefined, at: string, contextKeys: string[], err: (msg: string) => void): void {
  if (examples === undefined) return;
  if (!isPlainObject(examples)) {
    err(`${at} must be an object of named contexts`);
    return;
  }
  for (const [name, example] of Object.entries(examples)) {
    if (!isPlainObject(example)) {
      err(`${at}.${name} must be a JSON object`);
      continue;
    }
    for (const key of Object.keys(example)) {
      if (!contextKeys.includes(key)) err(`${at}.${name}: "${key}" is not declared in the journey's context`);
    }
  }
}

/**
 * The journey file as loaded, for the definition endpoint: a copy in which every transition, in
 * `on`, `always` and `anyState`, is in object form. See "Inspector" in engines/README.md.
 */
export function definitionOf(journey: Journey): JsonObject {
  const def = structuredClone(journey.raw);
  const asTransition = (t: Json): Json => (typeof t === 'string' ? { target: t } : t);
  const machine = asObject(def.machine);
  for (const state of Object.values(asObject(machine.states))) {
    if (!isPlainObject(state)) continue;
    if (isPlainObject(state.on)) for (const [event, t] of Object.entries(state.on)) state.on[event] = asTransition(t);
    if (Array.isArray(state.always)) state.always = state.always.map(asTransition);
    const outcomes = asObject(state.call).on;
    if (isPlainObject(outcomes)) for (const [outcome, t] of Object.entries(outcomes)) outcomes[outcome] = asTransition(t);
  }
  if (isPlainObject(machine.anyState)) for (const [event, t] of Object.entries(machine.anyState)) machine.anyState[event] = asTransition(t);
  return def;
}

// The XState machine that checks an event's guard and fires timers, which are root-level events.
function buildMachine(journey: Omit<Journey, 'machine'>, registry: Registry): AnyStateMachine {
  type XTransition = { target: string; guard?: string };
  const guards: Record<string, (args: { context: JsonObject; event: { session?: Session | null } }) => boolean> = {};
  const toX = (t: Transition, prefix = ''): XTransition => {
    if (t.guard) {
      const guard = registry.guards[t.guard]!;
      guards[t.guard] = ({ context, event }) => guard(context, event.session ?? null);
      return { target: prefix + t.target, guard: t.guard };
    }
    return { target: prefix + t.target };
  };
  const states: Record<string, { type: 'final' } | { on: Record<string, XTransition> }> = {};
  for (const s of Object.values(journey.states)) {
    if (s.final) {
      states[s.name] = { type: 'final' };
      continue;
    }
    const on: Record<string, XTransition> = {};
    for (const [event, t] of Object.entries(s.on)) {
      on[event] = toX(t);
    }
    states[s.name] = { on };
  }
  const rootOn: Record<string, XTransition> = {};
  for (const [event, t] of Object.entries(journey.anyEvents)) {
    rootOn[event] = toX(t, '.');
  }
  for (const t of journey.timers) rootOn[t.event] = { target: `.${t.target}` };
  // The machine's shape comes from data, so XState cannot type it statically.
  const config = { id: journey.id, initial: journey.initial, context: {}, on: rootOn, states };
  return setup({ guards } as never).createMachine(config as never) as unknown as AnyStateMachine;
}

/**
 * What a journey's tier asks of its file. Not part of compiling it, so a version stored before the
 * tier asked for it still runs.
 */
export function tierErrors({ tier, raw }: Journey): string[] {
  if (tier !== 'golden') return [];
  return [
    ...(raw.data === undefined ? ['data is missing: a golden journey must say which values are personal or sensitive, or {} for none'] : []),
    ...(raw.retention === undefined ? ['retention is missing: a golden journey must say how long its instances are kept'] : []),
  ];
}

/** A journey's path must not be another journey's path or id, or one of the two would never be found. */
export function pathErrors(journey: Journey, journeys: Map<string, Journey>): string[] {
  const errors: string[] = [];
  for (const other of journeys.values()) {
    if (other.id === journey.id) continue;
    if (other.path === journey.path) errors.push(`path: "${journey.path}" is also ${other.id}'s path`);
    else if (other.id === journey.path) errors.push(`path: "${journey.path}" is the id of another journey`);
  }
  return errors;
}

/** A candidate stands beside the loaded version of a journey: at the same path, with a version of its own that is to replace it. */
export function candidateErrors(candidate: Journey, journeys: Map<string, Journey>): string[] {
  const current = journeys.get(candidate.id);
  if (!current) return ['is a candidate for a journey that is not loaded'];
  return [
    ...(candidate.version > current.version ? [] : [`version: must be above the current version, ${current.version}`]),
    ...(candidate.path === current.path ? [] : [`path: must be the current version's, "${current.path}"`]),
  ];
}

/** How a journey goes on to others and calls them, checked against those given. */
export const linkErrors = (journey: Journey, journeys: Map<string, Journey>): string[] => [...thenErrors(journey, journeys), ...callErrors(journey, journeys)];

/** Where a journey's final states go on to: each journey must be among those given, and take the context it is given. */
export function thenErrors(journey: Journey, journeys: Map<string, Journey>): string[] {
  const errors: string[] = [];
  for (const state of Object.values(journey.states)) {
    if (!state.then) continue;
    const at = `machine.states.${state.name}.then`;
    const next = journeys.get(state.then.journey);
    if (!next) {
      errors.push(`${at}.journey: "${state.then.journey}" is not a journey`);
      continue;
    }
    for (const to of Object.keys(state.then.context)) {
      if (!next.contextKeys.includes(to.split('.')[0]!)) errors.push(`${at}.context: "${to}" is not in ${next.id}'s context`);
    }
    errors.push(...lostMarks(state.then.context, journey.marks, next.marks, next.id).map((e) => `${at}.context: ${e}`));
  }
  return errors;
}

/**
 * The journeys a journey's states call: each must be among those given, take the context it is
 * given and have the context taken from it, and end only in outcomes the call has a target for.
 */
export function callErrors(journey: Journey, journeys: Map<string, Journey>): string[] {
  const errors: string[] = [];
  for (const { name, call } of Object.values(journey.states)) {
    if (!call) continue;
    const at = `machine.states.${name}.call`;
    const called = journeys.get(call.journey);
    if (!called) {
      errors.push(`${at}.journey: "${call.journey}" is not a journey`);
      continue;
    }
    const declared = (path: string) => called.contextKeys.includes(path.split('.')[0]!);
    for (const to of Object.keys(call.context)) if (!declared(to)) errors.push(`${at}.context: "${to}" is not in ${called.id}'s context`);
    for (const [outcome, t] of Object.entries(call.on)) {
      for (const from of Object.values(t.context)) if (!declared(from)) errors.push(`${at}.on.${outcome}.context: "${from}" is not in ${called.id}'s context`);
      errors.push(...lostMarks(t.context, called.marks, journey.marks, journey.id).map((e) => `${at}.on.${outcome}.context: ${e}`));
    }
    errors.push(...lostMarks(call.context, journey.marks, called.marks, called.id).map((e) => `${at}.context: ${e}`));
    const missing = new Set<string>();
    for (const s of Object.values(called.states)) {
      if (!s.final) continue;
      if (s.outcome === null) errors.push(`${at}.journey: ${called.id}'s final state "${s.name}" has no outcome`);
      else if (!Object.hasOwn(call.on, s.outcome)) missing.add(s.outcome);
    }
    for (const outcome of missing) errors.push(`${at}.on: ${called.id} can end in "${outcome}", which has no target`);
  }
  return errors;
}
