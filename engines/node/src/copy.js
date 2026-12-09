import { readFileSync } from 'node:fs';
import { parseMessage, formatMessage, MessageSyntaxError } from './icu.js';
import { getPath, isPlainObject } from './util.js';

// Loads and merges catalog files, and parses every message once so syntax errors stop startup.
export function loadCatalog(files) {
  const entries = new Map();
  const errors = [];
  for (const file of files) {
    const json = JSON.parse(readFileSync(file, 'utf8'));
    for (const [key, entry] of Object.entries(json)) {
      const parsed = { locales: {}, variants: {} };
      for (const [locale, text] of Object.entries(entry)) {
        if (locale === 'variants') continue;
        try { parsed.locales[locale] = parseMessage(text); } catch (e) { errors.push(`copy ${key}.${locale}: ${e.message}`); }
      }
      for (const [channel, byLocale] of Object.entries(entry.variants ?? {})) {
        parsed.variants[channel] = {};
        for (const [locale, text] of Object.entries(byLocale)) {
          try { parsed.variants[channel][locale] = parseMessage(text); } catch (e) { errors.push(`copy ${key}.variants.${channel}.${locale}: ${e.message}`); }
        }
      }
      entries.set(key, parsed);
    }
  }
  return { entries, errors };
}

export function parseAcceptLanguage(header) {
  if (!header) return [];
  return header
    .split(',')
    .map((part, index) => {
      const [tag, ...params] = part.trim().split(';').map((s) => s.trim());
      let q = 1;
      for (const p of params) {
        const [k, v] = p.split('=');
        if (k.trim() === 'q') q = Number(v);
      }
      return { tag: tag.toLowerCase(), q: Number.isFinite(q) ? q : 0, index };
    })
    .filter((e) => e.tag && e.tag !== '*' && e.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index)
    .map((e) => e.tag);
}

export function negotiateLocale(header, supported, defaultLocale) {
  const lower = new Map(supported.map((s) => [s.toLowerCase(), s]));
  for (const tag of parseAcceptLanguage(header)) {
    if (lower.has(tag)) return lower.get(tag);
    const language = tag.split('-')[0];
    if (lower.has(language)) return lower.get(language);
  }
  return supported.includes(defaultLocale) ? defaultLocale : supported[0];
}

export class Copy {
  constructor(catalog, defaultLocale) {
    this.catalog = catalog;
    this.defaultLocale = defaultLocale;
  }

  has(key) { return this.catalog.entries.has(key); }

  hasLocale(key, locale) { return Boolean(this.catalog.entries.get(key)?.locales[locale]); }

  text(ref, { locale, channel, context }) {
    const entry = this.catalog.entries.get(ref.key);
    const nodes =
      entry?.variants[channel]?.[locale] ?? entry?.locales[locale] ?? entry?.locales[this.defaultLocale];
    if (!nodes) return ref.key;
    const args = {};
    for (const [name, path] of Object.entries(ref.args ?? {})) args[name] = getPath(context, path);
    return formatMessage(nodes, args);
  }

  // Returns a copy of the view with every text prop replaced by its resolved copy.
  resolveView(node, schemas, opts) {
    const schema = schemas.get(node.component);
    const out = { component: node.component };
    if (node.props) {
      out.props = {};
      for (const [name, value] of Object.entries(node.props)) {
        const spec = schema.props[name];
        if (spec.type === 'text') out.props[name] = this.text(value, opts);
        else if (spec.component) out.props[name] = this.resolveView(value, schemas, opts);
        else out.props[name] = structuredClone(value);
      }
    }
    if (node.children) out.children = node.children.map((c) => this.resolveView(c, schemas, opts));
    return out;
  }
}

export { MessageSyntaxError, isPlainObject };
