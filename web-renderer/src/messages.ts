// The renderer's own copy: notices and errors that come from the renderer, not from a journey.
// Journey copy arrives already resolved from the engine.

const MESSAGES = {
  journeys: { en: 'Journeys', sv: 'Resor' },
  start: { en: 'Start', sv: 'Starta' },
  conflict: {
    en: 'This step changed in another window or tab. Here is where the journey is now.',
    sv: 'Steget ändrades i ett annat fönster eller en annan flik. Så här ser resan ut nu.',
  },
  invalidInput: { en: 'Check the highlighted fields.', sv: 'Kontrollera de markerade fälten.' },
  guardFailed: {
    en: 'Some details are missing or not valid. Check them and try again.',
    sv: 'Några uppgifter saknas eller är ogiltiga. Kontrollera dem och försök igen.',
  },
  notAllowed: { en: "That can't be done at this step.", sv: 'Det går inte att göra i det här steget.' },
  finished: { en: 'This journey has already ended.', sv: 'Den här resan är redan avslutad.' },
  ended: { en: 'This journey has ended.', sv: 'Den här resan har avslutats.' },
  notFound: { en: "We couldn't find that page.", sv: 'Vi hittade inte sidan.' },
  unavailable: {
    en: "The service isn't responding. Try again in a moment.",
    sv: 'Tjänsten svarar inte. Försök igen om en stund.',
  },
  unsupported: { en: "Part of this step can't be shown here.", sv: 'En del av steget kan inte visas här.' },
  'field.required': { en: 'Fill in this field.', sv: 'Fyll i fältet.' },
  'field.number': { en: 'Enter a number.', sv: 'Ange ett tal.' },
  'field.date': { en: 'Enter a date.', sv: 'Ange ett datum.' },
  'field.invalid': { en: "This value can't be used.", sv: 'Värdet kan inte användas.' },
} as const;

export type MessageKey = keyof typeof MESSAGES;
export const LOCALES = ['en', 'sv'] as const;

/** The renderer's text for a key, in the locale's language, falling back to English. */
export function message(key: MessageKey, locale: string): string {
  const entry: Record<string, string> = MESSAGES[key];
  return entry[locale] ?? entry[locale.split('-')[0]!] ?? entry.en!;
}

/** Turns an engine field error, which is English for developers, into text for the user. */
export function fieldMessage(engineMessage: string, locale: string): string {
  if (engineMessage === 'is required') return message('field.required', locale);
  if (engineMessage === 'must be a number') return message('field.number', locale);
  if (engineMessage.startsWith('must be a date')) return message('field.date', locale);
  return message('field.invalid', locale);
}

/** Picks the renderer's locale from Accept-Language, for pages that have no journey locale. */
export function pickLocale(acceptLanguage: string | undefined): string {
  for (const part of (acceptLanguage ?? '').split(',')) {
    const tag = part.split(';')[0]!.trim().toLowerCase().split('-')[0]!;
    if ((LOCALES as readonly string[]).includes(tag)) return tag;
  }
  return 'en';
}
