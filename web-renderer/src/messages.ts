// The renderer's own copy: notices and errors that come from the renderer, not from a journey.
// Journey copy arrives already resolved from the engine. A host can add languages and change any
// text with the renderer's `messages` option.

export const DEFAULT_MESSAGES = {
  en: {
    journeys: 'Journeys',
    start: 'Start',
    conflict: 'This step changed in another window or tab. Here is where the journey is now.',
    invalidInput: 'Check the highlighted fields.',
    guardFailed: 'Some details are missing or not valid. Check them and try again.',
    notAllowed: "That can't be done at this step.",
    finished: 'This journey has already ended.',
    ended: 'This journey has ended.',
    notFound: "We couldn't find that page.",
    unavailable: "The service isn't responding. Try again in a moment.",
    offline: "We couldn't reach the service. Check your connection and try again.",
    unsupported: "Part of this step can't be shown here.",
    'field.required': 'Fill in this field.',
    'field.number': 'Enter a number.',
    'field.date': 'Enter a date.',
    'field.invalid': "This value can't be used.",
  },
  sv: {
    journeys: 'Resor',
    start: 'Starta',
    conflict: 'Steget ändrades i ett annat fönster eller en annan flik. Så här ser resan ut nu.',
    invalidInput: 'Kontrollera de markerade fälten.',
    guardFailed: 'Några uppgifter saknas eller är ogiltiga. Kontrollera dem och försök igen.',
    notAllowed: 'Det går inte att göra i det här steget.',
    finished: 'Den här resan är redan avslutad.',
    ended: 'Den här resan har avslutats.',
    notFound: 'Vi hittade inte sidan.',
    unavailable: 'Tjänsten svarar inte. Försök igen om en stund.',
    offline: 'Det gick inte att nå tjänsten. Kontrollera anslutningen och försök igen.',
    unsupported: 'En del av steget kan inte visas här.',
    'field.required': 'Fyll i fältet.',
    'field.number': 'Ange ett tal.',
    'field.date': 'Ange ett datum.',
    'field.invalid': 'Värdet kan inte användas.',
  },
} as const;

export type MessageKey = keyof (typeof DEFAULT_MESSAGES)['en'];

/** Texts by language, then by key. A language may leave keys out: they fall back to English. */
export type MessageOverrides = Record<string, Partial<Record<MessageKey, string>>>;

export class Messages {
  /** The languages the renderer has text in, for pages that have no journey locale. */
  readonly locales: readonly string[];
  private readonly table: Record<string, Partial<Record<MessageKey, string>>>;

  constructor(overrides: MessageOverrides = {}) {
    this.table = {};
    for (const source of [DEFAULT_MESSAGES as MessageOverrides, overrides]) {
      for (const [locale, texts] of Object.entries(source)) {
        const lang = locale.toLowerCase();
        this.table[lang] = { ...this.table[lang], ...texts };
      }
    }
    this.locales = Object.keys(this.table);
  }

  /** The renderer's text for a key, in the locale's language, falling back to English. */
  text(key: MessageKey, locale: string): string {
    const lang = locale.toLowerCase();
    return this.table[lang]?.[key] ?? this.table[lang.split('-')[0]!]?.[key] ?? this.table.en?.[key] ?? DEFAULT_MESSAGES.en[key];
  }

  /** Turns an engine field error, which is English for developers, into text for the user. */
  field(engineMessage: string, locale: string): string {
    if (engineMessage === 'is required') return this.text('field.required', locale);
    if (engineMessage === 'must be a number') return this.text('field.number', locale);
    if (engineMessage.startsWith('must be a date')) return this.text('field.date', locale);
    return this.text('field.invalid', locale);
  }

  /** Picks the renderer's locale from Accept-Language, for pages that have no journey locale. */
  pick(acceptLanguage: string | undefined): string {
    for (const part of (acceptLanguage ?? '').split(',')) {
      const tag = part.split(';')[0]!.trim().toLowerCase();
      if (this.table[tag]) return tag;
      if (this.table[tag.split('-')[0]!]) return tag.split('-')[0]!;
    }
    return 'en';
  }
}
