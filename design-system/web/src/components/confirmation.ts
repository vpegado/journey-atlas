import { css, html } from 'lit';
import type { TemplateResult } from 'lit';
import { baseStyles, DsStep } from './base.ts';
import { icon } from './notice.ts';

/**
 * Confirmation: the end of a journey that succeeded. The message is the element's content and
 * reads as the step's heading; an optional next step goes in `action`.
 */
export class DsConfirmation extends DsStep {
  static override styles = [
    baseStyles,
    css`
      :host {
        display: block;
        max-width: var(--ds-content-width, 36rem);
        text-align: center;
        padding-block: var(--ds-space-6, 2rem);
      }
      .icon {
        width: 3rem;
        height: 3rem;
        color: var(--ds-color-success, #16763a);
        margin-bottom: var(--ds-space-4, 1rem);
      }
      .action {
        margin-top: var(--ds-space-5, 1.5rem);
      }
    `,
  ];

  override render(): TemplateResult {
    return html`
      ${icon('success')}
      <h1 class="heading" data-heading tabindex="-1"><slot></slot></h1>
      <div class="action"><slot name="action"></slot></div>
    `;
  }
}
