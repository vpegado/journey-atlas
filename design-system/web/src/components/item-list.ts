import { css, html } from 'lit';
import type { TemplateResult } from 'lit';
import { baseStyles, DsField } from './base.ts';
import type { ActionDetail } from './base.ts';

/** One item of an ItemList, as its `items` attribute gives it. */
export interface ListItem {
  id: string;
  title: string;
  subtitle?: string;
  text?: string;
  /** YYYY-MM-DD, or an ISO 8601 time. */
  date?: string;
  unread?: boolean;
}

/** A date for the page's language: a day for YYYY-MM-DD, and for a time, the day it falls on. */
export function formatDay(value: string, locale: string): string {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const at = new Date(dateOnly ? `${value}T00:00:00Z` : value);
  if (Number.isNaN(at.getTime())) return value;
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', ...(dateOnly ? { timeZone: 'UTC' } : {}) }).format(at);
}

/** The language of the page around an element, for formatting. */
export function localeOf(el: Element): string {
  return el.closest('[lang]')?.getAttribute('lang') || document.documentElement.lang || 'en';
}

/**
 * ItemList: items to open one at a time, such as messages. `items` is a JSON array of ListItem.
 * Opening an item fires `ds-action` with the list's action, and the item's id in `values` under
 * the list's `name`. The item whose id equals the list's value, which starts from its `value`
 * attribute, is marked as the one last opened. It is a form field, so a surrounding form also
 * sends that id.
 */
export class DsItemList extends DsField<string> {
  static override properties = {
    ...DsField.properties,
    items: { type: String },
    action: { type: String },
    empty: { type: String },
  };

  static override styles = [
    baseStyles,
    css`
      :host {
        display: block;
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
        border: var(--ds-border-width, 1px) solid var(--ds-color-border, #d3d8df);
        border-radius: var(--ds-radius-lg, 12px);
        overflow: hidden;
      }
      li:not(:last-child) {
        border-bottom: var(--ds-border-width, 1px) solid var(--ds-color-border, #d3d8df);
      }
      button {
        font: inherit;
        color: inherit;
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        gap: 0 var(--ds-space-3, 0.75rem);
        width: 100%;
        padding: var(--ds-space-3, 0.75rem) var(--ds-space-4, 1rem);
        background: var(--ds-color-surface-raised, #fff);
        border: 0;
        text-align: start;
        cursor: pointer;
        transition: background-color var(--ds-motion-duration, 120ms);
      }
      button:hover {
        background: var(--ds-color-surface, #f5f6f8);
      }
      button:focus-visible {
        outline-offset: calc(-1 * var(--ds-focus-width, 3px));
      }
      .title,
      .subtitle,
      .text {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .subtitle,
      .text {
        grid-column: 1 / -1;
      }
      .date,
      .text {
        color: var(--ds-color-text-muted, #525a68);
        font-size: var(--ds-font-size-sm, 0.875rem);
      }
      .date {
        font-variant-numeric: tabular-nums;
        align-self: baseline;
      }
      .unread .title,
      .unread .subtitle {
        font-weight: var(--ds-font-weight-bold, 650);
      }
      .unread .title::before {
        content: '';
        display: inline-block;
        width: 0.5rem;
        height: 0.5rem;
        margin-inline-end: var(--ds-space-2, 0.5rem);
        border-radius: 50%;
        background: var(--ds-color-accent, #2c57cc);
        vertical-align: middle;
      }
      .visually-hidden {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      .empty {
        margin: 0;
        padding: var(--ds-space-5, 1.5rem) var(--ds-space-4, 1rem);
        color: var(--ds-color-text-muted, #525a68);
        border: var(--ds-border-width, 1px) dashed var(--ds-color-border, #d3d8df);
        border-radius: var(--ds-radius-lg, 12px);
        text-align: center;
      }
      @media (prefers-reduced-motion: reduce) {
        button {
          transition: none;
        }
      }
    `,
  ];

  declare items: string;
  declare action: string;
  declare empty: string;
  private current = '';

  constructor() {
    super();
    this.items = '';
    this.action = '';
    this.empty = '';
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

  // Opening is a button press, so there is nothing to validate.
  protected controls(): HTMLInputElement[] {
    return [];
  }

  override focus(options?: FocusOptions): void {
    this.renderRoot.querySelector<HTMLElement>('button[aria-current="true"], button')?.focus(options);
  }

  /** The items, leaving out anything that is not an object with an id and a title. */
  list(): ListItem[] {
    let parsed: unknown;
    try {
      parsed = this.items ? JSON.parse(this.items) : [];
    } catch {
      return [];
    }
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((i): i is ListItem =>
      typeof i === 'object' && i !== null && typeof (i as ListItem).id === 'string' && typeof (i as ListItem).title === 'string');
  }

  override render(): TemplateResult {
    const items = this.list();
    if (!items.length) return html`<p class="empty" role="status">${this.empty}</p>`;
    const locale = localeOf(this);
    return html`<ul aria-label=${this.label}>
      ${items.map((item) => html`<li>
        <button type="button" class=${item.unread ? 'unread' : ''} aria-current=${item.id === this.current ? 'true' : 'false'}
          @click=${() => this.open(item.id)}>
          <span class="title">${item.unread ? html`<span class="visually-hidden">${unreadLabel(locale)} </span>` : ''}${item.title}</span>
          ${item.date ? html`<span class="date">${formatDay(item.date, locale)}</span>` : ''}
          ${item.subtitle ? html`<span class="subtitle">${item.subtitle}</span>` : ''}
          ${item.text ? html`<span class="text">${item.text}</span>` : ''}
        </button>
      </li>`)}
    </ul>`;
  }

  private open(id: string): void {
    this.value = id;
    this.changed();
    if (!this.action) return;
    const values = this.name ? { [this.name]: id } : {};
    this.dispatchEvent(
      new CustomEvent<ActionDetail>('ds-action', { detail: { action: this.action, values }, bubbles: true, composed: true }),
    );
  }
}

// What a screen reader hears before an unread item. The design system's only words of its own.
const UNREAD: Record<string, string> = { en: 'Unread:', sv: 'Oläst:' };
const unreadLabel = (locale: string) => UNREAD[locale.split('-')[0]!] ?? UNREAD.en!;
