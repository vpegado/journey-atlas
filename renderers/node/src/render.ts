// Turns a step's view, as the engine returns it, into HTML made of design system elements.
// Which prop becomes an attribute, a slot or text content comes from the host's mapping.
import { formatValue } from './format.ts';
import type { Format } from './format.ts';
import type { WebMapping } from './mapping.ts';
import type { Messages } from './messages.ts';

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

export interface ViewNode {
  component: string;
  props?: { [name: string]: Json };
  children?: ViewNode[];
}

export interface RenderContext {
  /** The host design system's elements for each component. */
  mapping: WebMapping;
  messages: Messages;
  locale: string;
  /** The instance's context, for prefilled values and summary items. */
  context: { [key: string]: Json };
  /** The actions the engine offers now; buttons for any other action are left out. */
  actions: ReadonlySet<string>;
  /** Field errors by bind path, already in the user's language. */
  errors?: ReadonlyMap<string, string>;
  /** Called for parts of a view this renderer cannot show. */
  warn?: (text: string) => void;
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c]!);
}

const isObject = (v: Json | undefined): v is { [key: string]: Json } => typeof v === 'object' && v !== null && !Array.isArray(v);

export function getPath(obj: Json | undefined, path: string): Json | undefined {
  let cur = obj;
  for (const part of path.split('.')) {
    if (!isObject(cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

/** A field's stored value as its `value` attribute: text as is, everything else as JSON. */
function valueAttribute(value: Json | undefined): string | null {
  if (value === undefined || value === null) return null;
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function attribute(name: string, value: Json | undefined): string {
  if (value === undefined || value === null || value === false) return '';
  if (value === true) return ` ${name}`;
  return ` ${name}="${escapeHtml(typeof value === 'string' ? value : JSON.stringify(value))}"`;
}

const componentName = (ref: string) => ref.split('@')[0]!;

export type Tone = 'info' | 'warning' | 'critical';

/**
 * A notice from the renderer itself, such as a conflict or an error, as the design system's
 * `Notice` component with its `tone` and `message` props, or as a plain element without one.
 */
export function renderNotice(tone: Tone, text: string, ctx: RenderContext, extra = '', slot?: string): string {
  const notice = ctx.mapping.Notice;
  if (notice?.props.tone && notice.props.message) {
    return renderNode({ component: 'Notice', props: { tone, message: text } }, ctx, slot, extra);
  }
  return `<div role="${tone === 'info' ? 'status' : 'alert'}" class="atlas-notice" data-tone="${tone}"${attribute('slot', slot)}${extra}>${escapeHtml(text)}</div>`;
}

/**
 * Renders one node and everything under it. `slot` places it in a parent's named slot, and
 * `extra` adds attributes, such as `data-step` on a step's root element.
 */
export function renderNode(node: ViewNode, ctx: RenderContext, slot?: string, extra = ''): string {
  const name = componentName(node.component);
  const mapping = Object.hasOwn(ctx.mapping, name) ? ctx.mapping[name] : undefined;
  if (!mapping) {
    ctx.warn?.(`no web mapping for component "${node.component}"`);
    return renderNotice('warning', ctx.messages.text('unsupported', ctx.locale), ctx, extra, slot);
  }
  const props = node.props ?? {};

  // An element for an action the engine does not offer, because its guard fails, is left out.
  let actionAttr = '';
  for (const [prop, m] of Object.entries(mapping.props)) {
    if (!('action' in m && m.action) || props[prop] === undefined) continue;
    if (!ctx.actions.has(String(props[prop]))) return '';
    actionAttr += attribute('data-action', String(props[prop]));
  }

  let attrs = attribute('slot', slot) + extra;
  if (mapping.layout && /(^|\s)data-step(\s|$)/.test(extra)) attrs += attribute('data-layout', mapping.layout);
  let content = '';
  let slotted = '';
  for (const [prop, value] of Object.entries(props)) {
    const m = mapping.props[prop];
    if (!m) {
      ctx.warn?.(`${name} has no web mapping for prop "${prop}"`);
      continue;
    }
    if ('attribute' in m) {
      // A context path, such as a QR code's: the attribute gets the value found there.
      const shown = m.fromContext && typeof value === 'string' ? (getPath(ctx.context, value) ?? null) : value;
      attrs += attribute(m.attribute, shown);
    }
    else if ('content' in m && m.fromContext && typeof value === 'string') {
      // A context path: the text is the value found there, formatted for the locale.
      const currency = typeof props.currency === 'string' ? props.currency : undefined;
      content += escapeHtml(formatValue(getPath(ctx.context, value), props.format as Format | undefined, ctx.locale, currency));
    }
    else if ('content' in m) content += escapeHtml(typeof value === 'string' ? value : String(value));
    else if ('slot' in m && isObject(value)) slotted += renderNode(value as unknown as ViewNode, ctx, m.slot);
  }

  // Input fields start from the value stored in the context, and show the engine's field errors.
  if (mapping.props.bind && 'attribute' in mapping.props.bind && typeof props.bind === 'string') {
    attrs += attribute('value', valueAttribute(getPath(ctx.context, props.bind)));
    attrs += attribute('error', ctx.errors?.get(props.bind));
  }

  const children = mapping.children ? (node.children ?? []).map((child) => renderNode(child, ctx)).join('') : '';
  return `<${mapping.tag}${attrs}${actionAttr}>${content}${slotted}${children}</${mapping.tag}>`;
}

/** The heading of a view, for the page title. */
export function viewTitle(view: ViewNode | null): string | null {
  const props = view?.props ?? {};
  for (const key of ['title', 'message'] as const) {
    if (typeof props[key] === 'string') return props[key];
  }
  return null;
}
