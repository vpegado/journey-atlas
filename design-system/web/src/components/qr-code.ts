import { css, html, LitElement, svg } from 'lit';
import type { TemplateResult } from 'lit';
import { encode } from 'uqr';
import { baseStyles } from './base.ts';

/**
 * QrCode: a QR code for another device to scan. `value` is the text to encode and `label` says
 * what it is for, read by screen readers. Drawn as SVG, dark on light in both themes, because
 * scanners need the contrast.
 */
export class DsQrCode extends LitElement {
  static override properties = {
    value: { type: String },
    label: { type: String },
  };

  static override styles = [
    baseStyles,
    css`
      :host {
        display: inline-block;
        width: 12rem;
        max-width: 100%;
      }
      svg {
        display: block;
        width: 100%;
        height: auto;
        border-radius: var(--ds-radius-md, 8px);
        border: var(--ds-border-width, 1px) solid var(--ds-color-border, #d3d8df);
        background: #fff;
      }
      .placeholder {
        aspect-ratio: 1;
        border-radius: var(--ds-radius-md, 8px);
        border: var(--ds-border-width, 1px) dashed var(--ds-color-border-strong, #7b8494);
      }
    `,
  ];

  declare value: string;
  declare label: string;

  constructor() {
    super();
    this.value = '';
    this.label = '';
  }

  /** The QR code's modules, row by row; true is dark. Empty when there is nothing to encode. */
  modules(): boolean[][] {
    return this.value ? encode(this.value, { ecc: 'L', border: 0 }).data : [];
  }

  override render(): TemplateResult {
    const rows = this.modules();
    if (rows.length === 0) return html`<div class="placeholder" role="img" aria-label=${this.label}></div>`;
    const quiet = 4;
    const size = rows.length + quiet * 2;
    let d = '';
    rows.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (dark) d += `M${x + quiet} ${y + quiet}h1v1h-1z`;
      }),
    );
    return html`<svg viewBox="0 0 ${size} ${size}" role="img" aria-label=${this.label} shape-rendering="crispEdges">${svg`<path fill="#000" d=${d}></path>`}</svg>`;
  }
}
