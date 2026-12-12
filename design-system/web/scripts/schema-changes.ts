// Compares the component schemas with those of another commit, by default `origin/main`, and
// refuses a change that apps already installed, or journeys already written, cannot follow unless
// it comes with a new major version. A new optional prop, a new enum value where the enum has a
// fallback, or a new allowed child is a minor change; see the design system's README. A previous
// major version kept beside the current one, such as `Form@3.json`, is compared with itself, and
// may be removed: retiring it is a decision people make.
//
//   node scripts/schema-changes.ts [<commit>]

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Prop } from './docs.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const DIR = 'schemas/components/';

/** A component schema, as far as compatibility goes. */
export interface ComponentSchema {
  component: string;
  version: string;
  props: Record<string, Prop>;
  input?: { type: string };
  children?: { allowed: string[]; min?: number; max?: number };
  downgrade?: unknown;
}

const parts = (version: string) => version.split('.').map(Number) as [number, number, number];

/** What in `after` an app built with `before`, or a view written for it, cannot follow. */
export function breakingChanges(before: ComponentSchema, after: ComponentSchema): string[] {
  const out: string[] = [];
  for (const [name, old] of Object.entries(before.props)) {
    const now = after.props[name];
    if (!now) {
      out.push(`prop "${name}" was removed`);
      continue;
    }
    if (now.required && !old.required) out.push(`prop "${name}" became required`);
    if (now.type !== old.type || now.component !== old.component || now.items !== old.items) {
      out.push(`prop "${name}" changed type, from ${old.component ?? old.type} to ${now.component ?? now.type}`);
    }
    if (now.enum && !old.enum) out.push(`prop "${name}" now only takes ${now.enum.join(', ')}`);
    if (old.enum) {
      const added = (now.enum ?? ['any value']).filter((v) => !old.enum!.includes(v));
      const removed = now.enum ? old.enum.filter((v) => !now.enum!.includes(v)) : [];
      if (removed.length > 0) out.push(`prop "${name}" no longer takes ${removed.join(', ')}`);
      if (added.length > 0 && !old.fallback) {
        out.push(`prop "${name}" takes ${added.join(', ')}, which apps without a fallback for it cannot read`);
      }
    }
  }
  for (const [name, now] of Object.entries(after.props)) {
    if (!before.props[name] && now.required) out.push(`new prop "${name}" is required`);
  }
  if (before.input?.type !== after.input?.type) {
    out.push(`input changed from ${before.input?.type ?? 'none'} to ${after.input?.type ?? 'none'}`);
  }
  const [was, is] = [before.children, after.children];
  if (was && !is) out.push('children are no longer allowed');
  if (!was && is) out.push('children are now drawn, which apps that do not draw them would leave out');
  if (was && is) {
    const dropped = was.allowed.filter((c) => !is.allowed.includes(c));
    if (dropped.length > 0) out.push(`children no longer allow ${dropped.join(', ')}`);
    if ((is.min ?? 0) > (was.min ?? 0)) out.push(`at least ${is.min} children are now needed`);
    if ((is.max ?? Infinity) < (was.max ?? Infinity)) out.push(`at most ${is.max} children are now allowed`);
  }
  return out;
}

/**
 * The schemas by what they are: the current version of each component by its name, such as `Form`,
 * and each previous major version kept beside it by name and major, such as `Form@3`.
 */
function byRole(schemas: ComponentSchema[]): Map<string, ComponentSchema> {
  const latest = new Map<string, number>();
  for (const s of schemas) latest.set(s.component, Math.max(latest.get(s.component) ?? 0, parts(s.version)[0]));
  return new Map(schemas.map((s) => [parts(s.version)[0] === latest.get(s.component) ? s.component : `${s.component}@${parts(s.version)[0]}`, s]));
}

/** The problems with going from the schemas in `before` to those in `after`, by component. */
export function versionProblems(before: ComponentSchema[], after: ComponentSchema[]): string[] {
  const now = byRole(after);
  const out: string[] = [];
  for (const [role, old] of byRole(before)) {
    const schema = now.get(role);
    if (!schema) {
      // A previous major version may be retired; the current one may not disappear.
      if (!role.includes('@')) out.push(`${old.component}: removed, which strands every app and journey that uses it`);
      continue;
    }
    const [a, b] = [parts(old.version), parts(schema.version)];
    const lower = b[0] < a[0] || (b[0] === a[0] && (b[1] < a[1] || (b[1] === a[1] && b[2] < a[2])));
    if (lower) {
      out.push(`${old.component}: version went down, from ${old.version} to ${schema.version}`);
      continue;
    }
    if (b[0] > a[0]) {
      if (schema.downgrade === undefined) {
        out.push(`${old.component} ${schema.version}: a new major version needs a "downgrade" to ${a[0]}, or "downgrade": { "none": "<why>" }, so apps that only have ${a[0]} can still draw it.`);
      }
      continue;
    }
    for (const change of breakingChanges(old, schema)) {
      out.push(`${old.component} ${schema.version}: ${change}. That needs a new major version, ${a[0] + 1}.0.0.`);
    }
  }
  return out;
}

function current(): ComponentSchema[] {
  return readdirSync(`${ROOT}${DIR}`)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(`${ROOT}${DIR}${f}`, 'utf8')) as ComponentSchema);
}

function at(commit: string): ComponentSchema[] {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  return git('ls-tree', '--name-only', `${commit}:${DIR}`)
    .split('\n')
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(git('show', `${commit}:${DIR}${f}`)) as ComponentSchema);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const commit = process.argv[2] ?? 'origin/main';
  const problems = versionProblems(at(commit), current());
  if (problems.length > 0) {
    console.error(`Component schemas against ${commit}:\n${problems.map((p) => `- ${p}`).join('\n')}`);
    process.exit(1);
  }
  console.log(`Component schemas: every change since ${commit} is one installed apps can follow.`);
}
