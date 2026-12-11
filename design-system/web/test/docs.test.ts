import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DOCS_FILE, generate, loadNativeMapping, loadSchemas } from '../scripts/docs.ts';

test('components.md matches the schemas and the mapping (run `npm run docs` to update)', () => {
  assert.equal(readFileSync(DOCS_FILE, 'utf8'), generate());
});

test('native-mapping.json covers every component and nothing else', () => {
  assert.deepEqual(Object.keys(loadNativeMapping()).sort(), loadSchemas().map((s) => s.component).sort());
});
