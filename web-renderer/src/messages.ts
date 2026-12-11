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
    'inspector.title': 'Journey inspector',
    'inspector.off': "The engine doesn't serve journey definitions. Start it with its inspector option on: INSPECTOR=true in this repository's hosts.",
    'inspector.journey': 'Journey',
    'inspector.version': 'Version',
    'inspector.tier': 'Tier',
    'inspector.lifecycle': 'Lifecycle',
    'inspector.owner': 'Owner',
    'inspector.health': 'Health',
    'inspector.persona': 'Persona',
    'inspector.goal': 'Goal',
    'inspector.trio': 'Trio',
    'inspector.channels': 'Channels',
    'inspector.locales': 'Languages',
    'inspector.examples': 'Examples',
    'inspector.states': 'States',
    'inspector.state': 'State',
    'inspector.kind': 'Kind',
    'inspector.view': 'View',
    'inspector.leadsTo': 'Leads to',
    'inspector.step': 'Step',
    'inspector.decision': 'Decision',
    'inspector.final': 'Final',
    'inspector.initial': 'initial',
    'inspector.stage': 'Stage',
    'inspector.noStage': 'Not in a stage',
    'inspector.anyState': 'From any step',
    'inspector.after': 'after',
    'inspector.previewOf': 'Preview of {state}',
    'inspector.example': 'Example',
    'inspector.emptyContext': 'Empty context',
    'inspector.width': 'Width',
    'inspector.narrow': 'Phone',
    'inspector.wide': 'Desktop',
    'inspector.show': 'Show',
    'inspector.noView': 'This state has no view.',
    'inspector.decisionNext': 'With this example, an instance moves on to',
    'inspector.waysOut': 'Ways out',
    'inspector.waysIn': 'Ways in',
    'inspector.event': 'Event',
    'inspector.guard': 'Guard',
    'inspector.holds': 'Holds on this example',
    'inspector.invoke': 'Side effect',
    'inspector.onError': 'On error',
    'inspector.checkRequired': 'Checks required fields',
    'inspector.load': 'Loads data',
    'inspector.onLoadError': 'if loading fails',
    'inspector.outcome': 'Outcome',
    'inspector.none': 'None',
    'inspector.yes': 'Yes',
    'inspector.no': 'No',
    'inspector.copy': 'Copy',
    'inspector.key': 'Key',
    'inspector.missing': 'Missing',
    'inspector.source': 'Source',
    'inspector.flow': 'Flow',
    'inspector.flowTitle': 'Flow of {journey}',
    'inspector.flowDescription': 'Every state with the transitions between them, grouped by stage. Each state links to its page, and the table of states below gives the same as text.',
    'inspector.otherwise': 'otherwise',
    'inspector.overview': 'Overview',
    'inspector.journeys': 'Journeys',
    'inspector.find': 'Find a journey or state',
    'inspector.noMatch': 'Nothing matches.',
    'inspector.openFrame': 'Open preview alone',
    'inspector.previewOptions': 'Preview options',
    'inspector.stateExamples': 'This state',
    'inspector.journeyExamples': 'The journey',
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
    'inspector.title': 'Resinspektör',
    'inspector.off': 'Motorn visar inga resedefinitioner. Starta den med granskning påslagen: INSPECTOR=true i det här repots värdar.',
    'inspector.journey': 'Resa',
    'inspector.version': 'Version',
    'inspector.tier': 'Nivå',
    'inspector.lifecycle': 'Livscykel',
    'inspector.owner': 'Ägare',
    'inspector.health': 'Hälsa',
    'inspector.persona': 'Persona',
    'inspector.goal': 'Mål',
    'inspector.trio': 'Trio',
    'inspector.channels': 'Kanaler',
    'inspector.locales': 'Språk',
    'inspector.examples': 'Exempel',
    'inspector.states': 'Tillstånd',
    'inspector.state': 'Tillstånd',
    'inspector.kind': 'Typ',
    'inspector.view': 'Vy',
    'inspector.leadsTo': 'Leder till',
    'inspector.step': 'Steg',
    'inspector.decision': 'Beslut',
    'inspector.final': 'Slut',
    'inspector.initial': 'första',
    'inspector.stage': 'Etapp',
    'inspector.noStage': 'Ingen etapp',
    'inspector.anyState': 'Från alla steg',
    'inspector.after': 'efter',
    'inspector.previewOf': 'Förhandsvisning av {state}',
    'inspector.example': 'Exempel',
    'inspector.emptyContext': 'Tom kontext',
    'inspector.width': 'Bredd',
    'inspector.narrow': 'Mobil',
    'inspector.wide': 'Dator',
    'inspector.show': 'Visa',
    'inspector.noView': 'Tillståndet har ingen vy.',
    'inspector.decisionNext': 'Med det här exemplet går en instans vidare till',
    'inspector.waysOut': 'Vägar ut',
    'inspector.waysIn': 'Vägar in',
    'inspector.event': 'Händelse',
    'inspector.guard': 'Villkor',
    'inspector.holds': 'Uppfyllt i exemplet',
    'inspector.invoke': 'Sidoeffekt',
    'inspector.onError': 'Vid fel',
    'inspector.checkRequired': 'Kontrollerar obligatoriska fält',
    'inspector.load': 'Hämtar data',
    'inspector.onLoadError': 'om hämtningen misslyckas',
    'inspector.outcome': 'Utfall',
    'inspector.none': 'Inga',
    'inspector.yes': 'Ja',
    'inspector.no': 'Nej',
    'inspector.copy': 'Texter',
    'inspector.key': 'Nyckel',
    'inspector.missing': 'Saknas',
    'inspector.source': 'Källa',
    'inspector.flow': 'Flöde',
    'inspector.flowTitle': 'Flödet i {journey}',
    'inspector.flowDescription': 'Alla tillstånd med övergångarna mellan dem, grupperade efter etapp. Varje tillstånd länkar till sin sida, och tabellen med tillstånd nedanför ger samma sak som text.',
    'inspector.otherwise': 'annars',
    'inspector.overview': 'Översikt',
    'inspector.journeys': 'Resor',
    'inspector.find': 'Sök resa eller tillstånd',
    'inspector.noMatch': 'Inget matchar.',
    'inspector.openFrame': 'Öppna förhandsvisningen ensam',
    'inspector.previewOptions': 'Inställningar för förhandsvisningen',
    'inspector.stateExamples': 'Det här tillståndet',
    'inspector.journeyExamples': 'Resan',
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
