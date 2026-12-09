import './setup.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { ELEMENTS, WEB_MAPPING } from '../src/index.ts';
import { cleanup, mount } from './setup.ts';

const SCHEMAS = fileURLToPath(new URL('../../../schemas/', import.meta.url));

interface ComponentSchema {
  component: string;
  version: string;
  props: Record<string, { type?: string; component?: string }>;
  children?: { allowed: string[] };
  input?: { type: string };
}

const metaSchema = JSON.parse(readFileSync(`${SCHEMAS}component.schema.json`, 'utf8')) as object;
const schemas = readdirSync(`${SCHEMAS}components`)
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(readFileSync(`${SCHEMAS}components/${f}`, 'utf8')) as ComponentSchema);

const validate = new Ajv2020({ allErrors: true, strict: true }).compile(metaSchema);

test('every component schema follows the meta-schema', () => {
  for (const schema of schemas) assert.ok(validate(schema), `${schema.component}: ${JSON.stringify(validate.errors)}`);
});

test('the meta-schema rejects malformed component schemas', () => {
  const button = schemas.find((s) => s.component === 'Button')!;
  const bad = [
    { ...button, version: '1.0' },
    { ...button, props: { label: { type: 'colour' } } },
    { ...button, props: { Label: { type: 'text' } } },
    { ...button, extra: true },
    { ...button, input: { type: 'string' } },
  ];
  for (const schema of bad) assert.equal(validate(schema), false, JSON.stringify(schema).slice(0, 80));
});

test('nested component props and allowed children name real components', () => {
  const names = new Set(schemas.map((s) => s.component));
  for (const s of schemas) {
    for (const [prop, spec] of Object.entries(s.props)) {
      if (spec.component) assert.ok(names.has(spec.component), `${s.component}.${prop} → ${spec.component}`);
    }
    for (const child of s.children?.allowed ?? []) assert.ok(names.has(child), `${s.component} allows ${child}`);
  }
});

test('every component schema has a web element and a complete mapping', () => {
  assert.deepEqual(Object.keys(WEB_MAPPING).sort(), schemas.map((s) => s.component).sort());
  for (const s of schemas) {
    const mapping = WEB_MAPPING[s.component]!;
    assert.ok(ELEMENTS[mapping.tag], `${mapping.tag} is defined`);
    assert.deepEqual(Object.keys(mapping.props).sort(), Object.keys(s.props).sort(), `${s.component} maps every prop`);
    assert.equal(Boolean(mapping.children), Boolean(s.children), `${s.component} children`);
  }
});

test('mapped attributes, slots and content exist on the elements', async () => {
  for (const s of schemas) {
    const mapping = WEB_MAPPING[s.component]!;
    const ctor = ELEMENTS[mapping.tag] as unknown as { observedAttributes: string[] };
    const el = await mount<HTMLElement>(`<${mapping.tag}></${mapping.tag}>`);
    const slots = [...el.shadowRoot!.querySelectorAll('slot')].map((slot) => slot.getAttribute('name') ?? '');
    for (const [prop, m] of Object.entries(mapping.props)) {
      const at = `${s.component}.${prop}`;
      if ('attribute' in m) assert.ok(ctor.observedAttributes.includes(m.attribute), `${at}: ${mapping.tag} observes ${m.attribute}`);
      if ('slot' in m) assert.ok(slots.includes(m.slot), `${at}: ${mapping.tag} has slot "${m.slot}"`);
      if ('content' in m) assert.ok(slots.includes(''), `${at}: ${mapping.tag} has a default slot`);
      if ('slot' in m) assert.ok(s.props[prop]!.component, `${at}: only nested components go in slots`);
    }
    if (mapping.children) assert.ok(slots.includes(''), `${s.component}: children need a default slot`);
    cleanup();
  }
});

test('input components are form-associated', () => {
  for (const s of schemas) {
    const ctor = ELEMENTS[WEB_MAPPING[s.component]!.tag] as unknown as { formAssociated?: boolean };
    assert.equal(Boolean(ctor.formAssociated), Boolean(s.input), s.component);
  }
});
