// A journey's flow chart, as inline SVG drawn on the server: states grouped by stage, laid out by
// dagre, with each state a link to its page. Transitions from any step are left out, because
// they would draw an edge from every state; the inspector lists them beside the chart.
import { Graph, layout } from '@dagrejs/dagre';
import type { Edge as GraphEdge } from '@dagrejs/dagre';
import type { DefinitionState, JourneyDefinition } from './engine.ts';
import { escapeHtml } from './render.ts';

export interface FlowOptions {
  /** The page of a state. */
  href: (state: string) => string;
  /** The chart's title, for assistive technology. */
  title: string;
  /** What the chart shows, for assistive technology. */
  description: string;
  /** Words on the chart: an `always` entry without a guard, and an `onError` or `onLoadError` edge. */
  words: { otherwise: string; onError: string; onLoadError: string };
}

type NodeKind = 'step' | 'decision' | 'call' | 'final' | 'start';
type EdgeKind = 'event' | 'decision' | 'error';

interface Node {
  width: number;
  height: number;
  x?: number;
  y?: number;
  kind?: NodeKind;
  lines?: string[];
  cluster?: string;
}

interface Edge {
  width: number;
  height: number;
  x?: number;
  y?: number;
  points?: { x: number; y: number }[];
  kind: EdgeKind;
  lines: string[];
}

const h = escapeHtml;

// Labels are set in a monospace font, so their size can be estimated without measuring text.
const NODE_FONT = 13;
const EDGE_FONT = 11;
const CHAR = 0.62;
const textWidth = (text: string, size: number) => Math.ceil(text.length * size * CHAR);
const START = '\u0000start';
const round = (n: number) => Math.round(n * 10) / 10;

/** What a state is: a step to show, a decision, a call of another journey, or an end. */
export function kindOf(state: DefinitionState): 'final' | 'decision' | 'call' | 'step' {
  return state.type === 'final' ? 'final' : state.always ? 'decision' : state.call ? 'call' : 'step';
}

function nodeOf(name: string, state: DefinitionState): Node {
  const kind = kindOf(state);
  const second = kind === 'final' ? (state.outcome ?? '') : kind === 'call' ? state.call!.journey : kind === 'step' ? (state.view?.component.split('@')[0] ?? '') : '';
  const lines = second ? [name, second] : [name];
  const text = Math.max(...lines.map((l) => textWidth(l, NODE_FONT)));
  if (kind === 'decision') return { kind, lines, width: Math.round(text * 1.6) + 40, height: 64 };
  return { kind, lines, width: text + (kind === 'call' ? 44 : 32), height: lines.length === 2 ? 48 : 36 };
}

function edgeOf(kind: EdgeKind, lines: string[]): Edge {
  const width = lines.length ? Math.max(...lines.map((l) => textWidth(l, EDGE_FONT))) + 8 : 0;
  return { kind, lines, width, height: lines.length ? lines.length * 14 + 4 : 0 };
}

/** A smooth path through dagre's points: straight at the ends, curved through the bends. */
function pathOf(points: { x: number; y: number }[]): string {
  const [first, ...rest] = points;
  if (!first) return '';
  let d = `M${round(first.x)},${round(first.y)}`;
  for (let i = 0; i < rest.length - 1; i++) {
    const p = rest[i]!;
    const next = rest[i + 1]!;
    d += ` Q${round(p.x)},${round(p.y)} ${round((p.x + next.x) / 2)},${round((p.y + next.y) / 2)}`;
  }
  const last = rest.at(-1);
  return last ? `${d} L${round(last.x)},${round(last.y)}` : d;
}

/** A transition from a state back to itself: a loop on the node's right side, towards its label. */
function loopOf(n: Node): string {
  const right = (n.x ?? 0) + n.width / 2;
  const y = n.y ?? 0;
  return `M${round(right)},${round(y - 8)} C${round(right + 36)},${round(y - 28)} ${round(right + 36)},${round(y + 28)} ${round(right + 2)},${round(y + 9)}`;
}

function textLines(lines: string[], x: number, y: number, size: number, classes: string[]): string {
  const top = y - ((lines.length - 1) * (size + 3)) / 2;
  return lines
    .map((line, i) => `<text x="${round(x)}" y="${round(top + i * (size + 3))}" class="${classes[i] ?? classes.at(-1)}">${h(line)}</text>`)
    .join('');
}

/** The flow chart of a journey's states and transitions, as an `<svg>` element. */
export function flowChart(def: JourneyDefinition, opts: FlowOptions): string {
  const g = new Graph<Record<string, unknown>, Node, Edge>({ compound: true, multigraph: true });
  g.setGraph({ rankdir: 'TB', nodesep: 32, ranksep: 48, edgesep: 16, marginx: 16, marginy: 16 });
  g.setDefaultEdgeLabel(() => edgeOf('event', []));

  const states = def.machine.states;
  const staged = new Map<string, string>();
  for (const stage of def.stages ?? []) {
    for (const name of stage.states) if (states[name] && !staged.has(name)) staged.set(name, stage.id);
  }
  for (const stage of def.stages ?? []) {
    if (![...staged.values()].includes(stage.id)) continue;
    g.setNode(`stage:${stage.id}`, { width: 0, height: 0, lines: [stage.id] });
  }
  for (const [name, state] of Object.entries(states)) {
    g.setNode(name, nodeOf(name, state));
    const stage = staged.get(name);
    if (stage) g.setParent(name, `stage:${stage}`);
  }
  if (states[def.machine.initial]) {
    g.setNode(START, { kind: 'start', width: 12, height: 12 });
    g.setEdge(START, def.machine.initial, edgeOf('event', []), 'start');
  }

  for (const [name, state] of Object.entries(states)) {
    for (const [event, tr] of Object.entries(state.on ?? {})) {
      if (!states[tr.target]) continue;
      const lines = [tr.guard ? `${event} [${tr.guard}]` : event, ...(tr.invoke ? [`(${tr.invoke})`] : [])];
      g.setEdge(name, tr.target, edgeOf('event', lines), `on:${event}`);
      if (tr.onError && states[tr.onError]) g.setEdge(name, tr.onError, edgeOf('error', [`${event}: ${opts.words.onError}`]), `error:${event}`);
    }
    (state.always ?? []).forEach((tr, i) => {
      if (states[tr.target]) g.setEdge(name, tr.target, edgeOf('decision', [tr.guard ? `[${tr.guard}]` : opts.words.otherwise]), `always:${i}`);
    });
    for (const [outcome, tr] of Object.entries(state.call?.on ?? {})) {
      if (states[tr.target]) g.setEdge(name, tr.target, edgeOf('event', [outcome]), `call:${outcome}`);
    }
    if (state.call && states[state.call.onError]) g.setEdge(name, state.call.onError, edgeOf('error', [opts.words.onError]), 'call-error');
    if (state.onLoadError && states[state.onLoadError]) g.setEdge(name, state.onLoadError, edgeOf('error', [opts.words.onLoadError]), 'load-error');
  }

  layout(g);
  const graph = g.graph() as { width?: number; height?: number };
  const width = Math.ceil(graph.width ?? 0);
  const height = Math.ceil(graph.height ?? 0);

  const clusters = g.nodes().filter((id: string) => id.startsWith('stage:')).map((id: string) => {
    const n = g.node(id);
    const x = (n.x ?? 0) - n.width / 2;
    const y = (n.y ?? 0) - n.height / 2;
    return `<g class="flow-stage"><rect x="${round(x)}" y="${round(y)}" width="${round(n.width)}" height="${round(n.height)}" rx="12"></rect>` +
      `<text x="${round(x + 10)}" y="${round(y + 14)}">${h(n.lines?.[0] ?? '')}</text></g>`;
  });

  const edges = g.edges().map((e: GraphEdge) => {
    const label = g.edge(e);
    const marker = label.kind === 'error' ? 'atlas-flow-arrow-error' : 'atlas-flow-arrow';
    const d = e.v === e.w ? loopOf(g.node(e.v)) : pathOf(label.points ?? []);
    const path = `<path d="${d}" marker-end="url(#${marker})"></path>`;
    const text = label.lines.length && label.x !== undefined && label.y !== undefined
      ? `<rect class="flow-label-bg" x="${round(label.x - label.width / 2)}" y="${round(label.y - label.height / 2)}" width="${round(label.width)}" height="${round(label.height)}" rx="3"></rect>` +
        textLines(label.lines, label.x, label.y + 4, EDGE_FONT, ['flow-label', 'flow-invoke'])
      : '';
    return `<g class="flow-edge" data-kind="${label.kind}">${path}${text}</g>`;
  });

  const nodes = Object.keys(states).map((name) => {
    const n = g.node(name);
    const x = n.x ?? 0;
    const y = n.y ?? 0;
    const left = x - n.width / 2;
    const top = y - n.height / 2;
    let shape: string;
    if (n.kind === 'decision') {
      shape = `<polygon points="${round(x)},${round(top)} ${round(left + n.width)},${round(y)} ${round(x)},${round(top + n.height)} ${round(left)},${round(y)}"></polygon>`;
    } else {
      shape = `<rect x="${round(left)}" y="${round(top)}" width="${n.width}" height="${n.height}" rx="8"></rect>`;
      // A call: another journey runs inside it, as the bars at its sides say.
      if (n.kind === 'call') shape += [left + 6, left + n.width - 6].map((bar) => `<path class="flow-inner" d="M${round(bar)},${round(top)} V${round(top + n.height)}"></path>`).join('');
      if (n.kind === 'final') shape += `<rect class="flow-inner" x="${round(left + 4)}" y="${round(top + 4)}" width="${n.width - 8}" height="${n.height - 8}" rx="5"></rect>`;
    }
    const label = (n.lines ?? [name]).join(', ');
    return `<a href="${h(opts.href(name))}" class="flow-node" data-kind="${n.kind}" aria-label="${h(label)}">${shape}${textLines(n.lines ?? [name], x, y + 4, NODE_FONT, ['flow-name', 'flow-detail'])}</a>`;
  });

  const start = g.hasNode(START) ? (() => {
    const n = g.node(START);
    return `<circle class="flow-start" cx="${round(n.x ?? 0)}" cy="${round(n.y ?? 0)}" r="6"></circle>`;
  })() : '';

  return `<svg class="flow-chart" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="group" aria-labelledby="atlas-flow-title atlas-flow-desc">
<title id="atlas-flow-title">${h(opts.title)}</title>
<desc id="atlas-flow-desc">${h(opts.description)}</desc>
<defs>
<marker id="atlas-flow-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z"></path></marker>
<marker id="atlas-flow-arrow-error" class="flow-error" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z"></path></marker>
</defs>
${clusters.join('\n')}
${edges.join('\n')}
${start}
${nodes.join('\n')}
</svg>`;
}
