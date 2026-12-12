import type { Input, Json, ViewNode } from './types.ts';
import { isPlainObject } from './util.ts';

export interface PropSpec {
  type?: string;
  component?: string;
  required?: boolean;
  enum?: string[];
  items?: string;
}

/**
 * How a major version's props become the version before: renamed, dropped, or an enum value
 * mapped to one the older version has. `none` says it cannot be done, and why.
 */
export type Downgrade =
  | { to: number; rename?: Record<string, string>; drop?: string[]; values?: Record<string, Record<string, string>> }
  | { none: string };

export interface ComponentSchema {
  component: string;
  version: string;
  major: number;
  downgrade?: Downgrade;
  input?: { type: string };
  props?: Record<string, PropSpec>;
  children?: { allowed?: string[]; min?: number; max?: number };
}

/** What validation collects from a view besides errors. */
export interface Found {
  copyKeys: { key: string; at: string }[];
  actions: { action: string; at: string }[];
  inputs: Input[];
}

/** The components an app can draw, from its `Journey-Components` header: each name's majors. */
export type AppComponents = Map<string, Set<number>>;

/** Reads `Journey-Components`, such as "Button@1, Form@3". Entries without a major are left out; no header is null. */
export function parseAppComponents(header: string | string[] | undefined): AppComponents | null {
  const value = Array.isArray(header) ? header.join(',') : header;
  if (!value?.trim()) return null;
  const app: AppComponents = new Map();
  for (const entry of value.split(',')) {
    const { name, major } = parseComponentRef(entry.trim());
    if (name && major !== null && Number.isInteger(major)) app.set(name, (app.get(name) ?? new Set()).add(major));
  }
  return app;
}

export function parseComponentRef(ref: string): { name: string; major: number | null } {
  const [name = '', major] = ref.split('@');
  return { name, major: major === undefined ? null : Number(major) };
}

export class Schemas {
  /** Every kept major version of each component, by name and then major. */
  readonly byName = new Map<string, Map<number, ComponentSchema>>();
  /** Component schemas that could not be used, such as one without a name or version. */
  readonly errors: string[] = [];

  /** `schemas` are component schemas as their JSON files hold them, from the host's design system. */
  constructor(schemas: Iterable<Json>) {
    let i = 0;
    for (const raw of schemas) {
      const at = `component schema ${isPlainObject(raw) && typeof raw.component === 'string' ? `"${raw.component}"` : `#${i}`}`;
      i++;
      if (!isPlainObject(raw) || typeof raw.component !== 'string' || raw.component === '') {
        this.errors.push(`${at}: needs a "component" name`);
        continue;
      }
      const major = typeof raw.version === 'string' ? Number(raw.version.split('.')[0]) : NaN;
      if (!Number.isInteger(major)) {
        this.errors.push(`${at}: "version" must be a semantic version, such as "1.2.0"`);
        continue;
      }
      const majors = this.byName.get(raw.component) ?? new Map<number, ComponentSchema>();
      if (majors.has(major)) {
        this.errors.push(`${at}: version ${major} is defined twice`);
        continue;
      }
      const schema = { ...(structuredClone(raw) as unknown as ComponentSchema), major };
      const problems = downgradeProblems(schema);
      if (problems.length > 0) {
        this.errors.push(...problems.map((p) => `${at}: ${p}`));
        continue;
      }
      majors.set(major, schema);
      this.byName.set(raw.component, majors);
    }
  }

  /**
   * The components of a view, as `Name@major`, that the app does not have: after fitting, a step
   * with any of them cannot be drawn there, and is sent as a fallback.
   */
  missing(node: ViewNode, app: AppComponents): string[] {
    const out = new Set<string>();
    const walk = (n: ViewNode) => {
      const schema = this.get(n.component);
      if (!schema) return;
      const { name } = parseComponentRef(n.component);
      if (!app.get(name)?.has(schema.major)) out.add(`${name}@${schema.major}`);
      for (const [prop, value] of Object.entries(n.props ?? {})) {
        if (schema.props?.[prop]?.component && isPlainObject(value) && typeof value.component === 'string') walk(value as unknown as ViewNode);
      }
      for (const child of n.children ?? []) walk(child);
    };
    walk(node);
    return [...out].sort();
  }

  /**
   * The view as an app with only `app`'s versions can draw it. Nested components and children come
   * first; then each node at a major the app lacks steps down one major at a time with its schema's
   * downgrade, until it reaches one the app has, and the result is checked against that version's
   * schema. A node that cannot get there, or a component the app does not have at all, stays as it
   * is. Copy is resolved afterwards, by the version each node ends up in.
   */
  fit(node: ViewNode, app: AppComponents): ViewNode {
    const schema = this.get(node.component);
    if (!schema) return node;
    const out: ViewNode = { component: node.component };
    if (node.props) {
      const props: { [name: string]: Json } = {};
      for (const [name, value] of Object.entries(node.props)) {
        const nested = schema.props?.[name]?.component && isPlainObject(value) && typeof value.component === 'string';
        props[name] = nested ? (this.fit(value as unknown as ViewNode, app) as unknown as Json) : value;
      }
      out.props = props;
    }
    if (node.children) out.children = node.children.map((c) => this.fit(c, app));
    const { name } = parseComponentRef(node.component);
    const has = app.get(name);
    if (!has || has.has(schema.major)) return out;
    let current = out;
    let version = schema;
    while (!has.has(version.major)) {
      const step = version.downgrade;
      const older = step && 'to' in step ? this.byName.get(name)?.get(step.to) : undefined;
      if (!step || !('to' in step) || !older) return out;
      current = applyDowngrade(current, step, `${name}@${step.to}`);
      version = older;
    }
    const errors: string[] = [];
    this.validate(current as unknown as Json, 'view', errors, { copyKeys: [], actions: [], inputs: [] });
    return errors.length === 0 ? current : out;
  }

  // Looks up by reference: "Form@3" is that major version, and "Button" the latest one kept.
  get(ref: string): ComponentSchema | undefined {
    const { name, major } = parseComponentRef(ref);
    const majors = this.byName.get(name);
    if (!majors) return undefined;
    return majors.get(major ?? Math.max(...majors.keys()));
  }

  // Validates a view tree. Collects copy keys, button actions and input fields into `found`.
  validate(node: Json | undefined, path: string, errors: string[], found: Found): void {
    if (!isPlainObject(node) || typeof node.component !== 'string') {
      errors.push(`${path}: must be a component with a "component" name`);
      return;
    }
    for (const key of Object.keys(node)) {
      if (!['component', 'props', 'children'].includes(key)) errors.push(`${path}: unknown key "${key}"`);
    }
    const { name, major } = parseComponentRef(node.component);
    const majors = this.byName.get(name);
    if (!majors) {
      errors.push(`${path}: unknown component "${name}"`);
      return;
    }
    const schema = this.get(node.component);
    if (!schema) {
      const kept = [...majors.values()].sort((a, b) => b.major - a.major).map((s) => s.version).join(', ');
      errors.push(`${path}: ${name}@${major} is not available; the versions kept are ${kept}`);
      return;
    }
    const props = node.props ?? {};
    if (!isPlainObject(props)) {
      errors.push(`${path}.props: must be an object`);
      return;
    }
    for (const [prop, spec] of Object.entries(schema.props ?? {})) {
      if (spec.required && props[prop] === undefined) errors.push(`${path}.props.${prop}: required by ${name}`);
    }
    for (const [prop, value] of Object.entries(props)) {
      const spec = schema.props?.[prop];
      const at = `${path}.props.${prop}`;
      if (!spec) errors.push(`${at}: ${name} has no prop "${prop}"`);
      else this.validateProp(value, spec, at, errors, found);
    }
    if (schema.input && typeof props.bind === 'string') {
      found.inputs.push({ bind: props.bind, type: schema.input.type, required: props.required === true });
    }
    const children = node.children ?? [];
    if (!Array.isArray(children)) {
      errors.push(`${path}.children: must be an array`);
      return;
    }
    if (!schema.children) {
      if (children.length > 0) errors.push(`${path}.children: ${name} takes no children`);
      return;
    }
    const { allowed = [], min = 0, max = Infinity } = schema.children;
    if (children.length < min) errors.push(`${path}.children: ${name} needs at least ${min}`);
    if (children.length > max) errors.push(`${path}.children: ${name} takes at most ${max}`);
    children.forEach((child, i) => {
      const at = `${path}.children[${i}]`;
      if (isPlainObject(child) && typeof child.component === 'string') {
        const childName = parseComponentRef(child.component).name;
        if (!allowed.includes(childName)) errors.push(`${at}: ${name} does not allow ${childName}`);
      }
      this.validate(child, at, errors, found);
    });
  }

  private validateProp(value: Json, spec: PropSpec, at: string, errors: string[], found: Found): void {
    if (spec.component) {
      if (isPlainObject(value) && typeof value.component === 'string' && parseComponentRef(value.component).name !== spec.component) {
        errors.push(`${at}: must be a ${spec.component}`);
        return;
      }
      this.validate(value, at, errors, found);
      return;
    }
    switch (spec.type) {
      case 'text':
        if (!isPlainObject(value) || typeof value.key !== 'string') errors.push(`${at}: must be a copy key, such as { "key": "..." }`);
        else if (value.args !== undefined && (!isPlainObject(value.args) || Object.values(value.args).some((v) => typeof v !== 'string'))) {
          errors.push(`${at}.args: must map argument names to context paths`);
        } else found.copyKeys.push({ key: value.key, at });
        break;
      case 'action':
        if (typeof value !== 'string') errors.push(`${at}: must be an action name`);
        else found.actions.push({ action: value, at });
        break;
      case 'string':
        if (typeof value !== 'string') errors.push(`${at}: must be a string`);
        else if (spec.enum && !spec.enum.includes(value)) errors.push(`${at}: must be one of ${spec.enum.join(', ')}`);
        break;
      case 'boolean':
        if (typeof value !== 'boolean') errors.push(`${at}: must be a boolean`);
        break;
      case 'number':
        if (typeof value !== 'number') errors.push(`${at}: must be a number`);
        break;
      case 'array':
        if (!Array.isArray(value)) errors.push(`${at}: must be an array`);
        else if (spec.items === 'string' && value.some((v) => typeof v !== 'string')) errors.push(`${at}: must be an array of strings`);
        break;
      default:
        errors.push(`${at}: schema uses unknown type "${spec.type}"`);
    }
  }
}

function applyDowngrade(node: ViewNode, step: Extract<Downgrade, { to: number }>, component: string): ViewNode {
  const out: ViewNode = { component };
  if (node.props) {
    const props: { [name: string]: Json } = {};
    for (const [name, value] of Object.entries(node.props)) {
      if (step.drop?.includes(name)) continue;
      const mapped = typeof value === 'string' ? step.values?.[name]?.[value] : undefined;
      props[step.rename?.[name] ?? name] = mapped ?? value;
    }
    out.props = props;
  }
  if (node.children) out.children = node.children;
  return out;
}

/** What is wrong with a schema's downgrade, checked when the schemas load. */
function downgradeProblems(schema: ComponentSchema): string[] {
  const step = schema.downgrade;
  if (step === undefined) return [];
  if (!isPlainObject(step as unknown as Json)) return ['"downgrade" must be an object'];
  if ('none' in step) return typeof step.none === 'string' && step.none !== '' ? [] : ['"downgrade.none" must say why'];
  const out: string[] = [];
  if (step.to !== schema.major - 1) out.push(`"downgrade.to" must be ${schema.major - 1}, the major version before`);
  const props = schema.props ?? {};
  for (const [from, to] of Object.entries(step.rename ?? {})) {
    if (!props[from]) out.push(`"downgrade.rename" names "${from}", which is not a prop`);
    if (typeof to !== 'string' || to === '') out.push(`"downgrade.rename.${from}" must be a prop name`);
  }
  for (const name of step.drop ?? []) {
    const spec = props[name];
    if (!spec) out.push(`"downgrade.drop" names "${name}", which is not a prop`);
    else if (spec.type === 'action' || name === 'bind' || (spec.type === 'text' && spec.required)) {
      out.push(`"downgrade.drop" cannot drop "${name}": an action, a bind or required text changes what the person sees or does`);
    }
  }
  for (const [name, map] of Object.entries(step.values ?? {})) {
    const values = props[name]?.enum;
    if (!values) out.push(`"downgrade.values" names "${name}", which is not an enum prop`);
    else for (const value of Object.keys(map)) if (!values.includes(value)) out.push(`"downgrade.values.${name}" maps "${value}", which ${name} does not take`);
  }
  return out;
}
