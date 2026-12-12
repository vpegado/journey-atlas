// The canonical layout of journey and copy files, which the journey editor writes and CI checks:
// two-space indentation, keys in the order they are written, and an object or array on one line
// when that line, with its indentation, key and comma, fits in the width. A file in this layout
// reads back to the same text, so an edited file differs from the original only where it was edited.
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export const JSON_WIDTH = 100;

const isObject = (v: Json): v is { [key: string]: Json } => typeof v === 'object' && v !== null && !Array.isArray(v);

function inline(value: Json): string {
  if (Array.isArray(value)) return value.length === 0 ? '[]' : `[${value.map(inline).join(', ')}]`;
  if (isObject(value)) {
    const entries = Object.entries(value);
    return entries.length === 0 ? '{}' : `{ ${entries.map(([k, v]) => `${JSON.stringify(k)}: ${inline(v)}`).join(', ')} }`;
  }
  return JSON.stringify(value);
}

function layout(value: Json, indent: string, prefix: string, suffix: string, width: number): string {
  const one = inline(value);
  const open = Array.isArray(value) ? '[' : '{';
  const close = Array.isArray(value) ? ']' : '}';
  const empty = Array.isArray(value) ? value.length === 0 : isObject(value) ? Object.keys(value).length === 0 : true;
  if (empty || indent.length + prefix.length + one.length + suffix.length <= width) return `${indent}${prefix}${one}${suffix}`;
  const inner = indent + '  ';
  const items = Array.isArray(value)
    ? value.map((v, i) => layout(v, inner, '', i < value.length - 1 ? ',' : '', width))
    : Object.entries(value as { [key: string]: Json }).map(([k, v], i, all) =>
        layout(v, inner, `${JSON.stringify(k)}: `, i < all.length - 1 ? ',' : '', width));
  return `${indent}${prefix}${open}\n${items.join('\n')}\n${indent}${close}${suffix}`;
}

/** The value in the canonical layout, ending in a newline. */
export function formatJson(value: unknown, width = JSON_WIDTH): string {
  return layout(value as Json, '', '', '', width) + '\n';
}
