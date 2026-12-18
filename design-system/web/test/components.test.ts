import './setup.ts';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { ActionDetail, DsForm, DsLineItems, DsMoneyField, DsNotice, DsQrCode, DsTextField, DsWaiting } from '../src/index.ts';
import { parseAmount } from '../src/index.ts';
import { cleanup, mount } from './setup.ts';

afterEach(cleanup);

const shadow = (el: Element) => el.shadowRoot!;

/** Types into an input inside a component, as a user would. */
async function type(field: Element, text: string, index = 0): Promise<void> {
  const input = shadow(field).querySelectorAll('input')[index]!;
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await (field as unknown as { updateComplete: Promise<unknown> }).updateComplete;
}

function actions(): CustomEvent<ActionDetail>[] {
  const seen: CustomEvent<ActionDetail>[] = [];
  document.addEventListener('ds-action', (e) => seen.push(e));
  return seen;
}

test('a button fires ds-action with its action', async () => {
  const seen = actions();
  const button = await mount('<ds-button action="send" variant="primary">Send invoice</ds-button>');
  shadow(button).querySelector('button')!.click();
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.detail.action, 'send');
  assert.equal(button.getAttribute('variant'), 'primary');
});

test('a disabled button fires nothing', async () => {
  const seen = actions();
  const button = await mount('<ds-button action="send" disabled>Send</ds-button>');
  shadow(button).querySelector('button')!.click();
  assert.equal(seen.length, 0);
});

const FORM = `
  <ds-form heading="Who is the invoice for?">
    <ds-text-field name="client.name" label="Client name" required></ds-text-field>
    <ds-text-field name="client.email" label="Client email" input-type="email"></ds-text-field>
    <ds-button slot="submit" action="save" variant="primary">Save</ds-button>
  </ds-form>`;

test('a form renders its heading, fields and submit slot', async () => {
  const form = await mount<DsForm>(FORM);
  assert.equal(shadow(form).querySelector('h1')!.textContent, 'Who is the invoice for?');
  const name = form.querySelector('ds-text-field')!;
  const input = shadow(name).querySelector('input')!;
  assert.equal(shadow(name).querySelector('label')!.getAttribute('for'), input.id);
  assert.ok(input.required);
  assert.equal(shadow(form.querySelectorAll('ds-text-field')[1]!).querySelector('input')!.type, 'email');
});

test('a form stops its submit action while a required field is empty', async () => {
  const seen = actions();
  const form = await mount<DsForm>(FORM);
  shadow(form.querySelector('ds-button')!).querySelector('button')!.click();
  assert.equal(seen.length, 0);
  const name = form.querySelector('ds-text-field')!;
  await name.updateComplete;
  assert.ok(name.hasAttribute('data-invalid'));
  assert.ok(shadow(name).querySelector('.error'));
  assert.equal(shadow(name).querySelector('input')!.getAttribute('aria-invalid'), 'true');
});

test('a form adds typed values to the submit action', async () => {
  const seen = actions();
  const form = await mount<DsForm>(FORM);
  const [name, email] = form.querySelectorAll('ds-text-field');
  await type(name!, 'Acme AB');
  await type(email!, 'billing@acme.example');
  shadow(form.querySelector('ds-button')!).querySelector('button')!.click();
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0]!.detail, { action: 'save', values: { 'client.name': 'Acme AB', 'client.email': 'billing@acme.example' } });
  assert.ok(!name!.hasAttribute('data-invalid'));
});

test('a form leaves out empty optional fields', async () => {
  const seen = actions();
  const form = await mount<DsForm>(FORM);
  await type(form.querySelector('ds-text-field')!, 'Acme AB');
  shadow(form.querySelector('ds-button')!).querySelector('button')!.click();
  assert.deepEqual(seen[0]!.detail.values, { 'client.name': 'Acme AB' });
});

test('a server error shows on its field', async () => {
  const field = await mount<DsTextField>('<ds-text-field name="client.email" label="Email" error="Not a valid email"></ds-text-field>');
  assert.equal(shadow(field).querySelector('.error')!.textContent, 'Not a valid email');
  assert.equal(shadow(field).querySelector('input')!.getAttribute('aria-describedby'), shadow(field).querySelector('.error')!.id);
});

test('amounts parse with spaces and either decimal mark', () => {
  assert.equal(parseAmount('12 500'), 12500);
  assert.equal(parseAmount('12500.5'), 12500.5);
  assert.equal(parseAmount('12 500,50'), 12500.5);
  assert.equal(parseAmount('-3'), -3);
  for (const bad of ['', 'abc', '1.234', '12,5,0', '1e3']) assert.equal(parseAmount(bad), null, bad);
});

test('a money field gives a number and shows its currency', async () => {
  const field = await mount<DsMoneyField>('<ds-money-field name="invoice.amount" label="Total" currency="SEK"></ds-money-field>');
  assert.equal(shadow(field).querySelector('.currency')!.textContent, 'SEK');
  await type(field, '12 500');
  assert.equal(field.value, 12500);
  await type(field, 'twelve');
  assert.equal(field.value, null);
  field.value = 99.5;
  await field.updateComplete;
  assert.equal(shadow(field).querySelector('input')!.value, '99.5');
});

test('a date field gives an ISO date', async () => {
  const field = await mount<HTMLElementTagNameMap['ds-date-field']>('<ds-date-field name="invoice.dueDate" label="Due"></ds-date-field>');
  assert.equal(shadow(field).querySelector('input')!.type, 'date');
  assert.equal(field.value, null);
  await type(field, '2026-12-31');
  assert.equal(field.value, '2026-12-31');
});

test('line items: add, edit, remove, and the typed value', async () => {
  const items = await mount<DsLineItems>(
    '<ds-line-items name="invoice.lines" label="Lines" currency="SEK" add-label="Lägg till rad" remove-label="Ta bort"></ds-line-items>',
  );
  assert.equal(items.value, null);
  assert.equal(shadow(items).querySelectorAll('li').length, 1);
  assert.match(shadow(items).querySelector('.add')!.textContent!, /Lägg till rad/);
  await type(items, 'Design work', 0);
  await type(items, '12 500', 1);
  assert.deepEqual(items.value, [{ description: 'Design work', amount: 12500 }]);

  await items.addRow();
  assert.equal(shadow(items).querySelectorAll('li').length, 2);
  // A half-filled row is invalid until both fields are set.
  await type(items, 'Hosting', 2);
  assert.equal(items.checkValidity(), false);
  await type(items, '300', 3);
  assert.equal(items.checkValidity(), true);
  assert.deepEqual(items.value, [
    { description: 'Design work', amount: 12500 },
    { description: 'Hosting', amount: 300 },
  ]);

  const remove = shadow(items).querySelectorAll<HTMLButtonElement>('button.remove');
  assert.equal(remove[0]!.getAttribute('aria-label'), 'Ta bort 1');
  remove[0]!.click();
  await items.updateComplete;
  assert.deepEqual(items.value, [{ description: 'Hosting', amount: 300 }]);
  assert.equal(shadow(items).querySelectorAll('button.remove').length, 0);
});

test('required line items need a complete first line', async () => {
  const items = await mount<DsLineItems>('<ds-line-items name="invoice.lines" label="Lines" required></ds-line-items>');
  assert.equal(items.checkValidity(), false);
  items.value = [{ description: 'Design', amount: 100 }];
  await items.updateComplete;
  assert.equal(items.checkValidity(), true);
});

test('review and confirm puts its actions in named slots', async () => {
  const review = await mount(`
    <ds-review-and-confirm heading="Check your invoice">
      <ds-summary-list>
        <ds-summary-item label="Client">Acme AB</ds-summary-item>
        <ds-summary-item label="Amount">12 500 kr</ds-summary-item>
      </ds-summary-list>
      <ds-button slot="primary-action" action="send" variant="primary">Send invoice</ds-button>
      <ds-button slot="secondary-action" action="edit">Edit</ds-button>
    </ds-review-and-confirm>`);
  assert.equal(shadow(review).querySelector('h1')!.textContent, 'Check your invoice');
  const list = review.querySelector('ds-summary-list')!;
  assert.equal(list.getAttribute('role'), 'list');
  const item = review.querySelector('ds-summary-item')!;
  assert.equal(item.getAttribute('role'), 'listitem');
  assert.equal(shadow(item).querySelector('.label')!.textContent, 'Client');
  const slots = [...shadow(review).querySelectorAll('.actions slot')].map((s) => s.getAttribute('name'));
  assert.deepEqual(slots, ['secondary-action', 'primary-action']);
});

test('notices announce by tone', async () => {
  const critical = await mount<DsNotice>('<ds-notice tone="critical">We could not send the invoice.</ds-notice>');
  assert.equal(shadow(critical).querySelector('.message')!.getAttribute('role'), 'alert');
  cleanup();
  const info = await mount<DsNotice>('<ds-notice>Saved</ds-notice>');
  assert.equal(info.tone, 'info');
  assert.equal(shadow(info).querySelector('.message')!.getAttribute('role'), 'status');
});

test('step headings take focus for screen readers', async () => {
  for (const markup of [
    '<ds-form heading="Step"></ds-form>',
    '<ds-review-and-confirm heading="Step"></ds-review-and-confirm>',
    '<ds-notice tone="critical">Failed</ds-notice>',
    '<ds-confirmation>Invoice sent</ds-confirmation>',
  ]) {
    const step = await mount<HTMLElement & { focusHeading(): void }>(markup);
    step.focusHeading();
    const heading = shadow(step).querySelector('[data-heading]')!;
    assert.equal(heading.getAttribute('tabindex'), '-1');
    assert.equal(shadow(step).activeElement, heading, markup);
    cleanup();
  }
});

test('fields start from their value attribute', async () => {
  const form = await mount<DsForm>(`
    <ds-form heading="Edit">
      <ds-text-field name="client.name" label="Name" value="Acme AB"></ds-text-field>
      <ds-money-field name="invoice.amount" label="Amount" value="12500"></ds-money-field>
      <ds-date-field name="invoice.dueDate" label="Due" value="2026-12-31"></ds-date-field>
      <ds-line-items name="invoice.lines" label="Lines" value='[{"description":"Design","amount":100}]'></ds-line-items>
    </ds-form>`);
  assert.deepEqual(form.values(), {
    'client.name': 'Acme AB',
    'invoice.amount': 12500,
    'invoice.dueDate': '2026-12-31',
    'invoice.lines': [{ description: 'Design', amount: 100 }],
  });
  assert.equal(shadow(form.querySelector('ds-text-field')!).querySelector('input')!.value, 'Acme AB');
  assert.equal(shadow(form.querySelector('ds-line-items')!).querySelectorAll('li').length, 1);
});

test('a form\'s secondary action skips the field check and sends no values', async () => {
  const seen = actions();
  const form = await mount<DsForm>(`
    <ds-form heading="Choose">
      <ds-text-field name="client.name" label="Name" required></ds-text-field>
      <ds-button slot="submit" action="save">Save</ds-button>
      <ds-button slot="secondary-action" action="back">Back</ds-button>
    </ds-form>`);
  assert.ok(shadow(form).querySelector('slot[name="secondary-action"]'));
  shadow(form.querySelector('[action="back"]')!).querySelector('button')!.click();
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0]!.detail, { action: 'back' });
});

test('a form with no fields still completes', async () => {
  const seen = actions();
  const form = await mount<DsForm>(`
    <ds-form heading="Identify yourself">
      <ds-button slot="submit" action="other-device">Another device</ds-button>
    </ds-form>`);
  shadow(form.querySelector('ds-button')!).querySelector('button')!.click();
  assert.deepEqual(seen[0]!.detail, { action: 'other-device', values: {} });
});

test('waiting shows its status and fires its action on its own every interval', async () => {
  const seen = actions();
  const waiting = await mount<DsWaiting>(`
    <ds-waiting heading="Identify yourself" message="Start your BankID app." action="collect" interval="0.05">
      <ds-button slot="cancel" action="cancel">Cancel</ds-button>
    </ds-waiting>`);
  const status = shadow(waiting).querySelector('[role="status"]')!;
  assert.equal(status.textContent, 'Start your BankID app.');
  assert.equal(shadow(waiting).querySelector('h1')!.textContent, 'Identify yourself');
  assert.equal(seen.length, 0);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0]!.detail, { action: 'collect', auto: true });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(seen.length, 2, 'fires again each interval');

  // A new message, as when the step is updated in place, keeps the timer going.
  waiting.message = 'Enter your security code.';
  await waiting.updateComplete;
  assert.equal(status.textContent, 'Enter your security code.');

  shadow(waiting.querySelector('ds-button')!).querySelector('button')!.click();
  assert.deepEqual(seen.at(-1)!.detail, { action: 'cancel' });
});

test('waiting stops when it leaves the page', async () => {
  const seen = actions();
  const waiting = await mount<DsWaiting>(`<ds-waiting heading="Wait" message="…" action="collect" interval="0.05"></ds-waiting>`);
  waiting.remove();
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(seen.length, 0);
});

test('a QR code draws its value as an SVG with a label', async () => {
  const qr = await mount<DsQrCode>(`<ds-qr-code value="bankid.67df3917-fa0d-44e5-b327-edcc928297f8.0.dc69358e712458a66a7525beef148ae8526b1c71610eff2c16cdffb4cdac9bf8" label="QR code for Mobile BankID"></ds-qr-code>`);
  const svg = shadow(qr).querySelector('svg')!;
  assert.equal(svg.getAttribute('role'), 'img');
  assert.equal(svg.getAttribute('aria-label'), 'QR code for Mobile BankID');
  const modules = qr.modules();
  assert.ok(modules.length >= 21 && modules.length % 4 === 1, `a QR code is 17 + 4n modules wide, not ${modules.length}`);
  assert.equal(svg.getAttribute('viewBox'), `0 0 ${modules.length + 8} ${modules.length + 8}`);
  // The finder pattern: the top-left 7×7 square has a dark border.
  assert.ok(modules[0]!.slice(0, 7).every(Boolean) && modules[6]!.slice(0, 7).every(Boolean));
  const before = svg.querySelector('path')!.getAttribute('d');
  qr.value = 'bankid.67df3917-fa0d-44e5-b327-edcc928297f8.2.0000';
  await qr.updateComplete;
  assert.notEqual(shadow(qr).querySelector('path')!.getAttribute('d'), before);
});

test('a QR code without a value shows a labelled placeholder', async () => {
  const qr = await mount<DsQrCode>(`<ds-qr-code label="QR code"></ds-qr-code>`);
  assert.ok(!shadow(qr).querySelector('svg'));
  assert.equal(shadow(qr).querySelector('[role="img"]')!.getAttribute('aria-label'), 'QR code');
});

test('a nav list marks the current item and sends a chosen item\'s value', async () => {
  const seen = actions();
  const list = await mount(`<ds-nav-list name="mail.folder" value="sent" label="Folders" action="folder">
    <ds-nav-item value="inbox" count="3">Inbox</ds-nav-item>
    <ds-nav-item value="sent" count="0">Sent</ds-nav-item>
  </ds-nav-list>`);
  const [inbox, sent] = [...list.querySelectorAll('ds-nav-item')];
  await (inbox as unknown as { updateComplete: Promise<unknown> }).updateComplete;
  assert.equal(shadow(list).querySelector('nav')!.getAttribute('aria-label'), 'Folders');
  assert.equal(shadow(sent!).querySelector('button')!.getAttribute('aria-current'), 'page');
  assert.equal(shadow(inbox!).querySelector('button')!.getAttribute('aria-current'), 'false');
  // A count shows when above 0.
  assert.equal(shadow(inbox!).querySelector('.count')!.textContent, '3');
  assert.equal(shadow(sent!).querySelector('.count'), null);
  shadow(inbox!).querySelector('button')!.click();
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0]!.detail, { action: 'folder', values: { 'mail.folder': 'inbox' } });
});

test('an item list shows its items and sends the opened item\'s id', async () => {
  const seen = actions();
  const items = [
    { id: 'm-1', title: 'Ada', subtitle: 'Lunch?', text: 'Are you free on Friday?', date: '2026-12-14', unread: true },
    { id: 'm-2', title: 'Bo', subtitle: 'Invoice', date: '2026-12-01' },
    { title: 'no id, left out' },
  ];
  const list = await mount(`<ds-item-list lang="en" name="mail.open" value="m-2" label="Messages" action="open"
    items='${JSON.stringify(items)}'></ds-item-list>`);
  const buttons = [...shadow(list).querySelectorAll('button')];
  assert.equal(buttons.length, 2);
  assert.equal(shadow(list).querySelector('ul')!.getAttribute('aria-label'), 'Messages');
  // Unread items are bold and say so to screen readers; the one last opened is marked.
  assert.ok(buttons[0]!.classList.contains('unread'));
  assert.match(buttons[0]!.textContent!, /Unread: Ada/);
  assert.equal(buttons[1]!.getAttribute('aria-current'), 'true');
  assert.match(buttons[0]!.querySelector('.date')!.textContent!, /Dec 14, 2026/);
  buttons[1]!.click();
  assert.deepEqual(seen[0]!.detail, { action: 'open', values: { 'mail.open': 'm-2' } });
});

test('an empty item list shows its empty text', async () => {
  const list = await mount('<ds-item-list label="Messages" action="open" empty="No messages" items="[]"></ds-item-list>');
  assert.equal(shadow(list).querySelector('.empty')!.textContent, 'No messages');
  const broken = await mount('<ds-item-list label="Messages" action="open" empty="No messages" items="not json"></ds-item-list>');
  assert.equal(shadow(broken).querySelector('.empty')!.textContent, 'No messages');
});

test('an article shows its heading, byline, date and text, with buttons below', async () => {
  const article = await mount(`<ds-article lang="sv" heading="Lunch?" byline="Ada Lind" date="2026-12-14"
    body="Hej!&#10;&#10;Är du ledig på fredag?"><ds-button action="back">Tillbaka</ds-button></ds-article>`);
  const root = shadow(article);
  assert.equal(root.querySelector('h2')!.textContent, 'Lunch?');
  assert.equal(root.querySelector('.byline')!.textContent, 'Ada Lind');
  assert.equal(root.querySelector('time')!.getAttribute('datetime'), '2026-12-14');
  assert.match(root.querySelector('time')!.textContent!, /14 dec\.? 2026/);
  assert.equal(root.querySelector('.body')!.textContent, 'Hej!\n\nÄr du ledig på fredag?');
  assert.ok(root.querySelector('.actions slot'));
});

test('a split view puts its heading first and its sidebar beside the main area', async () => {
  const view = await mount(`<ds-split-view heading="Mail">
    <ds-nav-list slot="sidebar" label="Folders" action="folder"><ds-nav-item value="inbox">Inbox</ds-nav-item></ds-nav-list>
    <ds-item-list label="Messages" action="open" items="[]"></ds-item-list>
  </ds-split-view>`);
  const root = shadow(view);
  assert.equal(root.querySelector('h1[data-heading]')!.textContent, 'Mail');
  assert.ok(root.querySelector('.sidebar slot[name="sidebar"]'));
  assert.ok(root.querySelector('.main slot:not([name])'));
});

test('a split view puts its sidebar footer below the sidebar, after the main area in the page', async () => {
  const view = await mount(`<ds-split-view heading="Mail">
    <ds-nav-list slot="sidebar" label="Folders" action="folder"><ds-nav-item value="inbox">Inbox</ds-nav-item></ds-nav-list>
    <ds-item-list label="Messages" action="open" items="[]"></ds-item-list>
    <ds-button slot="sidebar-footer" action="sign-out">Sign out</ds-button>
  </ds-split-view>`);
  const root = shadow(view);
  const footer = root.querySelector<HTMLElement>('.footer')!;
  assert.ok(footer.querySelector('slot[name="sidebar-footer"]'));
  // After the main area, so it is read and tabbed to last; the grid puts it under the sidebar.
  assert.deepEqual([...root.querySelector('.layout')!.children].map((c) => c.className), ['sidebar', 'main', 'footer']);
  footer.querySelector('slot')!.dispatchEvent(new Event('slotchange'));
  await (view as unknown as { updateComplete: Promise<unknown> }).updateComplete;
  assert.equal(footer.hidden, false);
});

test('a split view puts its sidebar action above the sidebar, and a form inside it has an h2', async () => {
  const view = await mount(`<ds-split-view heading="Mail" data-step>
    <ds-button slot="sidebar-action" action="compose">Compose</ds-button>
    <ds-nav-list slot="sidebar" label="Folders" action="folder"><ds-nav-item value="inbox">Inbox</ds-nav-item></ds-nav-list>
    <ds-form heading="New message"><ds-text-field name="mail.draft.body" label="Message" multiline value="Hi Ada,&#10;&#10;See you."></ds-text-field></ds-form>
  </ds-split-view>`);
  const slots = [...shadow(view).querySelectorAll('.sidebar slot')].map((s) => s.getAttribute('name'));
  assert.deepEqual(slots, ['sidebar-action', 'sidebar']);
  // Without a footer button, the footer takes no space.
  assert.equal(shadow(view).querySelector<HTMLElement>('.footer')!.hidden, true);
  const form = view.querySelector<DsForm>('ds-form')!;
  await form.updateComplete;
  assert.equal(shadow(form).querySelector('h2[data-heading]')!.textContent, 'New message');
  assert.equal(shadow(form).querySelector('h1'), null);
  // A multiline text field is a text area, and keeps its line breaks.
  const field = shadow(form.querySelector('ds-text-field')!);
  assert.equal(field.querySelector('input'), null);
  assert.equal(field.querySelector('textarea')!.value, 'Hi Ada,\n\nSee you.');
  assert.deepEqual(form.values(), { 'mail.draft.body': 'Hi Ada,\n\nSee you.' });
});
