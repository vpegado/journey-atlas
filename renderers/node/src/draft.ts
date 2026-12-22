// The journey editor's draft and the operations on it. A draft is a journey file parsed into JSON,
// plus copy entries it adds or changes. Each operation is a plain function from a journey to a new
// journey that keeps it consistent, such as renaming a state everywhere it is named. Nothing here
// reads or writes a file: see "The draft" in docs/design/Journey editor.md.
import { formatJson } from './json-layout.ts';

export type Json = null | boolean | number | string | Json[] | JsonObject;
export interface JsonObject {
  [key: string]: Json;
}

/** Copy entries a draft adds or changes, by key, each with the copy file it goes into. */
export interface DraftCopy {
  [key: string]: { file: string; entry: JsonObject };
}

export interface Draft {
  /** The journey's id when the draft was started. */
  id: string;
  /** The path of the journey's file, from the engine's base folder, such as `journeys/J-014.json`. */
  path: string;
  /** A hash of the source text the draft started from, to notice when the file changed since. */
  base: string;
  journey: JsonObject;
  copy: DraftCopy;
}

/** An operation the editor sends: its name and its fields, as the form posted them. */
export interface Operation {
  op: string;
  [field: string]: string | undefined;
}

/** An operation that cannot be applied, with why, in words for the person editing. */
export class OperationRefused extends Error {}

const isObject = (v: Json | undefined): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const clone = <T extends Json>(v: T): T => structuredClone(v);
const NAME = /^[A-Za-z][A-Za-z0-9_-]*$/;

/** A short hash of a text, to tell whether the source changed: FNV-1a, as hex. */
export function hashText(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function startDraft(path: string, text: string): Draft {
  const journey = JSON.parse(text) as JsonObject;
  return { id: String(journey.id), path, base: hashText(text), journey, copy: {} };
}

/** The draft's journey file as it would be downloaded, in the canonical layout. */
export const journeyText = (draft: Draft): string => formatJson(draft.journey);

function machine(j: JsonObject): JsonObject {
  if (!isObject(j.machine)) j.machine = { initial: '', states: {} };
  const m = j.machine as JsonObject;
  if (!isObject(m.states)) m.states = {};
  return m;
}
const statesOf = (j: JsonObject) => machine(j).states as { [name: string]: JsonObject };
const stagesOf = (j: JsonObject) => (Array.isArray(j.stages) ? (j.stages as JsonObject[]) : []);

function need(value: string | undefined, what: string): string {
  const v = value?.trim() ?? '';
  if (!v) throw new OperationRefused(`${what} is required`);
  return v;
}

function needName(value: string | undefined, what: string): string {
  const v = need(value, what);
  if (!NAME.test(v)) throw new OperationRefused(`${what} "${v}" must start with a letter and use only letters, digits, - and _`);
  return v;
}

function needState(j: JsonObject, name: string | undefined): JsonObject {
  const s = statesOf(j)[need(name, 'A state')];
  if (!s) throw new OperationRefused(`There is no state "${name}"`);
  return s;
}

/** A transition in object form, whichever form it is written in. */
const asObject = (t: Json): JsonObject => (typeof t === 'string' ? { target: t } : isObject(t) ? t : { target: '' });
/** A transition as written back: a bare state name when it has nothing but a target. */
const asWritten = (t: JsonObject): Json => (Object.keys(t).length === 1 && typeof t.target === 'string' ? t.target : t);

/** Every place that names a state, as [where, the state it names]: for refusing a delete. */
export function referencesTo(j: JsonObject, name: string): string[] {
  const out: string[] = [];
  const m = machine(j);
  if (m.initial === name) out.push('machine.initial');
  for (const [from, s] of Object.entries(statesOf(j))) {
    for (const [event, t] of Object.entries(isObject(s.on) ? s.on : {})) {
      const tr = asObject(t);
      if (tr.target === name) out.push(`${from}: ${event}`);
      if (tr.onError === name) out.push(`${from}: ${event}, on error`);
    }
    (Array.isArray(s.always) ? s.always : []).forEach((t, i) => {
      if (asObject(t).target === name) out.push(`${from}: branch ${i + 1}`);
    });
    if (s.onLoadError === name) out.push(`${from}: on load error`);
    if (isObject(s.call)) {
      for (const [outcome, t] of Object.entries(isObject(s.call.on) ? s.call.on : {})) if (asObject(t).target === name) out.push(`${from}: call, ${outcome}`);
      if (s.call.onError === name) out.push(`${from}: call, on error`);
    }
  }
  for (const [event, t] of Object.entries(isObject(m.anyState) ? m.anyState : {})) {
    if (asObject(t).target === name) out.push(`any step: ${event}`);
  }
  return out.filter((where) => !where.startsWith(`${name}:`));
}

/** Renames a state in every place that names it, keeping each transition in the form it is written in. */
function renameState(j: JsonObject, from: string, to: string): void {
  const m = machine(j);
  const states = statesOf(j);
  // Keep the states' order: rebuild the object with the new name in the old one's place.
  m.states = Object.fromEntries(Object.entries(states).map(([k, v]) => [k === from ? to : k, v]));
  if (m.initial === from) m.initial = to;
  const retarget = (t: Json): Json => {
    if (t === from) return to;
    if (!isObject(t)) return t;
    const tr = { ...t };
    if (tr.target === from) tr.target = to;
    if (tr.onError === from) tr.onError = to;
    return tr;
  };
  for (const s of Object.values(m.states as { [k: string]: JsonObject })) {
    if (isObject(s.on)) s.on = Object.fromEntries(Object.entries(s.on).map(([e, t]) => [e, retarget(t)]));
    if (Array.isArray(s.always)) s.always = s.always.map(retarget);
    if (s.onLoadError === from) s.onLoadError = to;
    if (isObject(s.call)) {
      const call: JsonObject = { ...s.call };
      if (isObject(call.on)) call.on = Object.fromEntries(Object.entries(call.on).map(([o, t]) => [o, retarget(t)]));
      if (call.onError === from) call.onError = to;
      s.call = call;
    }
  }
  if (isObject(m.anyState)) m.anyState = Object.fromEntries(Object.entries(m.anyState).map(([e, t]) => [e, retarget(t)]));
  for (const stage of stagesOf(j)) {
    if (Array.isArray(stage.states)) stage.states = stage.states.map((s) => (s === from ? to : s));
  }
}

/** The props of a component that name an action, from the component schemas: for renaming an event. */
export type ActionProps = (component: string) => string[];

/** What a component's schema allows, for keeping a view in step when its component changes. */
export interface ComponentShape {
  props: string[];
  /** Whether it may have children. */
  children: boolean;
}
export type ShapeOf = (component: string) => ComponentShape | null;

/**
 * A node of a state's view, by path from the view: `` for the view itself, then `props/<prop>` for a
 * nested component and `children/<index>` for a child, joined by `/`, such as `props/submit` or
 * `children/0/props/action`.
 */
function nodeAt(state: JsonObject, path: string, what = 'That part of the view'): JsonObject {
  let node: Json | undefined = state.view;
  const parts = path ? path.split('/') : [];
  for (let i = 0; i < parts.length; i += 2) {
    if (!isObject(node)) break;
    const [kind, key] = [parts[i], parts[i + 1]!];
    node = kind === 'props' && isObject(node.props) ? node.props[key] : kind === 'children' && Array.isArray(node.children) ? node.children[Number(key)] : undefined;
  }
  if (!isObject(node) || typeof node.component !== 'string') throw new OperationRefused(`${what} is not there any more`);
  return node;
}

/** A child's parent and its index, from the child's path, which ends in `children/<index>`. */
function childAt(state: JsonObject, path: string): { parent: JsonObject; children: Json[]; index: number } {
  const m = /^(?:(.*)\/)?children\/(\d+)$/.exec(path);
  if (!m) throw new OperationRefused('That is not a child');
  const parent = nodeAt(state, m[1] ?? '');
  const children = Array.isArray(parent.children) ? parent.children : [];
  const index = Number(m[2]);
  if (index >= children.length) throw new OperationRefused('That child is not there any more');
  return { parent, children, index };
}

/** A node's props, made when it has none, after its component and before its children as the files write them. */
function propsOf(node: JsonObject): JsonObject {
  if (!isObject(node.props)) {
    const children = node.children;
    delete node.children;
    node.props = {};
    if (children !== undefined) node.children = children;
  }
  return node.props as JsonObject;
}

/** A component's name without its major version: `Form@3` is `Form`. */
export const baseName = (component: string) => component.split('@')[0]!;

/** Renames an event in a view: every prop that names an action and names this one, nested components included. */
function renameAction(view: Json | undefined, from: string, to: string, actionProps: ActionProps): void {
  if (!isObject(view) || typeof view.component !== 'string') return;
  const props = isObject(view.props) ? view.props : {};
  for (const prop of actionProps(view.component)) if (props[prop] === from) props[prop] = to;
  for (const value of Object.values(props)) renameAction(value, from, to, actionProps);
  for (const child of Array.isArray(view.children) ? view.children : []) renameAction(child, from, to, actionProps);
}

function removeFromStages(j: JsonObject, name: string): void {
  for (const stage of stagesOf(j)) {
    if (Array.isArray(stage.states)) stage.states = stage.states.filter((s) => s !== name);
  }
}

function setOrDelete(o: JsonObject, key: string, value: string | undefined): void {
  const v = value?.trim();
  if (v) o[key] = v;
  else delete o[key];
}

const list = (value: string | undefined) => (value ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/**
 * Applies an operation to a copy of the journey, and returns it with any notes for the person, such
 * as the props a changed component dropped. Throws OperationRefused when it cannot be applied.
 */
export function apply(journey: JsonObject, o: Operation, actionProps: ActionProps = () => ['action'], shapeOf: ShapeOf = () => null): { journey: JsonObject; notes: string[] } {
  const j = clone(journey);
  const notes: string[] = [];
  const m = machine(j);
  const states = statesOf(j);
  switch (o.op) {
    case 'record.set': {
      const field = need(o.field, 'A field');
      if (['name', 'goal', 'persona', 'tier', 'lifecycle'].includes(field)) setOrDelete(j, field, o.value);
      else if (field === 'channels' || field === 'locales') j[field] = list(o.value);
      else if (field.startsWith('trio.')) {
        if (!isObject(j.trio)) j.trio = {};
        setOrDelete(j.trio as JsonObject, field.slice(5), o.value);
      } else throw new OperationRefused(`"${field}" is not a field the editor sets`);
      break;
    }
    case 'stage.add': {
      const id = needName(o.stage, 'A stage');
      if (stagesOf(j).some((s) => s.id === id)) throw new OperationRefused(`There is already a stage "${id}"`);
      j.stages = [...stagesOf(j), { id, states: [] }];
      break;
    }
    case 'stage.rename': {
      const from = need(o.stage, 'A stage');
      const to = needName(o.to, 'The new name');
      const stage = stagesOf(j).find((s) => s.id === from);
      if (!stage) throw new OperationRefused(`There is no stage "${from}"`);
      if (from !== to && stagesOf(j).some((s) => s.id === to)) throw new OperationRefused(`There is already a stage "${to}"`);
      stage.id = to;
      break;
    }
    case 'stage.delete': {
      const id = need(o.stage, 'A stage');
      const stage = stagesOf(j).find((s) => s.id === id);
      if (!stage) throw new OperationRefused(`There is no stage "${id}"`);
      if (Array.isArray(stage.states) && stage.states.length) throw new OperationRefused(`Stage "${id}" still has states: move them first`);
      j.stages = stagesOf(j).filter((s) => s !== stage);
      break;
    }
    case 'state.add': {
      const name = needName(o.name, 'A state name');
      if (states[name]) throw new OperationRefused(`There is already a state "${name}"`);
      const kind = o.kind ?? 'step';
      states[name] = kind === 'final' ? { type: 'final', outcome: o.outcome?.trim() || 'success' } : kind === 'decision' ? { always: [] } : { on: {} };
      if (!m.initial) m.initial = name;
      if (o.stage) {
        const stage = stagesOf(j).find((s) => s.id === o.stage);
        if (!stage) throw new OperationRefused(`There is no stage "${o.stage}"`);
        stage.states = [...(Array.isArray(stage.states) ? stage.states : []), name];
      }
      break;
    }
    case 'state.rename': {
      const from = need(o.state, 'A state');
      needState(j, from);
      const to = needName(o.to, 'The new name');
      if (from === to) break;
      if (states[to]) throw new OperationRefused(`There is already a state "${to}"`);
      renameState(j, from, to);
      break;
    }
    case 'state.delete': {
      const name = need(o.state, 'A state');
      needState(j, name);
      const refs = referencesTo(j, name);
      if (refs.length) throw new OperationRefused(`"${name}" is still led to from ${refs.join('; ')}`);
      delete states[name];
      removeFromStages(j, name);
      break;
    }
    case 'state.stage': {
      const name = need(o.state, 'A state');
      needState(j, name);
      removeFromStages(j, name);
      if (o.stage) {
        const stage = stagesOf(j).find((s) => s.id === o.stage);
        if (!stage) throw new OperationRefused(`There is no stage "${o.stage}"`);
        stage.states = [...(Array.isArray(stage.states) ? stage.states : []), name];
      }
      break;
    }
    case 'state.move': {
      // Up or down within its stage, or in the machine's order when it has none.
      const name = need(o.state, 'A state');
      needState(j, name);
      const step = o.direction === 'up' ? -1 : 1;
      const stage = stagesOf(j).find((s) => Array.isArray(s.states) && s.states.includes(name));
      const order = stage ? (stage.states as string[]) : Object.keys(states);
      const i = order.indexOf(name);
      const k = i + step;
      if (k < 0 || k >= order.length) break;
      [order[i], order[k]] = [order[k]!, order[i]!];
      if (!stage) m.states = Object.fromEntries(order.map((n) => [n, states[n]!]));
      break;
    }
    case 'state.initial': {
      const name = need(o.state, 'A state');
      needState(j, name);
      m.initial = name;
      break;
    }
    case 'state.outcome': {
      const s = needState(j, o.state);
      if (s.type !== 'final') throw new OperationRefused(`"${o.state}" is not a final state`);
      s.outcome = need(o.outcome, 'An outcome');
      break;
    }
    case 'transition.set': {
      // Adds an event, or changes one; renaming it renames the view's actions that fire it too.
      const s = needState(j, o.state);
      const event = needName(o.event, 'An event');
      const from = o.from?.trim() || event;
      const on = isObject(s.on) ? s.on : {};
      if (from !== event && on[event] !== undefined) throw new OperationRefused(`"${o.state}" already has an event "${event}"`);
      const tr: JsonObject = from in on ? asObject(clone(on[from]!)) : {};
      tr.target = need(o.target, 'A target');
      setOrDelete(tr, 'guard', o.guard);
      setOrDelete(tr, 'invoke', o.invoke);
      setOrDelete(tr, 'onError', o.onError);
      if (o.checkRequired === 'false') tr.checkRequired = false;
      else delete tr.checkRequired;
      // Keep the event's place; a renamed one stays where it was.
      const entries = Object.entries(on);
      const at = entries.findIndex(([e]) => e === from);
      if (at === -1) entries.push([event, asWritten(tr)]);
      else entries[at] = [event, asWritten(tr)];
      s.on = Object.fromEntries(entries);
      if (from !== event) {
        renameAction(s.view, from, event, actionProps);
        notes.push(`The view's actions that fired "${from}" now fire "${event}"`);
      }
      break;
    }
    case 'transition.delete': {
      const s = needState(j, o.state);
      const event = need(o.event, 'An event');
      if (!isObject(s.on) || !(event in s.on)) throw new OperationRefused(`"${o.state}" has no event "${event}"`);
      delete s.on[event];
      break;
    }
    case 'branch.set': {
      // A decision's branch: index into always, or a new one at the end without one.
      const s = needState(j, o.state);
      const always = Array.isArray(s.always) ? s.always : [];
      const i = o.index === undefined || o.index === '' ? always.length : Number(o.index);
      if (!Number.isInteger(i) || i < 0 || i > always.length) throw new OperationRefused('There is no such branch');
      const tr: JsonObject = i < always.length ? asObject(clone(always[i]!)) : {};
      tr.target = need(o.target, 'A target');
      setOrDelete(tr, 'guard', o.guard);
      always[i] = asWritten(tr);
      s.always = always;
      break;
    }
    case 'branch.delete':
    case 'branch.move': {
      const s = needState(j, o.state);
      const always = Array.isArray(s.always) ? s.always : [];
      const i = Number(o.index);
      if (!Number.isInteger(i) || i < 0 || i >= always.length) throw new OperationRefused('There is no such branch');
      if (o.op === 'branch.delete') always.splice(i, 1);
      else {
        const k = i + (o.direction === 'up' ? -1 : 1);
        if (k >= 0 && k < always.length) [always[i], always[k]] = [always[k]!, always[i]!];
      }
      s.always = always;
      break;
    }
    case 'anyState.set': {
      const event = needName(o.event, 'An event');
      const any = isObject(m.anyState) ? m.anyState : {};
      const tr: JsonObject = event in any ? asObject(clone(any[event]!)) : {};
      tr.target = need(o.target, 'A target');
      setOrDelete(tr, 'after', o.after);
      any[event] = asWritten(tr);
      m.anyState = any;
      break;
    }
    case 'anyState.delete': {
      const event = need(o.event, 'An event');
      if (!isObject(m.anyState) || !(event in m.anyState)) throw new OperationRefused(`There is no event "${event}" from any step`);
      delete m.anyState[event];
      if (!Object.keys(m.anyState).length) delete m.anyState;
      break;
    }
    case 'view.component': {
      // Sets a view's component, or a child's: keeps the props the new one has and drops the rest, with a note.
      const s = needState(j, o.state);
      const path = o.path ?? '';
      const component = o.component?.trim() ?? '';
      if (!path) {
        if (!component) {
          delete s.view;
          break;
        }
        if (!isObject(s.view)) {
          s.view = { component };
          break;
        }
      }
      if (!component) throw new OperationRefused('Choose a component');
      const node = nodeAt(s, path);
      const shape = shapeOf(component);
      if (shape && isObject(node.props)) {
        const dropped = Object.keys(node.props).filter((p) => !shape.props.includes(p));
        for (const p of dropped) delete node.props[p];
        if (!Object.keys(node.props).length) delete node.props;
        if (dropped.length) notes.push(`${component} has no ${dropped.join(', ')}, so ${dropped.length === 1 ? 'it was' : 'they were'} left out`);
      }
      if (shape && !shape.children && Array.isArray(node.children) && node.children.length) {
        notes.push(`${component} has no children, so ${node.children.length} ${node.children.length === 1 ? 'was' : 'were'} left out`);
        delete node.children;
      }
      node.component = component;
      break;
    }
    case 'view.prop': {
      // Sets a prop of a node, as the kind of value its schema says; empty removes it.
      const node = nodeAt(needState(j, o.state), o.path ?? '');
      const prop = need(o.prop, 'A prop');
      const raw = o.value?.trim() ?? '';
      const props = propsOf(node);
      if (!raw) delete props[prop];
      else if (o.kind === 'text') props[prop] = { key: raw };
      else if (o.kind === 'number') {
        const n = Number(raw);
        if (!Number.isFinite(n)) throw new OperationRefused(`${prop} must be a number`);
        props[prop] = n;
      } else if (o.kind === 'boolean') props[prop] = raw === 'true';
      else props[prop] = raw;
      // Key order follows the schema's when it is given, so a prop added later does not land last.
      if (o.order) {
        const order = o.order.split(',');
        const sorted = Object.keys(props).sort((a, b) => (order.indexOf(a) + 1 || 1e9) - (order.indexOf(b) + 1 || 1e9));
        node.props = Object.fromEntries(sorted.map((k) => [k, props[k]!]));
      }
      if (!Object.keys(node.props as JsonObject).length) delete node.props;
      break;
    }
    case 'view.nest': {
      // Puts a component in a prop, such as a form's button, or removes it.
      const node = nodeAt(needState(j, o.state), o.path ?? '');
      const prop = need(o.prop, 'A prop');
      const component = o.component?.trim();
      propsOf(node);
      if (component) (node.props as JsonObject)[prop] = { component };
      else delete (node.props as JsonObject)[prop];
      if (!Object.keys(node.props as JsonObject).length) delete node.props;
      break;
    }
    case 'view.child.add': {
      const node = nodeAt(needState(j, o.state), o.path ?? '');
      const component = need(o.component, 'A component');
      if (!Array.isArray(node.children)) node.children = [];
      (node.children as Json[]).push({ component });
      break;
    }
    case 'view.child.delete': {
      const { parent, children, index } = childAt(needState(j, o.state), o.path ?? '');
      children.splice(index, 1);
      if (!children.length) delete parent.children;
      break;
    }
    case 'view.child.move': {
      const { children, index } = childAt(needState(j, o.state), o.path ?? '');
      const to = o.direction === 'up' ? index - 1 : index + 1;
      if (to < 0 || to >= children.length) break;
      [children[index], children[to]] = [children[to]!, children[index]!];
      break;
    }
    case 'examples.set': {
      // An example context, the journey's or a state's, written as JSON; renamed from `from` when given.
      const owner = o.state ? needState(j, o.state) : j;
      const name = needName(o.name, 'An example');
      let context: Json;
      try {
        context = JSON.parse(o.json?.trim() || '{}') as Json;
      } catch (e) {
        throw new OperationRefused(`The example is not JSON: ${(e as Error).message}`);
      }
      if (!isObject(context)) throw new OperationRefused('An example is a JSON object of context keys');
      const examples = isObject(owner.examples) ? owner.examples : {};
      if (name !== o.from && name in examples) throw new OperationRefused(`There is already an example "${name}"`);
      // Keep its place when it is renamed or changed; a new one goes last.
      const entries = Object.entries(examples);
      const at = o.from ? entries.findIndex(([k]) => k === o.from) : -1;
      if (at >= 0) entries[at] = [name, context];
      else entries.push([name, context]);
      const fresh = !isObject(owner.examples);
      owner.examples = Object.fromEntries(entries);
      // A journey's first examples go after its context, where the journey files have them.
      if (fresh && !o.state && 'context' in owner) {
        const keys = Object.keys(owner).filter((k) => k !== 'examples');
        keys.splice(keys.indexOf('context') + 1, 0, 'examples');
        const ordered = Object.fromEntries(keys.map((k) => [k, owner[k]!]));
        for (const k of Object.keys(owner)) delete owner[k];
        Object.assign(owner, ordered);
      }
      break;
    }
    case 'examples.delete': {
      const owner = o.state ? needState(j, o.state) : j;
      if (isObject(owner.examples)) {
        delete owner.examples[need(o.name, 'An example')];
        if (!Object.keys(owner.examples).length) delete owner.examples;
      }
      break;
    }
    case 'guard.declare': {
      const name = needName(o.guard, 'A guard');
      if (!isObject(m.guards)) m.guards = {};
      (m.guards as JsonObject)[name] = need(o.description, 'A description');
      break;
    }
    default:
      throw new OperationRefused(`Unknown operation "${o.op}"`);
  }
  return { journey: j, notes };
}

/**
 * A new journey: one step and one final state, the least that validates once its copy has text. Its
 * version is 0, so its first download is version 1 with its first history entry.
 */
export function newJourney({ id, name, schema }: { id: string; name: string; schema: string | null }): JsonObject {
  const prefix = id.toLowerCase().replace(/-/g, '');
  return {
    ...(schema ? { $schema: schema } : {}),
    id,
    name,
    version: 0,
    tier: 'supporting',
    lifecycle: 'define',
    persona: '',
    goal: '',
    trio: { owner: '', ux: '', engineering: '' },
    channels: ['web'],
    locales: ['en'],
    context: {},
    stages: [
      { id: 'start', states: ['start'] },
      { id: 'done', states: ['done'] },
    ],
    machine: {
      initial: 'start',
      states: {
        start: {
          view: { component: 'Notice@1', props: { tone: 'info', message: { key: `${prefix}.start.message` }, action: { component: 'Button', props: { label: { key: `${prefix}.start.next` }, action: 'next' } } } },
          on: { next: 'done' },
        },
        done: { type: 'final', outcome: 'success' },
      },
    },
    history: [],
  };
}

/** The draft as it is downloaded: a new history entry at the top, and the version one up. */
export function forDownload(journey: JsonObject, { author, reason, date }: { author: string; reason: string; date: string }): JsonObject {
  const j = clone(journey);
  const version = (typeof j.version === 'number' ? j.version : 0) + 1;
  // Keep the keys' order: set version in place, history where it was or at the end.
  j.version = version;
  j.history = [{ version, date, author, reason }, ...(Array.isArray(j.history) ? j.history : [])];
  return j;
}

/** One line of a diff: kept, removed from the source, or added in the draft. */
export interface DiffLine {
  kind: ' ' | '-' | '+';
  text: string;
}

/**
 * A line diff of two texts, by longest common subsequence, with only the changed lines and `context`
 * lines around them; null between hunks marks lines left out.
 */
export function lineDiff(before: string, after: string, context = 3): (DiffLine | null)[] {
  const a = before.split('\n');
  const b = after.split('\n');
  // Trim the common start and end, which is most of a file, before the quadratic part.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const x = a.slice(start, endA);
  const y = b.slice(start, endB);
  const lcs: number[][] = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i--) {
    for (let k = y.length - 1; k >= 0; k--) lcs[i]![k] = x[i] === y[k] ? lcs[i + 1]![k + 1]! + 1 : Math.max(lcs[i + 1]![k]!, lcs[i]![k + 1]!);
  }
  const all: DiffLine[] = a.slice(0, start).map((text) => ({ kind: ' ', text }));
  let i = 0;
  let k = 0;
  while (i < x.length || k < y.length) {
    if (i < x.length && k < y.length && x[i] === y[k]) {
      all.push({ kind: ' ', text: x[i]! });
      i++;
      k++;
    } else if (k < y.length && (i === x.length || lcs[i]![k + 1]! > lcs[i + 1]![k]!)) all.push({ kind: '+', text: y[k++]! });
    else all.push({ kind: '-', text: x[i++]! });
  }
  all.push(...a.slice(endA).map((text) => ({ kind: ' ' as const, text })));
  const keep = all.map((l, n) => l.kind !== ' ' || all.slice(Math.max(0, n - context), n + context + 1).some((m) => m.kind !== ' '));
  const out: (DiffLine | null)[] = [];
  all.forEach((l, n) => {
    if (keep[n]) out.push(l);
    else if (out.length && out.at(-1) !== null) out.push(null);
  });
  if (out.at(-1) === null) out.pop();
  return out;
}

/** A copy file with the draft's entries for it: added keys at the end, changed ones in place. */
export function copyFileText(text: string, file: string, copy: DraftCopy): string | null {
  const entries = Object.entries(copy).filter(([, c]) => c.file === file);
  if (!entries.length) return null;
  const catalog = JSON.parse(text) as JsonObject;
  for (const [key, c] of entries) catalog[key] = c.entry;
  return formatJson(catalog);
}
