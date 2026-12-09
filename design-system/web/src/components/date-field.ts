import { css, html, nothing } from 'lit';
import type { TemplateResult } from 'lit';
import { baseStyles, DsField, fieldStyles } from './base.ts';

/** DateField: a calendar date. The value is an ISO date, YYYY-MM-DD. */
export class DsDateField extends DsField<string> {
  static override properties = {
    ...DsField.properties,
    min: { type: String },
    max: { type: String },
  };

  static override styles = [
    baseStyles,
    fieldStyles,
    css`
      input {
        max-width: 16rem;
      }
    `,
  ];

  declare min: string;
  declare max: string;
  private current = '';

  constructor() {
    super();
    this.min = '';
    this.max = '';
  }

  get value(): string | null {
    return this.current === '' ? null : this.current;
  }

  set value(value: string | null) {
    this.current = value ?? '';
    const input = this.controls()[0];
    if (input) input.value = this.current;
    this.requestUpdate();
  }

  protected parseValue(text: string): string | null {
    return text === '' ? null : text;
  }

  protected formValue(): string | null {
    return this.current;
  }

  protected controls(): HTMLInputElement[] {
    return [...this.renderRoot.querySelectorAll('input')];
  }

  override render(): TemplateResult {
    const id = this.fieldId;
    return html`
      <label for=${id}>${this.label}${this.required ? html`<span class="required" aria-hidden="true">*</span>` : ''}</label>
      ${this.hint ? html`<span class="hint" id="${id}-hint">${this.hint}</span>` : ''}
      <input
        id=${id}
        part="input"
        type="date"
        .value=${this.current}
        min=${this.min || nothing}
        max=${this.max || nothing}
        ?required=${this.required}
        ?disabled=${this.disabled}
        aria-invalid=${this.message ? 'true' : 'false'}
        aria-describedby=${this.describedBy}
        @input=${(e: Event) => {
          this.current = (e.target as HTMLInputElement).value;
          this.changed();
        }}
      />
      ${this.message ? html`<span class="error" id="${id}-error" role="alert">${this.message}</span>` : ''}
    `;
  }
}
