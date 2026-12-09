// A subset of ICU MessageFormat: {name}, {name, plural, =N {..} one {..} other {..}} with #,
// and {name, select, a {..} other {..}}. Apostrophes are literal. See engines/README.md.

export class MessageSyntaxError extends Error {}

export function parseMessage(text) {
  const p = { text, i: 0 };
  const nodes = parseNodes(p, false);
  if (p.i < text.length) throw new MessageSyntaxError(`unexpected "${text[p.i]}" at ${p.i}`);
  return nodes;
}

function parseNodes(p, inPlural) {
  const nodes = [];
  let lit = '';
  const flush = () => { if (lit) { nodes.push(lit); lit = ''; } };
  while (p.i < p.text.length) {
    const c = p.text[p.i];
    if (c === '}') break;
    if (c === '{') { flush(); nodes.push(parseArgument(p)); continue; }
    if (c === '#' && inPlural) { flush(); nodes.push({ type: 'pound' }); p.i++; continue; }
    lit += c;
    p.i++;
  }
  flush();
  return nodes;
}

function skipWs(p) { while (p.i < p.text.length && /\s/.test(p.text[p.i])) p.i++; }

function word(p) {
  skipWs(p);
  const start = p.i;
  while (p.i < p.text.length && !/[\s{},]/.test(p.text[p.i])) p.i++;
  if (p.i === start) throw new MessageSyntaxError(`expected a name at ${start}`);
  return p.text.slice(start, p.i);
}

function expect(p, ch) {
  skipWs(p);
  if (p.text[p.i] !== ch) throw new MessageSyntaxError(`expected "${ch}" at ${p.i}`);
  p.i++;
}

function parseArgument(p) {
  expect(p, '{');
  const name = word(p);
  skipWs(p);
  if (p.text[p.i] === '}') { p.i++; return { type: 'arg', name }; }
  expect(p, ',');
  const kind = word(p);
  if (kind !== 'plural' && kind !== 'select') throw new MessageSyntaxError(`unsupported argument type "${kind}"`);
  expect(p, ',');
  const cases = {};
  for (;;) {
    skipWs(p);
    if (p.text[p.i] === '}') { p.i++; break; }
    const selector = word(p);
    expect(p, '{');
    cases[selector] = parseNodes(p, kind === 'plural');
    expect(p, '}');
  }
  if (!('other' in cases)) throw new MessageSyntaxError(`${kind} "${name}" needs an "other" case`);
  return { type: kind, name, cases };
}

export function formatValue(v) {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(v);
  if (typeof v === 'boolean') return String(v);
  return JSON.stringify(v);
}

export function formatMessage(nodes, args, pluralValue) {
  let out = '';
  for (const n of nodes) {
    if (typeof n === 'string') out += n;
    else if (n.type === 'pound') out += formatValue(pluralValue);
    else {
      const v = args[n.name];
      if (v === undefined || v === null) { out += `{${n.name}}`; continue; }
      if (n.type === 'arg') out += formatValue(v);
      else if (n.type === 'select') out += formatMessage(n.cases[String(v)] ?? n.cases.other, args, pluralValue);
      else {
        const num = Number(v);
        const exact = n.cases[`=${num}`];
        const chosen = exact ?? (num === 1 && n.cases.one) ?? n.cases.other;
        out += formatMessage(chosen || n.cases.other, args, num);
      }
    }
  }
  return out;
}
