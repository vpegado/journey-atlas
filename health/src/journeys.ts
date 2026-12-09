// Reads journey files and lists every transition a journey can make, as analytics records them:
// (state, event, state it rests in). Decision states are followed to where they can lead, because
// an instance never rests in one.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

type Obj = { [key: string]: unknown };
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export interface JourneyFile {
  id: string;
  name: string;
  version: number;
  tier: string | null;
  health: unknown;
  raw: Obj;
}

export function readJourneys(dirs: string[]): JourneyFile[] {
  const out: JourneyFile[] = [];
  for (const dir of dirs) {
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
      const raw = JSON.parse(readFileSync(join(dir, file), 'utf8')) as Obj;
      out.push({
        id: String(raw.id),
        name: typeof raw.name === 'string' ? raw.name : String(raw.id),
        version: Number(raw.version),
        tier: typeof raw.tier === 'string' ? raw.tier : null,
        health: raw.health,
        raw,
      });
    }
  }
  return out;
}

export interface Edge {
  from: string | null;
  event: string;
  to: string;
}

export const edgeKey = (e: Edge) => `${e.from ?? ''}|${e.event}|${e.to}`;

const targetOf = (t: unknown): string | null => (typeof t === 'string' ? t : isObj(t) && typeof t.target === 'string' ? t.target : null);
const onErrorOf = (t: unknown): string | null => (isObj(t) && typeof t.onError === 'string' ? t.onError : null);

/** Every transition the journey can make, including its start. */
export function transitions(journey: JourneyFile): Edge[] {
  const machine = isObj(journey.raw.machine) ? journey.raw.machine : {};
  const states = isObj(machine.states) ? machine.states : {};
  const anyState = isObj(machine.anyState) ? machine.anyState : {};
  const isFinal = (name: string) => isObj(states[name]) && (states[name] as Obj).type === 'final';

  // The states a target can rest in: itself, or wherever its decision can lead.
  const restsIn = (name: string, seen = new Set<string>()): string[] => {
    const s = states[name];
    if (!isObj(s) || !Array.isArray(s.always)) return [name];
    if (seen.has(name)) return [];
    seen.add(name);
    return [...new Set(s.always.flatMap((t) => (targetOf(t) ? restsIn(targetOf(t)!, seen) : [])))];
  };

  const edges = new Map<string, Edge>();
  const add = (from: string | null, event: string, target: string | null) => {
    if (target === null) return;
    for (const to of restsIn(target)) {
      const edge = { from, event, to };
      edges.set(edgeKey(edge), edge);
    }
  };
  if (typeof machine.initial === 'string') add(null, 'start', machine.initial);
  for (const [name, s] of Object.entries(states)) {
    if (!isObj(s) || isFinal(name) || Array.isArray(s.always)) continue;
    const on = isObj(s.on) ? s.on : {};
    for (const [event, t] of Object.entries(on)) {
      add(name, event, targetOf(t));
      add(name, event, onErrorOf(t));
    }
    for (const [event, t] of Object.entries(anyState)) {
      if (event in on) continue;
      add(name, event, targetOf(t));
      add(name, event, onErrorOf(t));
    }
  }
  return [...edges.values()];
}
