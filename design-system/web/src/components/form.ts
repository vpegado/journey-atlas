import { css, html } from 'lit';
import type { TemplateResult } from 'lit';
import { baseStyles, DsField, DsStep } from './base.ts';
import type { ActionDetail } from './base.ts';

/**
 * Form: a step that collects input. Fields go in the default slot, the button that completes the
 * step in the `submit` slot, and another way out, such as Back, in `secondary-action`. When the
 * submit button fires `ds-action`, the form checks the fields first: if one is invalid, the event
 * stops here and focus moves to the problem. Otherwise it adds every field's typed value to the
 * event as `values`, keyed by field name. Other actions pass through without values, so leaving
 * the step never saves half-filled fields.
 */
export class DsForm extends DsStep {
  static override properties = {
    heading: { type: String },
    description: { type: String },
  };

  static override styles = [
    baseStyles,
    css`
      :host {
        display: block;
        max-width: var(--ds-content-width, 36rem);
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        gap: var(--ds-space-3, 0.75rem);
        margin-top: var(--ds-space-5, 1.5rem);
      }
      .fields {
        margin-top: var(--ds-space-5, 1.5rem);
      }
    `,
  ];

  declare heading: string;
  declare description: string;

  constructor() {
    super();
    this.heading = '';
    this.description = '';
    this.addEventListener('ds-action', (e) => this.onAction(e));
  }

  /** Whether the form sits inside another step, such as a SplitView's main area: its heading is then an h2. */
  private nested(): boolean {
    return this.parentElement?.closest('[data-step]') != null;
  }

  /** The fields in this form, in document order. */
  fields(): DsField<unknown>[] {
    return [...this.querySelectorAll('*')].filter((el): el is DsField<unknown> => el instanceof DsField);
  }

  /** Every field's value by name, leaving out empty ones. */
  values(): Record<string, unknown> {
    const values: Record<string, unknown> = {};
    for (const field of this.fields()) {
      if (field.name && field.value !== null) values[field.name] = field.value;
    }
    return values;
  }

  /** Checks every field, shows the problems, and focuses the first. */
  reportValidity(): boolean {
    let firstInvalid: DsField<unknown> | undefined;
    for (const field of this.fields()) {
      if (!field.checkValidity()) firstInvalid ??= field;
    }
    if (!firstInvalid) return true;
    for (const field of this.fields()) if (!field.checkValidity()) field.reportValidity();
    firstInvalid.focus();
    return false;
  }

  private onAction(e: CustomEvent<ActionDetail>): void {
    const source = e.target as Element;
    if (source.slot !== 'submit') return;
    if (!this.reportValidity()) {
      e.stopPropagation();
      return;
    }
    e.detail.values = this.values();
  }

  override render(): TemplateResult {
    return html`
      ${this.nested()
        ? html`<h2 class="heading" data-heading tabindex="-1">${this.heading}</h2>`
        : html`<h1 class="heading" data-heading tabindex="-1">${this.heading}</h1>`}
      ${this.description ? html`<p class="description">${this.description}</p>` : ''}
      <div class="fields"><slot></slot></div>
      <div class="actions"><slot name="submit"></slot><slot name="secondary-action"></slot></div>
    `;
  }
}
