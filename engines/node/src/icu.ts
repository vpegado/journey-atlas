// A subset of ICU MessageFormat: {name}, {name, plural, =N {..} one {..} other {..}} with #,
// and {name, select, a {..} other {..}}. Apostrophes are literal. See engines/README.md.
import type { Json } from './types.ts';

export type MessageNode =
  | string
  | { type: 'pound' }
  | { type: 'arg'; name: string }
  | { type: 'plural' | 'select'; name: string; cases: Record<string, MessageNode[]> };

export class MessageSyntaxError extends Error {}

interface Parser {
  text: string;
  i: number;
}

export function parseMessage(text: string): MessageNode[] {
  const p: Parser = { text, i: 0 };
  const nodes = parseNodes(p, false);
  if (p.i < text.length) throw new MessageSyntaxError(`unexpected "${text[p.i]}" at ${p.i}`);
  return nodes;
}

function parseNodes(p: Parser, inPlural: boolean): MessageNode[] {
  const nodes: MessageNode[] = [];
  let lit = '';
  const flush = () => {
    if (lit) {
      nodes.push(lit);
      lit = '';
    }
  };
  while (p.i < p.text.length) {
    const c = p.text[p.i];
    if (c === '}') break;
    if (c === '{') {
      flush();
      nodes.push(parseArgument(p));
      continue;
    }
    if (c === '#' && inPlural) {
      flush();
      nodes.push({ type: 'pound' });
      p.i++;
      continue;
    }
    lit += c;
    p.i++;
  }
  flush();
  return nodes;
}

function skipWs(p: Parser): void {
  while (p.i < p.text.length && /\s/.test(p.text[p.i]!)) p.i++;
}

function word(p: Parser): string {
  skipWs(p);
  const start = p.i;
  while (p.i < p.text.length && !/[\s{},]/.test(p.text[p.i]!)) p.i++;
  if (p.i === start) throw new MessageSyntaxError(`expected a name at ${start}`);
  return p.text.slice(start, p.i);
}

function expect(p: Parser, ch: string): void {
  skipWs(p);
  if (p.text[p.i] !== ch) throw new MessageSyntaxError(`expected "${ch}" at ${p.i}`);
  p.i++;
}

function parseArgument(p: Parser): MessageNode {
  expect(p, '{');
  const name = word(p);
  skipWs(p);
  if (p.text[p.i] === '}') {
    p.i++;
    return { type: 'arg', name };
  }
  expect(p, ',');
  const kind = word(p);
  if (kind !== 'plural' && kind !== 'select') throw new MessageSyntaxError(`unsupported argument type "${kind}"`);
  expect(p, ',');
  const cases: Record<string, MessageNode[]> = {};
  for (;;) {
    skipWs(p);
    if (p.i >= p.text.length) throw new MessageSyntaxError('unclosed argument');
    if (p.text[p.i] === '}') {
      p.i++;
      break;
    }
    const selector = word(p);
    expect(p, '{');
    cases[selector] = parseNodes(p, kind === 'plural');
    expect(p, '}');
  }
  if (!('other' in cases)) throw new MessageSyntaxError(`${kind} "${name}" needs an "other" case`);
  return { type: kind, name, cases };
}

/** Formats a value the same way in every engine: integral numbers without a decimal point. */
export function formatValue(v: Json | undefined): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(v);
}

export function formatMessage(nodes: MessageNode[], args: Record<string, Json | undefined>, pluralValue?: number): string {
  let out = '';
  for (const n of nodes) {
    if (typeof n === 'string') {
      out += n;
      continue;
    }
    if (n.type === 'pound') {
      out += formatValue(pluralValue);
      continue;
    }
    const v = args[n.name];
    if (v === undefined || v === null) {
      out += `{${n.name}}`;
      continue;
    }
    if (n.type === 'arg') out += formatValue(v);
    else if (n.type === 'select') out += formatMessage(n.cases[formatValue(v)] ?? n.cases.other!, args, pluralValue);
    else {
      const num = Number(v);
      const chosen = n.cases[`=${num}`] ?? (num === 1 ? n.cases.one : undefined) ?? n.cases.other!;
      out += formatMessage(chosen, args, num);
    }
  }
  return out;
}
