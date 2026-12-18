import { css, html } from 'lit';
import type { TemplateResult } from 'lit';
import { baseStyles, DsStep } from './base.ts';

/**
 * SplitView: a step with a sidebar beside its main area, such as folders beside a list of
 * messages. The sidebar's content goes in the `sidebar` slot, under a button in the
 * `sidebar-action` slot when there is one, such as Compose, and above one in the `sidebar-footer`
 * slot, such as Sign out, which sits at the foot of the sidebar. The main area's content goes in
 * the default slot. Below 48rem the sidebar sits above the main area, and the footer's button at
 * the foot of the step. Its mapping asks the renderer for a
 * wide page with `data-layout="wide"`; placed without the renderer, it marks itself that way.
 */
export class DsSplitView extends DsStep {
  static override properties = {
    heading: { type: String },
    hasFooter: { state: true },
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
        grid-template-rows: 1fr auto;
        grid-template-areas: 'sidebar main' 'footer main';
        gap: var(--ds-space-5, 1.5rem);
        margin-top: var(--ds-space-5, 1.5rem);
        align-items: start;
      }
      .sidebar {
        grid-area: sidebar;
        display: flex;
        flex-direction: column;
        gap: var(--ds-space-4, 1rem);
      }
      .footer {
        grid-area: footer;
        align-self: end;
        display: flex;
        flex-direction: column;
      }
      .footer[hidden] {
        display: none;
      }
      .main {
        grid-area: main;
        display: flex;
        flex-direction: column;
        gap: var(--ds-space-4, 1rem);
        min-width: 0;
      }
      @media (max-width: 48rem) {
        .layout {
          grid-template-columns: minmax(0, 1fr);
          grid-template-rows: auto;
          grid-template-areas: 'sidebar' 'main' 'footer';
          gap: var(--ds-space-4, 1rem);
        }
      }
    `,
  ];

  declare heading: string;
  /** Whether a button is in the sidebar-footer slot; without one, the footer takes no space. */
  declare private hasFooter: boolean;

  constructor() {
    super();
    this.heading = '';
    this.hasFooter = false;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    if (!this.hasAttribute('data-layout')) this.setAttribute('data-layout', 'wide');
  }

  private footerChanged(e: Event): void {
    this.hasFooter = (e.target as HTMLSlotElement).assignedElements().length > 0;
  }

  override render(): TemplateResult {
    return html`
      <h1 class="heading" data-heading tabindex="-1">${this.heading}</h1>
      <div class="layout">
        <div class="sidebar"><slot name="sidebar-action"></slot><slot name="sidebar"></slot></div>
        <div class="main"><slot></slot></div>
        <div class="footer" ?hidden=${!this.hasFooter}><slot name="sidebar-footer" @slotchange=${this.footerChanged}></slot></div>
      </div>
    `;
  }
}
