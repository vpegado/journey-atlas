// Reads design-system/tokens/tokens.json and turns it into CSS custom properties.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

interface Token {
  $type: string;
  $value: string | number | string[];
  $description?: string;
}
type Group = { [key: string]: Group | Token | string };

export const TOKENS_FILE = fileURLToPath(new URL('../../tokens/tokens.json', import.meta.url));

export interface Tokens {
  base: Map<string, Token>;
  themes: Map<string, Map<string, Token>>;
}

const isToken = (v: unknown): v is Token => typeof v === 'object' && v !== null && '$value' in v;

// Flattens nested groups into names like "color-text" or "font-size-md".
function flatten(group: Group, prefix: string[] = [], out = new Map<string, Token>()): Map<string, Token> {
  for (const [key, value] of Object.entries(group)) {
    if (key.startsWith('$') || typeof value === 'string') continue;
    if (isToken(value)) out.set([...prefix, key].join('-'), value);
    else flatten(value, [...prefix, key], out);
  }
  return out;
}

export function loadTokens(file = TOKENS_FILE): Tokens {
  const json = JSON.parse(readFileSync(file, 'utf8')) as { base: Group; themes: Record<string, Group> };
  return {
    base: flatten(json.base),
    themes: new Map(Object.entries(json.themes).map(([name, group]) => [name, flatten(group)])),
  };
}

function cssValue(token: Token): string {
  const v = token.$value;
  if (Array.isArray(v)) return v.map((f) => (/\s/.test(f) ? `"${f}"` : f)).join(', ');
  return String(v);
}

const declarations = (tokens: Map<string, Token>, indent: string) =>
  [...tokens].map(([name, token]) => `${indent}--ds-${name}: ${cssValue(token)};`).join('\n');

export function toCss(tokens: Tokens): string {
  const light = tokens.themes.get('light');
  const dark = tokens.themes.get('dark');
  if (!light || !dark) throw new Error('tokens.json needs a light and a dark theme');
  return `/* Generated from design-system/tokens/tokens.json by scripts/build.ts. Do not edit. */

:root {
  color-scheme: light dark;
${declarations(tokens.base, '  ')}
${declarations(light, '  ')}
}

/* The dark theme follows the system, unless a page or element sets data-theme. */
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
${declarations(dark, '    ')}
  }
}

[data-theme="light"] {
  color-scheme: light;
${declarations(light, '  ')}
}

[data-theme="dark"] {
  color-scheme: dark;
${declarations(dark, '  ')}
}

/* First paint: until Lit defines the elements, show their light DOM as plain, readable blocks. */
:where(ds-form, ds-review-and-confirm, ds-notice, ds-confirmation, ds-summary-list, ds-line-items):not(:defined) {
  display: block;
  max-width: var(--ds-content-width);
  margin-block: var(--ds-space-4);
}
:where(ds-text-field, ds-money-field, ds-date-field, ds-summary-item):not(:defined) {
  display: block;
  min-height: var(--ds-control-height);
}
ds-button:not(:defined) {
  display: inline-block;
  min-height: var(--ds-control-height);
}
`;
}

// WCAG 2 contrast ratio between two #rrggbb colors.
export function contrast(a: string, b: string): number {
  const luminance = (hex: string) => {
    const [r = 0, g = 0, bl = 0] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(bl);
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
