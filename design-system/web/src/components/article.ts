import { css, html, LitElement } from 'lit';
import type { TemplateResult } from 'lit';
import { baseStyles } from './base.ts';
import { formatDay, localeOf } from './item-list.ts';

/**
 * Article: one item read in full, such as a message. `body` is its text, with blank lines kept
 * as paragraph breaks. Buttons for what can be done with it go in the default slot.
 */
export class DsArticle extends LitElement {
  static override properties = {
    heading: { type: String },
    byline: { type: String },
    date: { type: String },
    body: { type: String },
  };

  static override styles = [
    baseStyles,
    css`
      :host {
        display: block;
      }
      article {
        border: var(--ds-border-width, 1px) solid var(--ds-color-border, #d3d8df);
        border-radius: var(--ds-radius-lg, 12px);
        background: var(--ds-color-surface-raised, #fff);
        padding: var(--ds-space-5, 1.5rem);
      }
      h2 {
        margin: 0;
        font-size: var(--ds-font-size-lg, 1.25rem);
        font-weight: var(--ds-font-weight-bold, 650);
        line-height: var(--ds-font-line-height-tight, 1.25);
        overflow-wrap: anywhere;
      }
      .meta {
        display: flex;
        flex-wrap: wrap;
        gap: 0 var(--ds-space-3, 0.75rem);
        margin-top: var(--ds-space-2, 0.5rem);
        color: var(--ds-color-text-muted, #525a68);
        font-size: var(--ds-font-size-sm, 0.875rem);
      }
      .byline {
        font-weight: var(--ds-font-weight-medium, 500);
        color: var(--ds-color-text, #15181e);
      }
      .body {
        margin-top: var(--ds-space-4, 1rem);
        padding-top: var(--ds-space-4, 1rem);
        border-top: var(--ds-border-width, 1px) solid var(--ds-color-border, #d3d8df);
        white-space: pre-line;
        overflow-wrap: anywhere;
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        gap: var(--ds-space-3, 0.75rem);
        margin-top: var(--ds-space-4, 1rem);
      }
    `,
  ];

  declare heading: string;
  declare byline: string;
  declare date: string;
  declare body: string;

  constructor() {
    super();
    this.heading = '';
    this.byline = '';
    this.date = '';
    this.body = '';
  }

  override render(): TemplateResult {
    return html`<article>
      <h2>${this.heading}</h2>
      ${this.byline || this.date
        ? html`<p class="meta">
            ${this.byline ? html`<span class="byline">${this.byline}</span>` : ''}
            ${this.date ? html`<time datetime=${this.date}>${formatDay(this.date, localeOf(this))}</time>` : ''}
          </p>`
        : ''}
      <div class="body">${this.body}</div>
      <div class="actions"><slot></slot></div>
    </article>`;
  }
}
