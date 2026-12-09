// The Journey Atlas design system for the web. Importing this module defines every element.
import { DsButton } from './components/button.ts';
import { DsConfirmation } from './components/confirmation.ts';
import { DsDateField } from './components/date-field.ts';
import { DsForm } from './components/form.ts';
import { DsLineItems } from './components/line-items.ts';
import { DsMoneyField } from './components/money-field.ts';
import { DsNotice } from './components/notice.ts';
import { DsQrCode } from './components/qr-code.ts';
import { DsReviewAndConfirm } from './components/review-and-confirm.ts';
import { DsSummaryItem, DsSummaryList } from './components/summary-list.ts';
import { DsTextField } from './components/text-field.ts';
import { DsWaiting } from './components/waiting.ts';

export const ELEMENTS: Record<string, CustomElementConstructor> = {
  'ds-button': DsButton,
  'ds-confirmation': DsConfirmation,
  'ds-date-field': DsDateField,
  'ds-form': DsForm,
  'ds-line-items': DsLineItems,
  'ds-money-field': DsMoneyField,
  'ds-notice': DsNotice,
  'ds-qr-code': DsQrCode,
  'ds-review-and-confirm': DsReviewAndConfirm,
  'ds-summary-item': DsSummaryItem,
  'ds-summary-list': DsSummaryList,
  'ds-text-field': DsTextField,
  'ds-waiting': DsWaiting,
};

for (const [tag, ctor] of Object.entries(ELEMENTS)) {
  if (!customElements.get(tag)) customElements.define(tag, ctor);
}

declare global {
  interface HTMLElementTagNameMap {
    'ds-button': DsButton;
    'ds-confirmation': DsConfirmation;
    'ds-date-field': DsDateField;
    'ds-form': DsForm;
    'ds-line-items': DsLineItems;
    'ds-money-field': DsMoneyField;
    'ds-notice': DsNotice;
    'ds-qr-code': DsQrCode;
    'ds-review-and-confirm': DsReviewAndConfirm;
    'ds-summary-item': DsSummaryItem;
    'ds-summary-list': DsSummaryList;
    'ds-text-field': DsTextField;
    'ds-waiting': DsWaiting;
  }
}

export {
  DsButton,
  DsConfirmation,
  DsDateField,
  DsForm,
  DsLineItems,
  DsMoneyField,
  DsNotice,
  DsQrCode,
  DsReviewAndConfirm,
  DsSummaryItem,
  DsSummaryList,
  DsTextField,
  DsWaiting,
};
export { DsField, DsStep } from './components/base.ts';
export type { ActionDetail } from './components/base.ts';
export type { Line } from './components/line-items.ts';
export { parseAmount } from './components/money-field.ts';
export { WEB_MAPPING } from './mapping.ts';
export type { ComponentMapping, PropMapping } from './mapping.ts';
