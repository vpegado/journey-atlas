// How long a journey's instances are kept after their last event, and what happens then. See
// "Retention" in engines/README.md.
import type { Json, Mark, Retention, RetentionRule } from './types.ts';
import { isPlainObject, parseDuration } from './util.ts';

/** A journey's retention; null when it has none, and its instances are kept for good. */
export function checkRetention(raw: Json | undefined, marks: Mark[], err: (msg: string) => void): Retention | null {
  if (raw === undefined) return null;
  if (!isPlainObject(raw) || Object.keys(raw).filter((k) => k !== 'keepAtLeast').sort().join() !== 'abandoned,finished') {
    err('retention must say what happens to "finished" and to "abandoned" instances');
    return null;
  }
  const rule = (kind: string): RetentionRule => {
    const r = isPlainObject(raw[kind]) ? raw[kind] : {};
    const after = parseDuration(r.after);
    if (!after) err(`retention.${kind}.after: "${String(r.after)}" is not a supported ISO 8601 duration above zero`);
    if (r.do !== 'delete' && r.do !== 'redact') err(`retention.${kind}.do: must be "delete" or "redact"`);
    if (r.do === 'redact' && marks.length === 0) err(`retention.${kind}.do: "redact" needs "data", which marks the values to remove`);
    return { after: after ?? 0, redact: r.do === 'redact' };
  };
  const finished = rule('finished');
  const abandoned = rule('abandoned');
  let keep: Retention['keep'] = null;
  if (raw.keepAtLeast !== undefined) {
    const k = isPlainObject(raw.keepAtLeast) ? raw.keepAtLeast : {};
    const ms = parseDuration(k.for);
    if (!ms) err(`retention.keepAtLeast.for: "${String(k.for)}" is not a supported ISO 8601 duration above zero`);
    if (typeof k.reason !== 'string' || !k.reason.trim()) err('retention.keepAtLeast.reason: must say why, as text');
    keep = { ms: ms ?? 0, reason: String(k.reason) };
    for (const [kind, { after }] of Object.entries({ finished, abandoned })) {
      if (after && after < keep.ms) err(`retention.${kind}.after: is shorter than retention.keepAtLeast.for`);
    }
  }
  return { finished, abandoned, keep };
}
