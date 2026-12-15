import { css, html, LitElement } from 'lit';
import type { PropertyValues, TemplateResult } from 'lit';
import { baseStyles, DsField } from './base.ts';
import type { ActionDetail } from './base.ts';

/**
 * NavList: places to go, such as folders, one of them current. Its items are `ds-nav-item`
 * elements. The current one is the item whose `value` equals the list's value, which starts from
 * its `value` attribute. Choosing an item makes it current and fires `ds-action` with the list's
 * action, and the item's value in `values` under the list's `name`. It is a form field, so a
 * surrounding form also sends the current value.
 */
export class DsNavList extends DsField<string> {
  static override properties = {
    ...DsField.properties,
    action: { type: String },
  };

  static override styles = [
    baseStyles,
    css`
      :host {
        display: block;
      }
      nav {
        display: flex;
        flex-direction: column;
        gap: var(--ds-space-1, 0.25rem);
      }
    `,
  ];

  declare action: string;
  private current = '';

  constructor() {
    super();
    this.action = '';
    this.addEventListener('ds-nav-choose', (e) => this.onChoose(e as CustomEvent<{ value: string }>));
  }

  get value(): string | null {
    return this.current === '' ? null : this.current;
  }

  set value(value: string | null) {
    this.current = value ?? '';
    this.requestUpdate();
  }

  protected parseValue(text: string): string | null {
    return text === '' ? null : text;
  }

  protected formValue(): string | null {
    return this.current;
  }

  // Choosing is a button press, so there is nothing to validate.
  protected controls(): HTMLInputElement[] {
    return [];
  }

  override focus(options?: FocusOptions): void {
    (this.items().find((i) => i.current) ?? this.items()[0])?.focus(options);
  }

  protected override updated(changed: PropertyValues): void {
    super.updated(changed);
    this.markCurrent();
  }

  private items(): DsNavItem[] {
    return [...this.querySelectorAll('ds-nav-item')] as DsNavItem[];
  }

  private markCurrent(): void {
    for (const item of this.items()) item.current = item.value === this.current;
  }

  private onChoose(e: CustomEvent<{ value: string }>): void {
    e.stopPropagation();
    this.value = e.detail.value;
    this.changed();
    if (!this.action) return;
    const values = this.name ? { [this.name]: e.detail.value } : {};
    this.dispatchEvent(
      new CustomEvent<ActionDetail>('ds-action', { detail: { action: this.action, values }, bubbles: true, composed: true }),
    );
  }

  override render(): TemplateResult {
    return html`<nav aria-label=${this.label}><slot @slotchange=${this.markCurrent}></slot></nav>`;
  }
}

/** One place in a NavList. The label is the element's text; `count` shows beside it when above 0. */
export class DsNavItem extends LitElement {
  static override properties = {
    value: { type: String },
    count: { type: String },
    current: { type: Boolean, reflect: true },
  };

  static override styles = [
    baseStyles,
    css`
      :host {
        display: block;
      }
      button {
        font: inherit;
        color: inherit;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--ds-space-3, 0.75rem);
        width: 100%;
        min-height: var(--ds-control-height, 2.75rem);
        padding: 0 var(--ds-space-3, 0.75rem);
        background: transparent;
        border: 0;
        border-radius: var(--ds-radius-md, 8px);
        text-align: start;
        cursor: pointer;
        transition: background-color var(--ds-motion-duration, 120ms);
      }
      button:hover {
        background: var(--ds-color-surface, #f5f6f8);
      }
      :host([current]) button {
        background: var(--ds-color-accent-subtle, #e8eefb);
        color: var(--ds-color-accent, #2c57cc);
        font-weight: var(--ds-font-weight-medium, 500);
      }
      .count {
        font-size: var(--ds-font-size-sm, 0.875rem);
        font-weight: var(--ds-font-weight-medium, 500);
        font-variant-numeric: tabular-nums;
      }
      @media (prefers-reduced-motion: reduce) {
        button {
          transition: none;
        }
      }
    `,
  ];

  declare value: string;
  declare count: string;
  declare current: boolean;

  constructor() {
    super();
    this.value = '';
    this.count = '';
    this.current = false;
  }

  override focus(options?: FocusOptions): void {
    this.renderRoot.querySelector('button')?.focus(options);
  }

  override render(): TemplateResult {
    const count = Number(this.count);
    const shown = Number.isFinite(count) && count > 0;
    return html`<button type="button" aria-current=${this.current ? 'page' : 'false'} @click=${this.onClick}>
      <span class="label"><slot></slot></span>${shown ? html`<span class="count">${count}</span>` : ''}
    </button>`;
  }

  private onClick(): void {
    this.dispatchEvent(new CustomEvent('ds-nav-choose', { detail: { value: this.value }, bubbles: true, composed: true }));
  }
}
