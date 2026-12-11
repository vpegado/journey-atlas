// A design system of the tests' own, with acme-* elements, so the tests show that nothing in the
// renderer is tied to this repository's design system.
import type { DesignSystem, WebMapping } from '../src/index.ts';

export const MAPPING: WebMapping = {
  Button: {
    tag: 'acme-button',
    props: { label: { content: true }, action: { attribute: 'action', action: true }, variant: { attribute: 'variant' } },
  },
  Form: {
    tag: 'acme-form',
    props: { title: { attribute: 'heading' }, submit: { slot: 'submit' }, secondaryAction: { slot: 'secondary-action' } },
    children: true,
  },
  Waiting: {
    tag: 'acme-waiting',
    props: {
      title: { attribute: 'heading' },
      message: { attribute: 'message' },
      action: { attribute: 'action' },
      interval: { attribute: 'interval' },
      cancel: { slot: 'cancel' },
    },
    children: true,
  },
  QrCode: { tag: 'acme-qr-code', props: { value: { attribute: 'value', fromContext: true }, label: { attribute: 'label' } } },
  TextField: {
    tag: 'acme-text-field',
    props: { bind: { attribute: 'name' }, label: { attribute: 'label' }, required: { attribute: 'required' }, inputType: { attribute: 'input-type' } },
  },
  MoneyField: { tag: 'acme-money-field', props: { bind: { attribute: 'name' }, label: { attribute: 'label' } } },
  LineItems: { tag: 'acme-line-items', props: { bind: { attribute: 'name' }, label: { attribute: 'label' } } },
  ReviewAndConfirm: {
    tag: 'acme-review',
    props: { title: { attribute: 'heading' }, primaryAction: { slot: 'primary-action' }, secondaryAction: { slot: 'secondary-action' } },
    children: true,
  },
  SummaryList: { tag: 'acme-summary-list', props: {}, children: true },
  SummaryItem: {
    tag: 'acme-summary-item',
    props: {
      label: { attribute: 'label' },
      value: { content: true, fromContext: true },
      format: { renderer: 'How value is formatted.' },
      currency: { renderer: 'The currency for the currency format.' },
      action: { slot: 'action' },
    },
  },
  Notice: { tag: 'acme-notice', props: { tone: { attribute: 'tone' }, message: { content: true }, action: { slot: 'action' } } },
};

export const DESIGN_SYSTEM: DesignSystem = {
  mapping: MAPPING,
  actionEvent: 'acme-action',
  assets: { 'acme.css': new URL('./fixture.ts', import.meta.url).pathname },
  stylesheets: ['acme.css'],
  scripts: ['https://cdn.example.com/acme.js', { src: 'legacy.js', module: false }],
};
