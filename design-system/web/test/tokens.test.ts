import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contrast, loadTokens, toCss } from '../scripts/tokens.ts';

const tokens = loadTokens();

// Every pairing the components use, with the WCAG AA minimum it must meet.
const PAIRS: [string, string, number][] = [
  ['text', 'background', 4.5],
  ['text', 'surface', 4.5],
  ['text', 'surface-raised', 4.5],
  ['text-muted', 'background', 4.5],
  ['text-muted', 'surface', 4.5],
  ['accent', 'background', 4.5],
  ['accent-hover', 'background', 4.5],
  ['on-accent', 'accent', 4.5],
  ['on-accent', 'accent-hover', 4.5],
  ['critical', 'background', 4.5],
  ['on-accent', 'critical', 4.5],
  ['border-strong', 'background', 3],
  ['focus', 'background', 3],
  ...(['critical', 'success', 'warning', 'info'] as const).flatMap((tone): [string, string, number][] => [
    [tone, `${tone}-subtle`, 4.5],
    ['text', `${tone}-subtle`, 4.5],
  ]),
  ['text', 'accent-subtle', 4.5],
];

for (const [theme, colors] of tokens.themes) {
  test(`${theme} theme meets WCAG AA contrast`, () => {
    const failures: string[] = [];
    for (const [fg, bg, min] of PAIRS) {
      const a = colors.get(`color-${fg}`)?.$value;
      const b = colors.get(`color-${bg}`)?.$value;
      assert.ok(typeof a === 'string' && typeof b === 'string', `${theme} is missing color-${fg} or color-${bg}`);
      const ratio = contrast(a, b);
      if (ratio < min) failures.push(`${fg} on ${bg}: ${ratio.toFixed(2)} < ${min}`);
    }
    assert.deepEqual(failures, []);
  });
}

test('themes define the same colors', () => {
  const [first, ...rest] = [...tokens.themes.values()].map((t) => [...t.keys()].sort());
  for (const keys of rest) assert.deepEqual(keys, first);
});

test('CSS has every token, in both themes', () => {
  const css = toCss(tokens);
  for (const name of tokens.base.keys()) assert.match(css, new RegExp(`--ds-${name}: `));
  assert.match(css, /--ds-font-family-sans: system-ui, -apple-system, "Segoe UI"/);
  assert.match(css, /\[data-theme="dark"\] \{\n  color-scheme: dark;\n  --ds-color-background: #111318;/);
});
