import { css, LitElement } from 'lit';
import type { CSSResult, PropertyValues } from 'lit';

/** Styles every component shares: type, color and the focus ring, all from tokens. */
export const baseStyles: CSSResult = css`
  :host {
    font-family: var(--ds-font-family-sans, system-ui, sans-serif);
    font-size: var(--ds-font-size-md, 1rem);
    line-height: var(--ds-font-line-height-normal, 1.5);
    color: var(--ds-color-text, #15181e);
    box-sizing: border-box;
  }
  :host([hidden]) {
    display: none !important;
  }
  *,
  *::before,
  *::after {
    box-sizing: inherit;
  }
  :focus-visible {
    outline: var(--ds-focus-width, 3px) solid var(--ds-color-focus, #2c57cc);
    outline-offset: var(--ds-focus-offset, 2px);
  }
  .heading {
    margin: 0;
    font-size: var(--ds-font-size-xl, 1.625rem);
    font-weight: var(--ds-font-weight-bold, 650);
    line-height: var(--ds-font-line-height-tight, 1.25);
    outline: none;
  }
  .description {
    margin: var(--ds-space-2, 0.5rem) 0 0;
    color: var(--ds-color-text-muted, #525a68);
  }
`;

/** Detail of the `ds-action` event a button fires. A surrounding `ds-form` adds the field values. */
export interface ActionDetail {
  action: string;
  values?: Record<string, unknown>;
  /** True when a component fired the action on its own, such as ds-waiting checking again. */
  auto?: boolean;
}

declare global {
  interface HTMLElementEventMap {
    'ds-action': CustomEvent<ActionDetail>;
  }
  interface DocumentEventMap {
    'ds-action': CustomEvent<ActionDetail>;
  }
}

/**
 * A step-level component: its heading takes focus after the step is shown, so screen readers
 * announce the new step.
 */
export abstract class DsStep extends LitElement {
  focusHeading(): void {
    this.renderRoot.querySelector<HTMLElement>('[data-heading]')?.focus();
  }
}

/** Shared styles for labelled form fields. */
export const fieldStyles: CSSResult = css`
  :host {
    display: block;
    margin-block: var(--ds-space-4, 1rem);
  }
  label,
  .label {
    display: block;
    font-weight: var(--ds-font-weight-medium, 500);
    margin-bottom: var(--ds-space-1, 0.25rem);
  }
  .required {
    color: var(--ds-color-critical, #b3261e);
    margin-inline-start: var(--ds-space-1, 0.25rem);
  }
  .hint {
    display: block;
    color: var(--ds-color-text-muted, #525a68);
    font-size: var(--ds-font-size-sm, 0.875rem);
    margin-bottom: var(--ds-space-2, 0.5rem);
  }
  .error {
    display: block;
    color: var(--ds-color-critical, #b3261e);
    font-size: var(--ds-font-size-sm, 0.875rem);
    font-weight: var(--ds-font-weight-medium, 500);
    margin-top: var(--ds-space-1, 0.25rem);
  }
  input,
  textarea {
    font: inherit;
    color: inherit;
    width: 100%;
    min-height: var(--ds-control-height, 2.75rem);
    padding: 0 var(--ds-space-3, 0.75rem);
    background: var(--ds-color-surface-raised, #fff);
    border: var(--ds-border-width, 1px) solid var(--ds-color-border-strong, #7b8494);
    border-radius: var(--ds-radius-md, 8px);
    transition: border-color var(--ds-motion-duration, 120ms);
  }
  input:hover,
  textarea:hover {
    border-color: var(--ds-color-text, #15181e);
  }
  input:focus-visible,
  textarea:focus-visible {
    outline: var(--ds-focus-width, 3px) solid var(--ds-color-focus, #2c57cc);
    outline-offset: 0;
    border-color: var(--ds-color-focus, #2c57cc);
  }
  :host([data-invalid]) input[aria-invalid='true'],
  :host([data-invalid]) textarea[aria-invalid='true'] {
    border-color: var(--ds-color-critical, #b3261e);
    border-width: 2px;
  }
`;

let nextId = 0;
export const uniqueId = (prefix: string): string => `${prefix}-${++nextId}`;

/**
 * A labelled input that takes part in native forms. Subclasses render the control and read its
 * value; validity comes from the native inputs inside, so browsers localize the messages.
 * The `error` attribute shows a message from the server, such as a 422 field error.
 */
export abstract class DsField<V> extends LitElement {
  static formAssociated = true;

  static override properties = {
    name: { type: String, reflect: true },
    label: { type: String },
    hint: { type: String },
    required: { type: Boolean, reflect: true },
    disabled: { type: Boolean, reflect: true },
    error: { type: String, reflect: true },
    initialValue: { type: String, attribute: 'value' },
    shownError: { state: true },
  };

  declare name: string;
  declare label: string;
  declare hint: string;
  declare required: boolean;
  declare disabled: boolean;
  declare error: string;
  /** The `value` attribute: a value to start from, such as one the user entered before. */
  declare initialValue: string | null;
  protected declare shownError: string;

  protected readonly internals: ElementInternals;
  protected readonly fieldId = uniqueId('ds-field');

  constructor() {
    super();
    this.name = '';
    this.label = '';
    this.hint = '';
    this.required = false;
    this.disabled = false;
    this.error = '';
    this.initialValue = null;
    this.shownError = '';
    this.internals = this.attachInternals();
  }

  /** The typed value, as sent in an event body: null when empty. */
  abstract get value(): V | null;
  abstract set value(value: V | null);

  /** Reads the `value` attribute: the same text a native form would submit. */
  protected abstract parseValue(text: string): V | null;

  /** The value as a native form submits it. */
  protected abstract formValue(): string | null;

  /** The native inputs whose validity this field reports, first one first. */
  protected abstract controls(): (HTMLInputElement | HTMLTextAreaElement)[];

  get form(): HTMLFormElement | null {
    return this.internals.form;
  }

  get validity(): ValidityState {
    return this.internals.validity;
  }

  get validationMessage(): string {
    return this.internals.validationMessage;
  }

  checkValidity(): boolean {
    this.syncValidity();
    return this.internals.checkValidity();
  }

  /** Shows the first problem and moves focus to it. */
  reportValidity(): boolean {
    const valid = this.checkValidity();
    if (!valid) {
      const invalid = this.controls().find((c) => !c.checkValidity());
      this.shownError = invalid?.validationMessage || this.internals.validationMessage;
      invalid?.focus();
    }
    return valid;
  }

  override focus(options?: FocusOptions): void {
    this.controls()[0]?.focus(options);
  }

  protected syncValidity(): void {
    const invalid = this.controls().find((c) => !c.checkValidity());
    if (invalid) this.internals.setValidity(invalid.validity, invalid.validationMessage || 'Invalid value', invalid);
    else this.internals.setValidity({});
  }

  /** Call after the user changes the value. */
  protected changed(): void {
    this.internals.setFormValue(this.formValue());
    this.syncValidity();
    if (this.shownError && this.checkValidity()) this.shownError = '';
    this.dispatchEvent(new Event('change', { bubbles: true }));
  }

  protected override willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    if (changed.has('initialValue') && this.initialValue !== null) this.value = this.parseValue(this.initialValue);
  }

  protected override updated(changed: PropertyValues): void {
    super.updated(changed);
    this.internals.setFormValue(this.formValue());
    this.syncValidity();
    this.toggleAttribute('data-invalid', Boolean(this.error || this.shownError));
  }

  /** The message under the field: the server's error first, then a client-side one. */
  protected get message(): string {
    return this.error || this.shownError;
  }

  protected get describedBy(): string {
    return [this.hint && `${this.fieldId}-hint`, this.message && `${this.fieldId}-error`].filter(Boolean).join(' ');
  }

  formResetCallback(): void {
    this.value = null;
    this.shownError = '';
  }
}
