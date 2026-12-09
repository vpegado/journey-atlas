import { css, html } from 'lit';
import type { PropertyValues, TemplateResult } from 'lit';
import { baseStyles, DsStep } from './base.ts';
import type { ActionDetail } from './base.ts';

/**
 * Waiting: a step that waits for something outside the journey, such as approval in another app.
 * The status message is the `message` attribute, shown in a live region. Every `interval`
 * seconds while it is on the page, the element fires its `action` on its own (with `auto: true`),
 * and the journey shell updates the step, often to this one again with a new message. Updating it
 * in place keeps the timer, the focus and the live region; replacing it starts a new timer. A QR
 * code or a notice can go in the default slot, and a way to stop waiting in the `cancel` slot.
 */
export class DsWaiting extends DsStep {
  static override properties = {
    heading: { type: String },
    message: { type: String },
    action: { type: String, reflect: true },
    interval: { type: Number },
  };

  static override styles = [
    baseStyles,
    css`
      :host {
        display: block;
        max-width: var(--ds-content-width, 36rem);
      }
      .status {
        display: flex;
        gap: var(--ds-space-3, 0.75rem);
        align-items: flex-start;
        margin-top: var(--ds-space-4, 1rem);
      }
      .spinner {
        flex: none;
        width: 1.25rem;
        height: 1.25rem;
        margin-top: 0.15em;
        border-radius: 50%;
        border: 3px solid var(--ds-color-accent-subtle, #e8eefb);
        border-top-color: var(--ds-color-accent, #2c57cc);
        animation: spin 900ms linear infinite;
      }
      @keyframes spin {
        to {
          transform: rotate(1turn);
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .spinner {
          animation-duration: 3s;
        }
      }
      .content {
        margin-top: var(--ds-space-5, 1.5rem);
      }
      .actions {
        margin-top: var(--ds-space-5, 1.5rem);
      }
    `,
  ];

  declare heading: string;
  declare message: string;
  declare action: string;
  declare interval: number;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    super();
    this.heading = '';
    this.message = '';
    this.action = '';
    this.interval = 2;
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  protected override updated(changed: PropertyValues): void {
    super.updated(changed);
    if (changed.has('action') || changed.has('interval') || this.timer === undefined) this.schedule();
  }

  /** Fires the action now, as the timer would, and starts the next interval. */
  check(): void {
    clearTimeout(this.timer);
    if (!this.isConnected) return;
    if (this.action) {
      this.dispatchEvent(
        new CustomEvent<ActionDetail>('ds-action', { detail: { action: this.action, auto: true }, bubbles: true, composed: true }),
      );
    }
    if (this.isConnected) this.schedule();
  }

  private schedule(): void {
    clearTimeout(this.timer);
    const seconds = Number.isFinite(this.interval) && this.interval > 0 ? this.interval : 2;
    this.timer = setTimeout(() => this.check(), seconds * 1000);
  }

  override render(): TemplateResult {
    return html`
      <h1 class="heading" data-heading tabindex="-1">${this.heading}</h1>
      <div class="status">
        <span class="spinner" aria-hidden="true"></span>
        <p class="description" role="status">${this.message}</p>
      </div>
      <div class="content"><slot></slot></div>
      <div class="actions"><slot name="cancel"></slot></div>
    `;
  }
}
