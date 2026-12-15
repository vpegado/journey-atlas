import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DOCS_FILE, generate, loadNativeMapping, loadSchemas } from '../scripts/docs.ts';

test('components.md matches the schemas and the mapping (run `npm run docs` to update)', () => {
  assert.equal(readFileSync(DOCS_FILE, 'utf8'), generate());
});

// A component it leaves out is only on the web for now: the apps neither decode nor claim it.
test('native-mapping.json names only components that exist', () => {
  const components = new Set(loadSchemas().map((s) => s.component));
  for (const name of Object.keys(loadNativeMapping())) assert.ok(components.has(name), name);
});
