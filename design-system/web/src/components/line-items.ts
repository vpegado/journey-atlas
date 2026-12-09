import { css, html } from 'lit';
import type { TemplateResult } from 'lit';
import { baseStyles, DsField, fieldStyles } from './base.ts';
import { parseAmount } from './money-field.ts';

export interface Line {
  description: string;
  amount: number;
}

interface Row {
  key: number;
  description: string;
  amount: string;
}

/**
 * LineItems: the lines of an invoice, each a description and an amount. The value is an array of
 * { description, amount }; a native form submits it as JSON. Fully empty rows are ignored; a row
 * with only one of its fields filled in is invalid.
 */
export class DsLineItems extends DsField<Line[]> {
  static override properties = {
    ...DsField.properties,
    currency: { type: String },
    descriptionLabel: { type: String, attribute: 'description-label' },
    amountLabel: { type: String, attribute: 'amount-label' },
    addLabel: { type: String, attribute: 'add-label' },
    removeLabel: { type: String, attribute: 'remove-label' },
    rows: { state: true },
  };

  static override styles = [
    baseStyles,
    fieldStyles,
    css`
      fieldset {
        border: 0;
        margin: 0;
        padding: 0;
        min-width: 0;
      }
      legend {
        padding: 0;
        font-weight: var(--ds-font-weight-medium, 500);
        margin-bottom: var(--ds-space-2, 0.5rem);
      }
      ol {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        gap: var(--ds-space-3, 0.75rem);
      }
      li {
        display: grid;
        grid-template-columns: minmax(0, 1fr) 9rem auto;
        gap: var(--ds-space-2, 0.5rem);
        align-items: end;
      }
      .sub {
        font-size: var(--ds-font-size-sm, 0.875rem);
        font-weight: var(--ds-font-weight-regular, 400);
        color: var(--ds-color-text-muted, #525a68);
      }
      .amount {
        text-align: end;
        font-variant-numeric: tabular-nums;
      }
      button {
        font: inherit;
        min-height: var(--ds-control-height, 2.75rem);
        padding: 0 var(--ds-space-3, 0.75rem);
        border-radius: var(--ds-radius-md, 8px);
        border: var(--ds-border-width, 1px) solid transparent;
        background: none;
        color: var(--ds-color-accent, #2c57cc);
        cursor: pointer;
      }
      button:hover {
        background: var(--ds-color-accent-subtle, #e8eefb);
      }
      .add {
        margin-top: var(--ds-space-3, 0.75rem);
        border-color: var(--ds-color-border-strong, #7b8494);
      }
      @media (max-width: 30rem) {
        li {
          grid-template-columns: minmax(0, 1fr) 7rem;
        }
        li .remove {
          grid-column: 1 / -1;
          justify-self: start;
        }
      }
    `,
  ];

  declare currency: string;
  declare descriptionLabel: string;
  declare amountLabel: string;
  declare addLabel: string;
  declare removeLabel: string;
  protected declare rows: Row[];
  private nextKey = 0;

  constructor() {
    super();
    this.currency = '';
    this.descriptionLabel = 'Description';
    this.amountLabel = 'Amount';
    this.addLabel = 'Add line';
    this.removeLabel = 'Remove';
    this.rows = [this.emptyRow()];
  }

  private emptyRow(): Row {
    return { key: this.nextKey++, description: '', amount: '' };
  }

  get value(): Line[] | null {
    const lines = this.rows
      .filter((r) => r.description.trim() !== '' && parseAmount(r.amount) !== null)
      .map((r) => ({ description: r.description.trim(), amount: parseAmount(r.amount)! }));
    return lines.length ? lines : null;
  }

  set value(lines: Line[] | null) {
    this.rows = lines?.length
      ? lines.map((l) => ({ key: this.nextKey++, description: l.description, amount: String(l.amount) }))
      : [this.emptyRow()];
  }

  protected parseValue(text: string): Line[] | null {
    try {
      const lines: unknown = JSON.parse(text);
      return Array.isArray(lines) ? (lines as Line[]) : null;
    } catch {
      return null;
    }
  }

  protected formValue(): string | null {
    const v = this.value;
    return v === null ? null : JSON.stringify(v);
  }

  protected controls(): HTMLInputElement[] {
    return [...this.renderRoot.querySelectorAll('input')];
  }

  /** Adds an empty row and focuses its description. */
  async addRow(): Promise<void> {
    this.rows = [...this.rows, this.emptyRow()];
    await this.updateComplete;
    this.controls().at(-2)?.focus();
  }

  removeRow(key: number): void {
    const rows = this.rows.filter((r) => r.key !== key);
    this.rows = rows.length ? rows : [this.emptyRow()];
    this.changed();
  }

  private edit(key: number, field: 'description' | 'amount', text: string): void {
    this.rows = this.rows.map((r) => (r.key === key ? { ...r, [field]: text } : r));
    this.changed();
  }

  override render(): TemplateResult {
    const id = this.fieldId;
    const onlyRow = this.rows.length === 1;
    return html`
      <fieldset aria-describedby=${this.describedBy}>
        <legend>${this.label}${this.required ? html`<span class="required" aria-hidden="true">*</span>` : ''}</legend>
        ${this.hint ? html`<span class="hint" id="${id}-hint">${this.hint}</span>` : ''}
        <ol>
          ${this.rows.map((row, i) => {
            const started = row.description.trim() !== '' || row.amount.trim() !== '';
            // A started row needs both fields; a required list needs its first row.
            const needed = started || (this.required && i === 0);
            return html`
              <li>
                <label>
                  <span class="sub">${this.descriptionLabel} ${i + 1}</span>
                  <input
                    .value=${row.description}
                    ?required=${needed}
                    ?disabled=${this.disabled}
                    autocomplete="off"
                    @input=${(e: Event) => this.edit(row.key, 'description', (e.target as HTMLInputElement).value)}
                  />
                </label>
                <label>
                  <span class="sub">${this.amountLabel}${this.currency ? ` (${this.currency})` : ''}</span>
                  <input
                    class="amount"
                    inputmode="decimal"
                    pattern="-?[0-9 ]+([.,][0-9]{1,2})?"
                    .value=${row.amount}
                    ?required=${needed}
                    ?disabled=${this.disabled}
                    autocomplete="off"
                    @input=${(e: Event) => this.edit(row.key, 'amount', (e.target as HTMLInputElement).value)}
                  />
                </label>
                ${onlyRow
                  ? ''
                  : html`<button
                      class="remove"
                      type="button"
                      ?disabled=${this.disabled}
                      aria-label="${this.removeLabel} ${i + 1}"
                      @click=${() => this.removeRow(row.key)}
                    >
                      ${this.removeLabel}
                    </button>`}
              </li>
            `;
          })}
        </ol>
        <button class="add" type="button" ?disabled=${this.disabled} @click=${() => this.addRow()}>+ ${this.addLabel}</button>
      </fieldset>
      ${this.message ? html`<span class="error" id="${id}-error" role="alert">${this.message}</span>` : ''}
    `;
  }
}
