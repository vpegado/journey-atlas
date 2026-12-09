// Registers a browser-like DOM (happy-dom) as globals before any component module loads.
import { GlobalRegistrator } from '@happy-dom/global-registrator';

if (!('customElements' in globalThis)) GlobalRegistrator.register({ url: 'http://localhost/' });

const FLAGS = [
  'valueMissing', 'typeMismatch', 'patternMismatch', 'tooLong', 'tooShort',
  'rangeUnderflow', 'rangeOverflow', 'stepMismatch', 'badInput', 'customError',
] as const;

// happy-dom has no ElementInternals. This stand-in covers what the fields use; browsers have the real one.
class TestInternals {
  formValue: string | null = null;
  validity: ValidityState = { valid: true } as ValidityState;
  validationMessage = '';
  readonly host: HTMLElement;

  constructor(host: HTMLElement) {
    this.host = host;
  }

  get form(): HTMLFormElement | null {
    return this.host.closest('form');
  }

  setFormValue(value: string | null): void {
    this.formValue = value;
  }

  setValidity(flags: Partial<ValidityState>, message = ''): void {
    // Read each flag by name, as browsers do: a ValidityState keeps them as getters.
    const copy: Record<string, boolean> = {};
    for (const key of FLAGS) copy[key] = flags[key] === true;
    const invalid = FLAGS.some((key) => copy[key]);
    this.validity = { ...copy, valid: !invalid } as unknown as ValidityState;
    this.validationMessage = invalid ? message : '';
  }

  checkValidity(): boolean {
    return this.validity.valid;
  }
}

const proto = HTMLElement.prototype as unknown as { attachInternals?: (this: HTMLElement) => unknown };
if (typeof proto.attachInternals !== 'function') {
  proto.attachInternals = function () {
    return new TestInternals(this);
  };
}

/** Creates an element from HTML, attaches it, and waits for every ds-* element inside to render. */
export async function mount<T extends Element>(markup: string): Promise<T> {
  const host = document.createElement('div');
  host.innerHTML = markup.trim();
  document.body.append(host);
  const el = host.firstElementChild as T;
  const all = [el, ...el.querySelectorAll('*')];
  for (const node of all) await (node as unknown as { updateComplete?: Promise<unknown> }).updateComplete;
  return el;
}

export function cleanup(): void {
  document.body.innerHTML = '';
}
