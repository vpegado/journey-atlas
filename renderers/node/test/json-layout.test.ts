import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { formatJson } from '../src/json-layout.ts';

const root = join(import.meta.dirname, '../../..');

test('short objects and arrays stay on one line, with spaces inside braces only', () => {
  assert.equal(formatJson({ a: [1, 2], b: { c: 'd' }, e: {}, f: [] }), '{ "a": [1, 2], "b": { "c": "d" }, "e": {}, "f": [] }\n');
});

test('a value that does not fit, with its indentation, key and comma, breaks onto lines', () => {
  const value = { list: ['a'.repeat(40), 'b'.repeat(40)], short: 1 };
  assert.equal(formatJson(value, 60), `{\n  "list": [\n    "${'a'.repeat(40)}",\n    "${'b'.repeat(40)}"\n  ],\n  "short": 1\n}\n`);
  // The same line fits in a wider layout.
  assert.equal(formatJson(value, 120), `{ "list": ["${'a'.repeat(40)}", "${'b'.repeat(40)}"], "short": 1 }\n`);
});

test('keys keep the order they are written in, and text keeps its characters', () => {
  assert.equal(formatJson({ z: 1, a: 'Förfallodag' }), '{ "z": 1, "a": "Förfallodag" }\n');
});

test('the journey files and the copy catalog are in the layout, so they read back to the same text', () => {
  const files = [
    ...readdirSync(join(root, 'journeys')).filter((f) => f.endsWith('.json')).map((f) => join(root, 'journeys', f)),
    join(root, 'copy/catalog.json'),
  ];
  assert.ok(files.length >= 5);
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    assert.equal(formatJson(JSON.parse(text)), text, `${file} is not in the canonical layout: run node renderers/node/scripts/json-layout.ts --write on it`);
  }
});
