// Which context values are personal or sensitive, as a journey's `data` marks them, and what a
// step's answer leaves out because of it. See "Personal and sensitive data" in engines/README.md.
import type { Json, JsonObject, Mark, ViewNode, Withheld } from './types.ts';
import { getPath, isPlainObject, setPath } from './util.ts';

const LEVELS = ['personal', 'sensitive'];
const rank = (level: string) => LEVELS.indexOf(level);
const inside = (path: string, outer: string) => path === outer || path.startsWith(`${outer}.`);

/** A journey's marks: none when it has no `data`. A mark covers everything inside its path. */
export function checkMarks(raw: Json | undefined, contextKeys: string[], err: (msg: string) => void): Mark[] {
  if (raw === undefined) return [];
  if (!isPlainObject(raw)) {
    err('data must map context paths to "personal" or "sensitive"');
    return [];
  }
  const marks: Mark[] = [];
  for (const [path, level] of Object.entries(raw)) {
    if (typeof level !== 'string' || !LEVELS.includes(level)) err(`data: "${path}" must be "personal" or "sensitive"`);
    else if (path.split('.').includes('')) err(`data: "${path}" is not a context path`);
    else if (!contextKeys.includes(path.split('.')[0]!)) err(`data: "${path}" is not in this journey's context`);
    else marks.push({ path, level: level as Mark['level'] });
  }
  for (const m of marks) {
    const outer = marks.find((o) => o !== m && o.level === 'sensitive' && inside(m.path, o.path));
    if (outer && m.level === 'personal') err(`data: "${m.path}" is personal, but it is inside "${outer.path}", which is sensitive`);
  }
  return marks;
}

// The context paths a view names. Component schemas do not say which props are paths, so every
// string that could be one counts: at worst, a value is sent that the step does not show.
function pathsIn(view: ViewNode | null, contextKeys: string[]): string[] {
  const paths = new Set<string>();
  const visit = (value: Json | undefined): void => {
    if (typeof value === 'string') {
      if (contextKeys.includes(value.split('.')[0]!)) paths.add(value);
    } else if (Array.isArray(value)) value.forEach(visit);
    else if (isPlainObject(value) && typeof value.component === 'string') walk(value as unknown as ViewNode);
    // Copy is resolved by the engine, so what its arguments name is in the text already.
  };
  const walk = (node: ViewNode): void => {
    Object.values(node.props ?? {}).forEach(visit);
    node.children?.forEach(walk);
  };
  if (view) walk(view);
  return [...paths];
}

/** What a step with this view leaves out of the context it answers with: the sensitive values the view does not name. */
export function withheldBy(marks: Mark[], view: ViewNode | null, contextKeys: string[]): Withheld[] {
  const used = pathsIn(view, contextKeys);
  return marks
    .filter((m) => m.level === 'sensitive' && !used.some((u) => inside(m.path, u)))
    .map((m) => ({ path: m.path, except: used.filter((u) => inside(u, m.path)) }));
}

/** The context without what is withheld. The one given is not changed. */
export function withhold(context: JsonObject, withheld: Withheld[]): JsonObject {
  if (withheld.length === 0) return context;
  const out = structuredClone(context);
  for (const { path, except } of withheld) {
    const kept = except.map((p) => [p, getPath(context, p)] as const);
    remove(out, path.split('.'));
    for (const [p, value] of kept) if (value !== undefined && value !== null) setPath(out, p, structuredClone(value));
  }
  return out;
}

/** The context without any marked value, as a redacted instance keeps it. */
export function redacted(context: JsonObject, marks: Mark[]): JsonObject {
  return withhold(context, marks.map(({ path }) => ({ path, except: [] })));
}

// A path that leads into a list or a plain value removes all of it, since the mark is about something in there.
function remove(obj: JsonObject, [key, ...rest]: string[]): void {
  const value = obj[key!];
  if (rest.length > 0 && isPlainObject(value)) remove(value, rest);
  else delete obj[key!];
}

/**
 * Values a journey copies to another, `to` → `from`, whose mark would be lost on the way: each
 * must be marked at least as strictly where it arrives.
 */
export function lostMarks(mapping: Record<string, string>, from: Mark[], to: Mark[], receiver: string): string[] {
  const errors: string[] = [];
  for (const [target, source] of Object.entries(mapping)) {
    const needed = new Map<string, Mark>();
    for (const m of from) {
      let arrives: string;
      if (inside(source, m.path)) arrives = target;
      else if (inside(m.path, source)) arrives = target + m.path.slice(source.length);
      else continue;
      if (rank(m.level) > rank(needed.get(arrives)?.level ?? '')) needed.set(arrives, m);
    }
    for (const [path, m] of needed) {
      if (to.some((t) => rank(t.level) >= rank(m.level) && inside(path, t.path))) continue;
      errors.push(`"${path}" gets a value marked ${m.level}, so ${receiver} must mark it ${m.level} too`);
    }
  }
  return errors;
}
