import { formatMessage, parseMessage } from './icu.ts';
import type { MessageNode } from './icu.ts';
import type { Schemas } from './schemas.ts';
import type { Json, JsonObject, TextRef, ViewNode } from './types.ts';
import { getPath } from './util.ts';

interface Entry {
  locales: Record<string, MessageNode[]>;
  variants: Record<string, Record<string, MessageNode[]>>;
}

export interface Catalog {
  entries: Map<string, Entry>;
  errors: string[];
}

export interface ResolveOptions {
  locale: string;
  channel: string;
  context: JsonObject;
}

function parseInto(into: Record<string, MessageNode[]>, locale: string, text: unknown, label: string, errors: string[]): void {
  try {
    into[locale] = parseMessage(String(text));
  } catch (e) {
    errors.push(`${label}.${locale}: ${(e as Error).message}`);
  }
}

/** A copy catalog, as its JSON file holds it: key to `{ <locale>: text, variants?: { <channel>: { <locale>: text } } }`. */
export type CopyCatalog = Record<string, Record<string, unknown>>;

// Merges catalogs in order, a later one's key replacing an earlier one's, and parses every message
// once so syntax errors stop startup.
export function loadCatalog(catalogs: Iterable<CopyCatalog>): Catalog {
  const entries = new Map<string, Entry>();
  const errors: string[] = [];
  for (const json of catalogs) {
    for (const [key, entry] of Object.entries(json)) {
      const parsed: Entry = { locales: {}, variants: {} };
      for (const [locale, text] of Object.entries(entry)) {
        if (locale !== 'variants') parseInto(parsed.locales, locale, text, `copy ${key}`, errors);
      }
      const variants = (entry.variants ?? {}) as Record<string, Record<string, unknown>>;
      for (const [channel, byLocale] of Object.entries(variants)) {
        const into: Record<string, MessageNode[]> = {};
        for (const [locale, text] of Object.entries(byLocale)) {
          parseInto(into, locale, text, `copy ${key}.variants.${channel}`, errors);
        }
        parsed.variants[channel] = into;
      }
      entries.set(key, parsed);
    }
  }
  return { entries, errors };
}

export function parseAcceptLanguage(header: string | undefined): string[] {
  if (!header) return [];
  return header
    .split(',')
    .map((part, index) => {
      const [tag = '', ...params] = part.trim().split(';').map((s) => s.trim());
      let q = 1;
      for (const p of params) {
        const [k = '', v] = p.split('=');
        if (k.trim() === 'q') q = Number(v);
      }
      return { tag: tag.toLowerCase(), q: Number.isFinite(q) ? q : 0, index };
    })
    .filter((e) => e.tag && e.tag !== '*' && e.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index)
    .map((e) => e.tag);
}

export function negotiateLocale(header: string | undefined, supported: string[], defaultLocale: string): string {
  const lower = new Map(supported.map((s) => [s.toLowerCase(), s]));
  for (const tag of parseAcceptLanguage(header)) {
    const exact = lower.get(tag) ?? lower.get(tag.split('-')[0]!);
    if (exact) return exact;
  }
  return supported.includes(defaultLocale) ? defaultLocale : supported[0]!;
}

export class Copy {
  readonly catalog: Catalog;
  readonly defaultLocale: string;

  constructor(catalog: Catalog, defaultLocale: string) {
    this.catalog = catalog;
    this.defaultLocale = defaultLocale;
  }

  has(key: string): boolean {
    return this.catalog.entries.has(key);
  }

  hasLocale(key: string, locale: string): boolean {
    return Boolean(this.catalog.entries.get(key)?.locales[locale]);
  }

  text(ref: TextRef, { locale, channel, context }: ResolveOptions): string {
    const entry = this.catalog.entries.get(ref.key);
    const nodes = entry?.variants[channel]?.[locale] ?? entry?.locales[locale] ?? entry?.locales[this.defaultLocale];
    if (!nodes) return ref.key;
    const args: Record<string, Json | undefined> = {};
    for (const [name, path] of Object.entries(ref.args ?? {})) args[name] = getPath(context, path);
    return formatMessage(nodes, args);
  }

  // Returns a copy of the view with every text prop replaced by its resolved copy.
  resolveView(node: ViewNode, schemas: Schemas, opts: ResolveOptions): ViewNode {
    const schema = schemas.get(node.component)!;
    const out: ViewNode = { component: node.component };
    if (node.props) {
      const props: { [name: string]: Json } = {};
      for (const [name, value] of Object.entries(node.props)) {
        const spec = schema.props?.[name];
        if (spec?.type === 'text') props[name] = this.text(value as unknown as TextRef, opts);
        else if (spec?.component) props[name] = this.resolveView(value as unknown as ViewNode, schemas, opts) as unknown as Json;
        else props[name] = structuredClone(value);
      }
      out.props = props;
    }
    if (node.children) out.children = node.children.map((c) => this.resolveView(c, schemas, opts));
    return out;
  }
}
