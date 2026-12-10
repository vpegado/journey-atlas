import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml, renderNode } from '../src/render.ts';
import type { RenderContext, ViewNode } from '../src/render.ts';
import { formatValue } from '../src/format.ts';
import { fieldMessage, pickLocale } from '../src/messages.ts';
import { stepSection } from '../src/pages.ts';
import type { Representation } from '../src/pages.ts';

const ctx = (over: Partial<RenderContext> = {}): RenderContext => ({
  locale: 'en',
  context: {},
  actions: new Set(['save']),
  ...over,
});

test('props become attributes, slots and text content as the mapping says', () => {
  const view: ViewNode = {
    component: 'Form@3',
    props: { title: 'Who is it for?', submit: { component: 'Button', props: { label: 'Save', action: 'save', variant: 'primary' } } },
    children: [{ component: 'TextField@2', props: { bind: 'client.name', label: 'Name', required: true, inputType: 'email' } }],
  };
  assert.equal(
    renderNode(view, ctx()),
    '<ds-form heading="Who is it for?"><ds-button slot="submit" action="save" variant="primary">Save</ds-button>' +
      '<ds-text-field name="client.name" label="Name" required input-type="email"></ds-text-field></ds-form>',
  );
});

test('text from the engine is escaped in content and attributes', () => {
  assert.equal(escapeHtml(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  const html = renderNode({ component: 'Notice', props: { tone: 'info', message: '<script>alert(1)</script>' } }, ctx());
  assert.ok(!html.includes('<script>'));
  const field = renderNode({ component: 'TextField', props: { bind: 'n', label: '"><img src=x>' } }, ctx());
  assert.ok(field.includes('label="&quot;&gt;&lt;img src=x&gt;"'));
});

test('a button for an action the engine does not offer is left out', () => {
  const view: ViewNode = {
    component: 'ReviewAndConfirm',
    props: {
      title: 'Check',
      primaryAction: { component: 'Button', props: { label: 'Send', action: 'send' } },
      secondaryAction: { component: 'Button', props: { label: 'Edit', action: 'edit' } },
    },
  };
  const html = renderNode(view, ctx({ actions: new Set(['edit']) }));
  assert.ok(html.includes('action="edit"'));
  assert.ok(!html.includes('action="send"'));
});

test('fields start from the context and show field errors', () => {
  const html = renderNode(
    {
      component: 'Form',
      props: { title: 'T' },
      children: [
        { component: 'TextField', props: { bind: 'client.name', label: 'Name' } },
        { component: 'LineItems', props: { bind: 'invoice.lines', label: 'Lines' } },
        { component: 'MoneyField', props: { bind: 'invoice.amount', label: 'Amount' } },
      ],
    },
    ctx({
      context: { client: { name: 'Acme "AB"' }, invoice: { lines: [{ description: 'Design', amount: 100 }], amount: 12500 } },
      errors: new Map([['client.name', 'Fill in this field.']]),
    }),
  );
  assert.ok(html.includes('name="client.name" label="Name" value="Acme &quot;AB&quot;" error="Fill in this field."'));
  assert.ok(html.includes('value="[{&quot;description&quot;:&quot;Design&quot;,&quot;amount&quot;:100}]"'));
  assert.ok(html.includes('value="12500"'));
});

test('summary items read the context and format it for the locale', () => {
  const view: ViewNode = {
    component: 'SummaryList@2',
    children: [
      { component: 'SummaryItem', props: { label: 'Kund', value: 'client.name' } },
      { component: 'SummaryItem', props: { label: 'Belopp', value: 'invoice.amount', format: 'currency', currency: 'SEK' } },
      { component: 'SummaryItem', props: { label: 'Förfallodag', value: 'invoice.dueDate', format: 'date' } },
      { component: 'SummaryItem', props: { label: 'Saknas', value: 'invoice.missing' } },
    ],
  };
  const html = renderNode(view, ctx({ locale: 'sv', context: { client: { name: 'Acme AB' }, invoice: { amount: 12500, dueDate: '2026-12-31' } } }));
  assert.equal(
    html,
    '<ds-summary-list><ds-summary-item label="Kund">Acme AB</ds-summary-item>' +
      '<ds-summary-item label="Belopp">12 500 kr</ds-summary-item>' +
      '<ds-summary-item label="Förfallodag">31 december 2026</ds-summary-item>' +
      '<ds-summary-item label="Saknas">–</ds-summary-item></ds-summary-list>',
  );
});

test('values are formatted per locale and type', () => {
  assert.equal(formatValue(12500, 'currency', 'en', 'SEK'), 'SEK 12,500');
  assert.equal(formatValue(99.5, 'currency', 'sv', 'SEK'), '99,50 kr');
  assert.equal(formatValue(1234.5, 'number', 'sv'), '1 234,5');
  assert.equal(formatValue('2026-12-31', 'date', 'en'), 'December 31, 2026');
  assert.equal(formatValue('not a date', 'date', 'en'), 'not a date');
  assert.equal(formatValue(null, 'text', 'en'), '–');
});

test('an unknown component becomes a warning notice, and is reported', () => {
  const warnings: string[] = [];
  const html = renderNode({ component: 'Carousel@1' }, ctx({ locale: 'sv', warn: (w) => warnings.push(w) }));
  assert.equal(html, '<ds-notice tone="warning">En del av steget kan inte visas här.</ds-notice>');
  assert.deepEqual(warnings, ['no web mapping for component "Carousel@1"']);
});

test('the step section carries the actions, the ETag and the htmx wiring', () => {
  const rep: Representation = {
    journey: 'J-014',
    version: 9,
    instance: 'i1',
    state: 'add-client',
    view: { component: 'Form', props: { title: 'Who?' } },
    context: {},
    actions: { save: { method: 'POST', href: '/journeys/J-014/instances/i1/events/save' } },
    links: { self: { href: '/journeys/J-014/instances/i1' } },
  };
  const html = stepSection(rep, { locale: 'en', etag: '"v1"' });
  assert.match(html, /^<section id="journey" lang="en" data-journey="J-014" data-state="add-client" data-etag="&quot;v1&quot;" data-title="Who\?"/);
  assert.ok(html.includes(`data-actions="{&quot;save&quot;:&quot;/journeys/J-014/instances/i1/events/save&quot;}"`));
  assert.ok(html.includes('hx-trigger="ds-action"'));
  assert.ok(html.includes('hx-headers="{&quot;If-Match&quot;:&quot;\\&quot;v1\\&quot;&quot;}"'));
  assert.ok(html.includes('data-etag="&quot;v1&quot;"'));
  assert.ok(html.includes('<ds-form data-step heading="Who?"></ds-form>'));
});

test('engine field errors and locales are turned into the user\'s language', () => {
  assert.equal(fieldMessage('is required', 'sv'), 'Fyll i fältet.');
  assert.equal(fieldMessage('must be a date (YYYY-MM-DD)', 'en'), 'Enter a date.');
  assert.equal(fieldMessage('something new', 'sv-SE'), 'Värdet kan inte användas.');
  assert.equal(pickLocale('de-DE, sv-SE;q=0.8, en;q=0.5'), 'sv');
  assert.equal(pickLocale(undefined), 'en');
});

test('a QR code gets its value from the context, and a waiting step its timing', () => {
  const view: ViewNode = {
    component: 'Waiting@1',
    props: {
      title: 'Identifiera dig med BankID',
      message: 'Starta BankID-appen.',
      action: 'collect',
      interval: 2,
      cancel: { component: 'Button', props: { label: 'Avbryt', action: 'cancel' } },
    },
    children: [{ component: 'QrCode@1', props: { value: 'bankid.qr', label: 'QR-kod' } }],
  };
  const html = renderNode(view, ctx({ actions: new Set(['collect', 'cancel']), context: { bankid: { qr: 'bankid.abc.0.def' } } }));
  assert.equal(
    html,
    '<ds-waiting heading="Identifiera dig med BankID" message="Starta BankID-appen." action="collect" interval="2">' +
      '<ds-button slot="cancel" action="cancel">Avbryt</ds-button>' +
      '<ds-qr-code value="bankid.abc.0.def" label="QR-kod"></ds-qr-code></ds-waiting>',
  );
  const empty = renderNode({ component: 'QrCode', props: { value: 'bankid.qr', label: 'QR-kod' } }, ctx({ context: { bankid: { qr: null } } }));
  assert.equal(empty, '<ds-qr-code label="QR-kod"></ds-qr-code>');
});

test('a form with no fields shows both its actions', () => {
  const html = renderNode(
    {
      component: 'Form@3',
      props: {
        title: 'Choose',
        submit: { component: 'Button', props: { label: 'Another device', action: 'other-device', variant: 'primary' } },
        secondaryAction: { component: 'Button', props: { label: 'This device', action: 'this-device' } },
      },
    },
    ctx({ actions: new Set(['other-device', 'this-device']) }),
  );
  assert.ok(html.includes('<ds-button slot="secondary-action" action="this-device">This device</ds-button>'));
});
