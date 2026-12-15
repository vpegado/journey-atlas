import { css, html } from 'lit';
import type { TemplateResult } from 'lit';
import { baseStyles, DsField, fieldStyles } from './base.ts';

/** TextField: a line of text, such as a name or an email address, or with `multiline`, several, such as a message. */
export class DsTextField extends DsField<string> {
  static override properties = {
    ...DsField.properties,
    inputType: { type: String, attribute: 'input-type' },
    autocomplete: { type: String },
    multiline: { type: Boolean },
  };

  static override styles = [
    baseStyles,
    fieldStyles,
    css`
      textarea {
        min-height: 10rem;
        padding-block: var(--ds-space-2, 0.5rem);
        resize: vertical;
      }
    `,
  ];

  declare inputType: 'text' | 'email' | 'tel' | 'url';
  declare autocomplete: string;
  declare multiline: boolean;
  private current = '';

  constructor() {
    super();
    this.inputType = 'text';
    this.autocomplete = '';
    this.multiline = false;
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

  protected controls(): (HTMLInputElement | HTMLTextAreaElement)[] {
    return [...this.renderRoot.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')];
  }

  override render(): TemplateResult {
    const id = this.fieldId;
    return html`
      <label for=${id}>${this.label}${this.required ? html`<span class="required" aria-hidden="true">*</span>` : ''}</label>
      ${this.hint ? html`<span class="hint" id="${id}-hint">${this.hint}</span>` : ''}
      ${this.multiline
        ? html`<textarea
            id=${id}
            part="input"
            .value=${this.current}
            ?required=${this.required}
            ?disabled=${this.disabled}
            aria-invalid=${this.message ? 'true' : 'false'}
            aria-describedby=${this.describedBy}
            @input=${(e: Event) => {
              this.current = (e.target as HTMLTextAreaElement).value;
              this.changed();
            }}
          ></textarea>`
        : html`<input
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
      />`}
      ${this.message ? html`<span class="error" id="${id}-error" role="alert">${this.message}</span>` : ''}
    `;
  }
}
