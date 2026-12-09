import { css, html } from 'lit';
import type { TemplateResult } from 'lit';
import { baseStyles, DsField, fieldStyles } from './base.ts';

const MONEY = /^-?[\d\s ]+([.,]\d{1,2})?$/;

/** Parses an amount typed as "12 500", "12500.50" or "12 500,50". Returns null when it is not one. */
export function parseAmount(text: string): number | null {
  const trimmed = text.trim();
  if (!MONEY.test(trimmed)) return null;
  const n = Number(trimmed.replace(/[\s ]/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

/** MoneyField: an amount in a fixed currency. The value is a number. */
export class DsMoneyField extends DsField<number> {
  static override properties = {
    ...DsField.properties,
    currency: { type: String },
  };

  static override styles = [
    baseStyles,
    fieldStyles,
    css`
      .control {
        position: relative;
        max-width: 16rem;
      }
      input {
        padding-inline-end: 4rem;
        text-align: end;
        font-variant-numeric: tabular-nums;
      }
      .currency {
        position: absolute;
        inset-inline-end: var(--ds-space-3, 0.75rem);
        top: 50%;
        transform: translateY(-50%);
        color: var(--ds-color-text-muted, #525a68);
        pointer-events: none;
      }
    `,
  ];

  declare currency: string;
  private text = '';

  constructor() {
    super();
    this.currency = '';
  }

  get value(): number | null {
    return parseAmount(this.text);
  }

  set value(value: number | null) {
    this.text = value === null || value === undefined ? '' : String(value);
    const input = this.controls()[0];
    if (input) input.value = this.text;
    this.requestUpdate();
  }

  protected parseValue(text: string): number | null {
    return parseAmount(text);
  }

  protected formValue(): string | null {
    const v = this.value;
    return v === null ? null : String(v);
  }

  protected controls(): HTMLInputElement[] {
    return [...this.renderRoot.querySelectorAll('input')];
  }

  override render(): TemplateResult {
    const id = this.fieldId;
    return html`
      <label for=${id}>${this.label}${this.required ? html`<span class="required" aria-hidden="true">*</span>` : ''}</label>
      ${this.hint ? html`<span class="hint" id="${id}-hint">${this.hint}</span>` : ''}
      <div class="control">
        <input
          id=${id}
          part="input"
          type="text"
          inputmode="decimal"
          pattern="-?[0-9 ]+([.,][0-9]{1,2})?"
          .value=${this.text}
          ?required=${this.required}
          ?disabled=${this.disabled}
          autocomplete="off"
          aria-invalid=${this.message ? 'true' : 'false'}
          aria-describedby=${[this.describedBy, `${id}-currency`].filter(Boolean).join(' ')}
          @input=${(e: Event) => {
            this.text = (e.target as HTMLInputElement).value;
            this.changed();
          }}
        />
        <span class="currency" id="${id}-currency">${this.currency}</span>
      </div>
      ${this.message ? html`<span class="error" id="${id}-error" role="alert">${this.message}</span>` : ''}
    `;
  }
}
