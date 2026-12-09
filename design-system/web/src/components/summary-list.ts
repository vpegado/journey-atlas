import { css, html, LitElement } from 'lit';
import type { TemplateResult } from 'lit';
import { baseStyles } from './base.ts';

/**
 * SummaryList: label and value pairs, such as the details of an invoice. Its items are
 * `ds-summary-item` elements, one per SummaryItem in the step.
 */
export class DsSummaryList extends LitElement {
  static override styles = [
    baseStyles,
    css`
      :host {
        display: block;
        border: var(--ds-border-width, 1px) solid var(--ds-color-border, #d3d8df);
        border-radius: var(--ds-radius-lg, 12px);
        background: var(--ds-color-surface, #f5f6f8);
        padding: 0 var(--ds-space-4, 1rem);
      }
      ::slotted(ds-summary-item:not(:last-child)) {
        border-bottom: var(--ds-border-width, 1px) solid var(--ds-color-border, #d3d8df);
      }
    `,
  ];

  override connectedCallback(): void {
    super.connectedCallback();
    if (!this.hasAttribute('role')) this.setAttribute('role', 'list');
  }

  override render(): TemplateResult {
    return html`<slot></slot>`;
  }
}

/**
 * One label and value in a SummaryList. The value is the element's content; a button in the
 * `action` slot offers a way to change it.
 */
export class DsSummaryItem extends LitElement {
  static override properties = {
    label: { type: String },
  };

  static override styles = [
    baseStyles,
    css`
      :host {
        display: grid;
        grid-template-columns: minmax(8rem, 1fr) 2fr auto;
        gap: var(--ds-space-3, 0.75rem);
        align-items: baseline;
        padding: var(--ds-space-3, 0.75rem) 0;
      }
      .action {
        justify-self: end;
      }
      .label {
        color: var(--ds-color-text-muted, #525a68);
      }
      .value {
        font-weight: var(--ds-font-weight-medium, 500);
        overflow-wrap: anywhere;
      }
      @media (max-width: 30rem) {
        :host {
          grid-template-columns: 1fr;
          gap: 0;
        }
        .action {
          justify-self: start;
          margin-top: var(--ds-space-2, 0.5rem);
        }
      }
    `,
  ];

  declare label: string;

  constructor() {
    super();
    this.label = '';
  }

  override connectedCallback(): void {
    super.connectedCallback();
    if (!this.hasAttribute('role')) this.setAttribute('role', 'listitem');
  }

  override render(): TemplateResult {
    return html`<span class="label">${this.label}</span><span class="value"><slot></slot></span><span class="action"><slot name="action"></slot></span>`;
  }
}
