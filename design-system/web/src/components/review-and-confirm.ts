import { css, html } from 'lit';
import type { TemplateResult } from 'lit';
import { baseStyles, DsStep } from './base.ts';

/**
 * ReviewAndConfirm: a step where the user checks what they entered before committing. The
 * summary goes in the default slot, the committing button in `primary-action`, and an optional
 * way back in `secondary-action`.
 */
export class DsReviewAndConfirm extends DsStep {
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
      .summary {
        margin-top: var(--ds-space-5, 1.5rem);
      }
      .actions {
        display: flex;
        flex-wrap: wrap-reverse;
        justify-content: flex-end;
        gap: var(--ds-space-3, 0.75rem);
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
  }

  override render(): TemplateResult {
    return html`
      <h1 class="heading" data-heading tabindex="-1">${this.heading}</h1>
      ${this.description ? html`<p class="description">${this.description}</p>` : ''}
      <div class="summary"><slot></slot></div>
      <div class="actions">
        <slot name="secondary-action"></slot>
        <slot name="primary-action"></slot>
      </div>
    `;
  }
}
