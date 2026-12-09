// Turns a step's view, as the engine returns it, into HTML made of design system elements.
// Which prop becomes an attribute, a slot or text content comes from the design system's mapping.
import { WEB_MAPPING } from '../../design-system/web/src/mapping.ts';
import { formatValue } from './format.ts';
import type { Format } from './format.ts';
import { message } from './messages.ts';

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

export interface ViewNode {
  component: string;
  props?: { [name: string]: Json };
  children?: ViewNode[];
}

export interface RenderContext {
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

/**
 * Renders one node and everything under it. `slot` places it in a parent's named slot, and
 * `extra` adds attributes, such as `data-step` on a step's root element.
 */
export function renderNode(node: ViewNode, ctx: RenderContext, slot?: string, extra = ''): string {
  const name = componentName(node.component);
  const mapping = WEB_MAPPING[name];
  if (!mapping) {
    ctx.warn?.(`no web mapping for component "${node.component}"`);
    return `<ds-notice tone="warning"${attribute('slot', slot)}${extra}>${escapeHtml(message('unsupported', ctx.locale))}</ds-notice>`;
  }
  const props = node.props ?? {};

  // A button for an action the engine does not offer, because its guard fails, is left out.
  if (name === 'Button' && !ctx.actions.has(String(props.action))) return '';

  let attrs = attribute('slot', slot) + extra;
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
    else if ('content' in m) content += escapeHtml(typeof value === 'string' ? value : String(value));
    else if ('slot' in m && isObject(value)) slotted += renderNode(value as unknown as ViewNode, ctx, m.slot);
  }

  // Input fields start from the value stored in the context, and show the engine's field errors.
  if (mapping.props.bind && 'attribute' in mapping.props.bind && typeof props.bind === 'string') {
    attrs += attribute('value', valueAttribute(getPath(ctx.context, props.bind)));
    attrs += attribute('error', ctx.errors?.get(props.bind));
  }

  if (name === 'SummaryItem' && typeof props.value === 'string') {
    const currency = typeof props.currency === 'string' ? props.currency : undefined;
    content = escapeHtml(formatValue(getPath(ctx.context, props.value), props.format as Format | undefined, ctx.locale, currency));
  }

  const children = mapping.children ? (node.children ?? []).map((child) => renderNode(child, ctx)).join('') : '';
  return `<${mapping.tag}${attrs}>${content}${slotted}${children}</${mapping.tag}>`;
}

/** The heading of a view, for the page title. */
export function viewTitle(view: ViewNode | null): string | null {
  const props = view?.props ?? {};
  for (const key of ['title', 'message'] as const) {
    if (typeof props[key] === 'string') return props[key];
  }
  return null;
}
