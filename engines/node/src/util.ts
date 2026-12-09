// Small helpers shared by the engine: dotted context paths, deep merge, ISO durations.
import type { Json, JsonObject } from './types.ts';

export function isPlainObject(v: unknown): v is JsonObject {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function getPath(obj: Json | undefined, path: string): Json | undefined {
  let cur: Json | undefined = obj;
  for (const part of path.split('.')) {
    if (!isPlainObject(cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

export function setPath(obj: JsonObject, path: string, value: Json): void {
  const parts = path.split('.');
  const last = parts.pop()!;
  let cur = obj;
  for (const part of parts) {
    const next = cur[part];
    if (isPlainObject(next)) cur = next;
    else {
      const created: JsonObject = {};
      cur[part] = created;
      cur = created;
    }
  }
  cur[last] = value;
}

// Objects merge key by key; anything else, arrays included, replaces.
export function deepMerge(base: Json, patch: Json): Json {
  if (!isPlainObject(base) || !isPlainObject(patch)) return patch;
  const out: JsonObject = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    const existing = out[k];
    out[k] = existing === undefined ? v : deepMerge(existing, v);
  }
  return out;
}

export function isBlank(v: Json | undefined): boolean {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);
}

const DURATION = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/;

// ISO 8601 durations made of weeks, days, hours, minutes and seconds; months and years are refused
// because their length depends on the calendar. Returns milliseconds, or null.
export function parseDuration(text: unknown): number | null {
  if (typeof text !== 'string' || text === 'P' || text.endsWith('T')) return null;
  const m = DURATION.exec(text);
  if (!m) return null;
  const [w = 0, d = 0, h = 0, min = 0, s = 0] = m.slice(1).map((x) => (x === undefined ? 0 : Number(x)));
  return Math.round(((((w * 7 + d) * 24 + h) * 60 + min) * 60 + s) * 1000);
}
