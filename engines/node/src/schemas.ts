import type { Input, Json } from './types.ts';
import { isPlainObject } from './util.ts';

export interface PropSpec {
  type?: string;
  component?: string;
  required?: boolean;
  enum?: string[];
  items?: string;
}

export interface ComponentSchema {
  component: string;
  version: string;
  major: number;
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

export function parseComponentRef(ref: string): { name: string; major: number | null } {
  const [name = '', major] = ref.split('@');
  return { name, major: major === undefined ? null : Number(major) };
}

export class Schemas {
  readonly byName = new Map<string, ComponentSchema>();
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
      if (this.byName.has(raw.component)) {
        this.errors.push(`${at}: defined twice`);
        continue;
      }
      this.byName.set(raw.component, { ...(structuredClone(raw) as unknown as ComponentSchema), major });
    }
  }

  // Looks up by reference, such as "Form@3" or "Button".
  get(ref: string): ComponentSchema | undefined {
    return this.byName.get(parseComponentRef(ref).name);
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
    const schema = this.byName.get(name);
    if (!schema) {
      errors.push(`${path}: unknown component "${name}"`);
      return;
    }
    if (major !== null && major !== schema.major) {
      errors.push(`${path}: ${name}@${major} is not available; the schema is version ${schema.version}`);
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
