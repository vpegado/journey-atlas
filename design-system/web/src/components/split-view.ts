import { css, html } from 'lit';
import type { TemplateResult } from 'lit';
import { baseStyles, DsStep } from './base.ts';

/**
 * SplitView: a step with a sidebar beside its main area, such as folders beside a list of
 * messages. The sidebar's content goes in the `sidebar` slot, under a button in the
 * `sidebar-action` slot when there is one, such as Compose, and the main area's in the default
 * slot. Below 48rem the sidebar sits above the main area. Its mapping asks the renderer for a
 * wide page with `data-layout="wide"`; placed without the renderer, it marks itself that way.
 */
export class DsSplitView extends DsStep {
  static override properties = {
    heading: { type: String },
  };

  static override styles = [
    baseStyles,
    css`
      :host {
        display: block;
      }
      .layout {
        display: grid;
        grid-template-columns: minmax(11rem, 15rem) minmax(0, 1fr);
        gap: var(--ds-space-5, 1.5rem);
        margin-top: var(--ds-space-5, 1.5rem);
        align-items: start;
      }
      .sidebar {
        display: flex;
        flex-direction: column;
        gap: var(--ds-space-4, 1rem);
      }
      .main {
        display: flex;
        flex-direction: column;
        gap: var(--ds-space-4, 1rem);
        min-width: 0;
      }
      @media (max-width: 48rem) {
        .layout {
          grid-template-columns: minmax(0, 1fr);
          gap: var(--ds-space-4, 1rem);
        }
      }
    `,
  ];

  declare heading: string;

  constructor() {
    super();
    this.heading = '';
  }

  override connectedCallback(): void {
    super.connectedCallback();
    if (!this.hasAttribute('data-layout')) this.setAttribute('data-layout', 'wide');
  }

  override render(): TemplateResult {
    return html`
      <h1 class="heading" data-heading tabindex="-1">${this.heading}</h1>
      <div class="layout">
        <div class="sidebar"><slot name="sidebar-action"></slot><slot name="sidebar"></slot></div>
        <div class="main"><slot></slot></div>
      </div>
    `;
  }
}
