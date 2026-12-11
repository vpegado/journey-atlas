import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NATIVE_FILES, nativeTokens } from '../scripts/native.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));

for (const [path, generate] of Object.entries(NATIVE_FILES)) {
  test(`${relative(root, path)} matches the tokens and schemas (run \`npm run native\` to update)`, () => {
    assert.equal(readFileSync(path, 'utf8'), generate());
  });
}

test('native tokens convert rem to points and keep both themes', () => {
  const byName = new Map(nativeTokens().map((t) => [t.name, t]));
  assert.equal(byName.get('font-size-md')?.value, 16);
  assert.equal(byName.get('space-1')?.value, 4);
  assert.equal(byName.get('radius-sm')?.value, 4);
  assert.equal(byName.get('motion-duration')?.value, 120);
  assert.deepEqual(byName.get('color-background')?.value, { light: 0xffffff, dark: 0x111318 });
  assert.equal(byName.has('font-family-sans'), false);
});
