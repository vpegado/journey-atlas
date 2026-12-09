import { html } from 'lit';
import type { TemplateResult } from 'lit';
import { baseStyles, DsField, fieldStyles } from './base.ts';

/** TextField: a single line of text, such as a name or an email address. */
export class DsTextField extends DsField<string> {
  static override properties = {
    ...DsField.properties,
    inputType: { type: String, attribute: 'input-type' },
    autocomplete: { type: String },
  };

  static override styles = [baseStyles, fieldStyles];

  declare inputType: 'text' | 'email' | 'tel' | 'url';
  declare autocomplete: string;
  private current = '';

  constructor() {
    super();
    this.inputType = 'text';
    this.autocomplete = '';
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
        type=${this.inputType}
        .value=${this.current}
        ?required=${this.required}
        ?disabled=${this.disabled}
        autocomplete=${this.autocomplete || (this.inputType === 'email' ? 'email' : 'off')}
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
