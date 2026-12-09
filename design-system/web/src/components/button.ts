import { css, html, LitElement } from 'lit';
import type { TemplateResult } from 'lit';
import { baseStyles } from './base.ts';
import type { ActionDetail } from './base.ts';

/**
 * Button: triggers one journey action. The label is the element's text. Clicking fires a
 * bubbling `ds-action` event with the action name; journey shells send it as an event.
 */
export class DsButton extends LitElement {
  static override properties = {
    action: { type: String, reflect: true },
    variant: { type: String, reflect: true },
    disabled: { type: Boolean, reflect: true },
  };

  static override styles = [
    baseStyles,
    css`
      :host {
        display: inline-block;
      }
      button {
        font: inherit;
        font-weight: var(--ds-font-weight-medium, 500);
        min-height: var(--ds-control-height, 2.75rem);
        min-width: var(--ds-control-height, 2.75rem);
        padding: 0 var(--ds-space-5, 1.5rem);
        border-radius: var(--ds-radius-md, 8px);
        border: var(--ds-border-width, 1px) solid var(--ds-color-border-strong, #7b8494);
        background: var(--ds-color-surface-raised, #fff);
        color: var(--ds-color-accent, #2c57cc);
        cursor: pointer;
        transition: background-color var(--ds-motion-duration, 120ms), border-color var(--ds-motion-duration, 120ms);
      }
      button:hover {
        background: var(--ds-color-accent-subtle, #e8eefb);
        border-color: var(--ds-color-accent, #2c57cc);
      }
      :host([variant='primary']) button {
        background: var(--ds-color-accent, #2c57cc);
        border-color: var(--ds-color-accent, #2c57cc);
        color: var(--ds-color-on-accent, #fff);
      }
      :host([variant='primary']) button:hover {
        background: var(--ds-color-accent-hover, #2246a8);
        border-color: var(--ds-color-accent-hover, #2246a8);
      }
      :host([variant='danger']) button {
        background: var(--ds-color-critical, #b3261e);
        border-color: var(--ds-color-critical, #b3261e);
        color: var(--ds-color-on-accent, #fff);
      }
      button[disabled] {
        cursor: not-allowed;
        opacity: 0.55;
      }
      @media (prefers-reduced-motion: reduce) {
        button {
          transition: none;
        }
      }
    `,
  ];

  declare action: string;
  declare variant: 'primary' | 'secondary' | 'danger';
  declare disabled: boolean;

  constructor() {
    super();
    this.action = '';
    this.variant = 'secondary';
    this.disabled = false;
  }

  override focus(options?: FocusOptions): void {
    this.renderRoot.querySelector('button')?.focus(options);
  }

  override render(): TemplateResult {
    return html`<button part="button" type="button" ?disabled=${this.disabled} @click=${this.onClick}><slot></slot></button>`;
  }

  private onClick(): void {
    if (this.disabled || !this.action) return;
    this.dispatchEvent(
      new CustomEvent<ActionDetail>('ds-action', { detail: { action: this.action }, bubbles: true, composed: true }),
    );
  }
}
