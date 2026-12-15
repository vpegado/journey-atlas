// The Journey Atlas design system for the web. Importing this module defines every element.
import { DsArticle } from './components/article.ts';
import { DsButton } from './components/button.ts';
import { DsConfirmation } from './components/confirmation.ts';
import { DsDateField } from './components/date-field.ts';
import { DsForm } from './components/form.ts';
import { DsItemList } from './components/item-list.ts';
import { DsLineItems } from './components/line-items.ts';
import { DsMoneyField } from './components/money-field.ts';
import { DsNavItem, DsNavList } from './components/nav-list.ts';
import { DsNotice } from './components/notice.ts';
import { DsQrCode } from './components/qr-code.ts';
import { DsReviewAndConfirm } from './components/review-and-confirm.ts';
import { DsSplitView } from './components/split-view.ts';
import { DsSummaryItem, DsSummaryList } from './components/summary-list.ts';
import { DsTextField } from './components/text-field.ts';
import { DsWaiting } from './components/waiting.ts';

export const ELEMENTS: Record<string, CustomElementConstructor> = {
  'ds-article': DsArticle,
  'ds-button': DsButton,
  'ds-confirmation': DsConfirmation,
  'ds-date-field': DsDateField,
  'ds-form': DsForm,
  'ds-item-list': DsItemList,
  'ds-line-items': DsLineItems,
  'ds-money-field': DsMoneyField,
  'ds-nav-item': DsNavItem,
  'ds-nav-list': DsNavList,
  'ds-notice': DsNotice,
  'ds-qr-code': DsQrCode,
  'ds-review-and-confirm': DsReviewAndConfirm,
  'ds-split-view': DsSplitView,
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
    'ds-article': DsArticle;
    'ds-button': DsButton;
    'ds-confirmation': DsConfirmation;
    'ds-date-field': DsDateField;
    'ds-form': DsForm;
    'ds-item-list': DsItemList;
    'ds-line-items': DsLineItems;
    'ds-money-field': DsMoneyField;
    'ds-nav-item': DsNavItem;
    'ds-nav-list': DsNavList;
    'ds-notice': DsNotice;
    'ds-qr-code': DsQrCode;
    'ds-review-and-confirm': DsReviewAndConfirm;
    'ds-split-view': DsSplitView;
    'ds-summary-item': DsSummaryItem;
    'ds-summary-list': DsSummaryList;
    'ds-text-field': DsTextField;
    'ds-waiting': DsWaiting;
  }
}

export {
  DsArticle,
  DsButton,
  DsConfirmation,
  DsDateField,
  DsForm,
  DsItemList,
  DsLineItems,
  DsMoneyField,
  DsNavItem,
  DsNavList,
  DsNotice,
  DsQrCode,
  DsReviewAndConfirm,
  DsSplitView,
  DsSummaryItem,
  DsSummaryList,
  DsTextField,
  DsWaiting,
};
export { DsField, DsStep } from './components/base.ts';
export type { ActionDetail } from './components/base.ts';
export type { ListItem } from './components/item-list.ts';
export type { Line } from './components/line-items.ts';
export { parseAmount } from './components/money-field.ts';
export { WEB_MAPPING } from './mapping.ts';
export type { ComponentMapping, PropMapping } from './mapping.ts';
