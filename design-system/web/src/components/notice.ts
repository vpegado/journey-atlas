import { css, html, svg } from 'lit';
import type { SVGTemplateResult, TemplateResult } from 'lit';
import { baseStyles, DsStep } from './base.ts';

export type Tone = 'info' | 'success' | 'warning' | 'critical';

const ICONS: Record<Tone, SVGTemplateResult> = {
  info: svg`<circle cx="12" cy="12" r="10"/><path d="M12 11v6M12 7.5v.01"/>`,
  success: svg`<circle cx="12" cy="12" r="10"/><path d="m7.5 12.5 3 3 6-7"/>`,
  warning: svg`<path d="M12 3 2 21h20L12 3Z"/><path d="M12 10v5M12 18v.01"/>`,
  critical: svg`<circle cx="12" cy="12" r="10"/><path d="m8.5 8.5 7 7M15.5 8.5l-7 7"/>`,
};

export function icon(tone: Tone): TemplateResult {
  return html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor"
    stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[tone]}</svg>`;
}

/**
 * Notice: a message with a tone, inline in a step or as a whole step, such as "We could not send
 * the invoice". The message is the element's content; an optional button goes in `action`.
 * Warning and critical notices are announced at once; info and success politely.
 */
export class DsNotice extends DsStep {
  static override properties = {
    tone: { type: String, reflect: true },
  };

  static override styles = [
    baseStyles,
    css`
      :host {
        display: block;
        max-width: var(--ds-content-width, 36rem);
        margin-block: var(--ds-space-4, 1rem);
        --tone: var(--ds-color-info, #1d5aa0);
        --tone-subtle: var(--ds-color-info-subtle, #e7f0fa);
      }
      :host([tone='success']) {
        --tone: var(--ds-color-success, #16763a);
        --tone-subtle: var(--ds-color-success-subtle, #e6f4eb);
      }
      :host([tone='warning']) {
        --tone: var(--ds-color-warning, #835400);
        --tone-subtle: var(--ds-color-warning-subtle, #fdf2d9);
      }
      :host([tone='critical']) {
        --tone: var(--ds-color-critical, #b3261e);
        --tone-subtle: var(--ds-color-critical-subtle, #fcebea);
      }
      .box {
        display: grid;
        grid-template-columns: auto 1fr;
        gap: var(--ds-space-3, 0.75rem);
        padding: var(--ds-space-4, 1rem);
        border-radius: var(--ds-radius-lg, 12px);
        border-inline-start: 4px solid var(--tone);
        background: var(--tone-subtle);
      }
      .icon {
        width: 1.5rem;
        height: 1.5rem;
        color: var(--tone);
      }
      .message {
        outline: none;
        align-self: center;
      }
      .action {
        grid-column: 2;
      }
      .action ::slotted(*) {
        margin-top: var(--ds-space-2, 0.5rem);
      }
    `,
  ];

  declare tone: Tone;

  constructor() {
    super();
    this.tone = 'info';
  }

  override render(): TemplateResult {
    const urgent = this.tone === 'critical' || this.tone === 'warning';
    return html`
      <div class="box" part="box">
        ${icon(this.tone in ICONS ? this.tone : 'info')}
        <div class="message" data-heading tabindex="-1" role=${urgent ? 'alert' : 'status'}><slot></slot></div>
        <div class="action"><slot name="action"></slot></div>
      </div>
    `;
  }
}
