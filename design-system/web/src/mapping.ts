// How each component schema becomes web elements. The web renderer follows this map (it has the
// shape of the renderer's WebMapping), and the tests check it against the schemas and the
// elements, so the three cannot drift apart.

/** How one schema prop appears on the web. */
export type PropMapping =
  /**
   * An attribute on the element. With `fromContext`, the prop is a context path, and the attribute
   * gets the value found there. With `action`, the prop names an engine action: the renderer
   * leaves the element out when the engine does not offer it.
   */
  | { attribute: string; fromContext?: true; action?: true }
  /**
   * The element's text content, for the prop that is its main copy. With `fromContext`, the prop
   * is a context path, and the text is the value found there, formatted by `format`.
   */
  | { content: true; fromContext?: true }
  /** A nested component placed in a named slot. */
  | { slot: string }
  /** Data the renderer turns into child elements; see `note`. */
  | { renderer: string };

export interface ComponentMapping {
  tag: string;
  props: Record<string, PropMapping>;
  /** Whether the schema's children go in the element's default slot. */
  children?: boolean;
  /** The page width the component asks for as a step's root element, written as `data-layout`. */
  layout?: 'wide';
}

export const WEB_MAPPING: Record<string, ComponentMapping> = {
  Button: {
    tag: 'ds-button',
    props: { label: { content: true }, action: { attribute: 'action', action: true }, variant: { attribute: 'variant' } },
  },
  Form: {
    tag: 'ds-form',
    props: {
      title: { attribute: 'heading' },
      description: { attribute: 'description' },
      submit: { slot: 'submit' },
      secondaryAction: { slot: 'secondary-action' },
    },
    children: true,
  },
  Waiting: {
    tag: 'ds-waiting',
    props: {
      title: { attribute: 'heading' },
      message: { attribute: 'message' },
      action: { attribute: 'action' },
      interval: { attribute: 'interval' },
      cancel: { slot: 'cancel' },
    },
    children: true,
  },
  QrCode: {
    tag: 'ds-qr-code',
    props: { value: { attribute: 'value', fromContext: true }, label: { attribute: 'label' } },
  },
  TextField: {
    tag: 'ds-text-field',
    props: {
      bind: { attribute: 'name' },
      label: { attribute: 'label' },
      hint: { attribute: 'hint' },
      required: { attribute: 'required' },
      inputType: { attribute: 'input-type' },
      multiline: { attribute: 'multiline' },
    },
  },
  MoneyField: {
    tag: 'ds-money-field',
    props: {
      bind: { attribute: 'name' },
      label: { attribute: 'label' },
      required: { attribute: 'required' },
      currency: { attribute: 'currency' },
    },
  },
  DateField: {
    tag: 'ds-date-field',
    props: { bind: { attribute: 'name' }, label: { attribute: 'label' }, required: { attribute: 'required' } },
  },
  LineItems: {
    tag: 'ds-line-items',
    props: {
      bind: { attribute: 'name' },
      label: { attribute: 'label' },
      required: { attribute: 'required' },
      currency: { attribute: 'currency' },
      descriptionLabel: { attribute: 'description-label' },
      amountLabel: { attribute: 'amount-label' },
      addLabel: { attribute: 'add-label' },
      removeLabel: { attribute: 'remove-label' },
    },
  },
  ReviewAndConfirm: {
    tag: 'ds-review-and-confirm',
    props: {
      title: { attribute: 'heading' },
      description: { attribute: 'description' },
      primaryAction: { slot: 'primary-action' },
      secondaryAction: { slot: 'secondary-action' },
    },
    children: true,
  },
  SummaryList: {
    tag: 'ds-summary-list',
    props: {},
    children: true,
  },
  SummaryItem: {
    tag: 'ds-summary-item',
    props: {
      label: { attribute: 'label' },
      value: { content: true, fromContext: true },
      format: { renderer: 'text, number, currency or date, formatted for the step\'s locale.' },
      currency: { renderer: 'The currency code the currency format uses.' },
      action: { slot: 'action' },
    },
  },
  Notice: {
    tag: 'ds-notice',
    props: { tone: { attribute: 'tone' }, message: { content: true }, action: { slot: 'action' } },
  },
  Confirmation: {
    tag: 'ds-confirmation',
    props: { message: { content: true }, action: { slot: 'action' } },
  },
  SplitView: {
    tag: 'ds-split-view',
    props: { title: { attribute: 'heading' }, sidebar: { slot: 'sidebar' }, sidebarAction: { slot: 'sidebar-action' }, sidebarFooter: { slot: 'sidebar-footer' } },
    children: true,
    layout: 'wide',
  },
  NavList: {
    tag: 'ds-nav-list',
    props: { bind: { attribute: 'name' }, label: { attribute: 'label' }, action: { attribute: 'action', action: true } },
    children: true,
  },
  NavItem: {
    tag: 'ds-nav-item',
    props: { label: { content: true }, value: { attribute: 'value' }, count: { attribute: 'count', fromContext: true } },
  },
  ItemList: {
    tag: 'ds-item-list',
    props: {
      items: { attribute: 'items', fromContext: true },
      bind: { attribute: 'name' },
      label: { attribute: 'label' },
      action: { attribute: 'action', action: true },
      empty: { attribute: 'empty' },
    },
  },
  Article: {
    tag: 'ds-article',
    props: {
      title: { attribute: 'heading', fromContext: true },
      byline: { attribute: 'byline', fromContext: true },
      date: { attribute: 'date', fromContext: true },
      body: { attribute: 'body', fromContext: true },
    },
    children: true,
  },
};
