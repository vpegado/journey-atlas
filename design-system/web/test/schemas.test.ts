import './setup.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { ELEMENTS, WEB_MAPPING } from '../src/index.ts';
import { versionProblems } from '../scripts/schema-changes.ts';
import type { ComponentSchema as ComponentSchemaForCheck } from '../scripts/schema-changes.ts';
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
// The current version of each component; versions kept beside it are named such as Form@3.json.
const schemas = readdirSync(`${SCHEMAS}components`)
  .filter((f) => f.endsWith('.json') && !f.includes('@'))
  .map((f) => JSON.parse(readFileSync(`${SCHEMAS}components/${f}`, 'utf8')) as ComponentSchema);

const validate = new Ajv2020({ allErrors: true, strict: true }).compile(metaSchema);

// Every schema file, the current versions and those kept beside them, here and in the conformance
// suite's test components.
const files = [`${SCHEMAS}components`, fileURLToPath(new URL('../../../conformance/schemas', import.meta.url))].flatMap((dir) =>
  readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => ({ file: f, schema: JSON.parse(readFileSync(`${dir}/${f}`, 'utf8')) as ComponentSchema })),
);

test('every schema file, current or kept, follows the meta-schema and is named for its version', () => {
  const current = new Map(files.filter((f) => !f.file.includes('@')).map((f) => [f.schema.component, f.schema]));
  for (const { file, schema } of files) {
    assert.ok(validate(schema), `${file}: ${JSON.stringify(validate.errors)}`);
    const major = Number(schema.version.split('.')[0]);
    if (!file.includes('@')) {
      assert.equal(file, `${schema.component}.json`, `${file} holds ${schema.component}`);
      continue;
    }
    assert.equal(file, `${schema.component}@${major}.json`, `${file} holds ${schema.component} ${schema.version}`);
    const latest = current.get(schema.component);
    assert.ok(latest, `${file}: a kept version needs the current one, ${schema.component}.json`);
    assert.ok(major < Number(latest.version.split('.')[0]), `${file}: a kept version is below the current one, ${latest.version}`);
  }
  assert.ok(files.some((f) => f.file.includes('@')), 'the conformance suite keeps previous versions of a test component');
});

test('supported.json names only versions that are kept, for the platforms the apps are on', () => {
  const supported = JSON.parse(readFileSync(fileURLToPath(new URL('../../supported.json', import.meta.url)), 'utf8')) as {
    platforms: Record<string, { oldest: string; components: string[] }>;
    accepted?: Record<string, string>;
  };
  assert.deepEqual(Object.keys(supported.platforms).sort(), ['android', 'ios']);
  // A version an app has can still be drawn: it is the current major or one kept beside it.
  const kept = new Set(readdirSync(`${SCHEMAS}components`).filter((f) => f.endsWith('.json')).map((f) => {
    const schema = JSON.parse(readFileSync(`${SCHEMAS}components/${f}`, 'utf8')) as ComponentSchema;
    return `${schema.component}@${schema.version.split('.')[0]}`;
  }));
  for (const [platform, app] of Object.entries(supported.platforms)) {
    assert.match(app.oldest, /^\d+\.\d+\.\d+$/, `${platform}: oldest is an app version`);
    for (const ref of app.components) assert.ok(kept.has(ref), `${platform}: ${ref} is neither current nor kept, so the oldest app cannot be served`);
  }
  for (const [step, why] of Object.entries(supported.accepted ?? {})) {
    assert.match(step, /^[A-Z]+-\d+\.[\w-]+$/, `${step}: an accepted fallback names a step as J-014.confirm-details`);
    assert.ok(why.trim().length > 0, `${step}: say why its fallback is accepted`);
  }
});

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

test('every enum prop names a fallback that is one of its values', () => {
  for (const s of schemas) {
    for (const [prop, spec] of Object.entries(s.props) as [string, { enum?: string[]; fallback?: string }][]) {
      if (spec.fallback !== undefined) assert.ok(spec.enum, `${s.component}.${prop}: a fallback needs an enum`);
      if (spec.enum) assert.ok(spec.enum.includes(spec.fallback ?? ''), `${s.component}.${prop}: fallback ${spec.fallback} is one of ${spec.enum.join(', ')}`);
    }
  }
});

test('the schema change check refuses what installed apps cannot follow without a new major version', () => {
  const button: ComponentSchemaForCheck = {
    component: 'Button',
    version: '1.4.0',
    props: {
      label: { type: 'text', required: true },
      action: { type: 'action', required: true },
      variant: { type: 'string', enum: ['primary', 'secondary'], fallback: 'secondary' },
      size: { type: 'string', enum: ['small', 'large'] },
    },
  };
  const minor = (change: (s: ComponentSchemaForCheck) => void, version = '1.5.0') => {
    const s = structuredClone(button);
    s.version = version;
    if (!version.startsWith('1.')) s.downgrade = { none: 'a test' };
    change(s);
    return versionProblems([button], [s]);
  };
  // Changes old apps can follow.
  assert.deepEqual(minor((s) => (s.props.icon = { type: 'string' })), []);
  assert.deepEqual(minor((s) => s.props.variant!.enum!.push('ghost')), []);
  assert.deepEqual(minor((s) => delete s.props.variant!.enum), []);
  assert.deepEqual(versionProblems([button], [button]), []);
  // Changes they cannot, each refused at 1.5.0 and allowed at 2.0.0.
  const breaking: [string, (s: ComponentSchemaForCheck) => void][] = [
    ['prop "variant" was removed', (s) => delete s.props.variant],
    ['prop "variant" became required', (s) => (s.props.variant!.required = true)],
    ['prop "label" changed type', (s) => (s.props.label = { type: 'string', required: true })],
    ['prop "variant" no longer takes primary', (s) => (s.props.variant!.enum = ['secondary'])],
    ['prop "size" takes medium', (s) => s.props.size!.enum!.push('medium')],
    ['new prop "icon" is required', (s) => (s.props.icon = { type: 'string', required: true })],
    ['children are now drawn', (s) => (s.children = { allowed: ['Notice'] })],
  ];
  for (const [message, change] of breaking) {
    const problems = minor(change);
    assert.equal(problems.length, 1, `${message}: ${problems.join('; ')}`);
    assert.match(problems[0]!, new RegExp(message.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(problems[0]!, /needs a new major version, 2\.0\.0/);
    assert.deepEqual(minor(change, '2.0.0'), [], message);
  }
  assert.match(versionProblems([button], [])[0]!, /Button: removed/);
  assert.match(minor(() => {}, '1.3.9')[0]!, /version went down/);
  // A new major version keeps the previous one beside it, which may later be retired, but not changed
  // in a way its apps cannot follow.
  const button2 = { ...structuredClone(button), version: '2.0.0', props: { text: { type: 'text', required: true } }, downgrade: { to: 1, rename: { text: 'label' } } };
  assert.match(versionProblems([button], [{ ...button2, downgrade: undefined }, button]).join(), /Button 2\.0\.0: a new major version needs a "downgrade" to 1/);
  assert.deepEqual(versionProblems([button], [button2, button]), []);
  assert.deepEqual(versionProblems([button2, button], [button2]), []);
  const changedKept = { ...structuredClone(button), version: '1.4.1', props: { label: { type: 'text', required: true } } };
  assert.match(versionProblems([button2, button], [button2, changedKept]).join(), /Button 1\.4\.1: prop "action" was removed/);
  const form: ComponentSchemaForCheck = { component: 'Form', version: '3.3.0', props: {}, children: { allowed: ['TextField', 'Notice'], max: 5 } };
  const narrowed = { ...form, version: '3.4.0', children: { allowed: ['TextField'], min: 1, max: 3 } };
  assert.equal(versionProblems([form], [narrowed]).length, 3);
});
