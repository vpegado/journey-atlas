// Types shared across the engine. Journey files and request bodies are untyped JSON until validated.
import type { AnyStateMachine } from 'xstate';
import type { Health } from './health.ts';

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

/** A view node after validation against the component schemas. */
export interface ViewNode {
  component: string;
  props?: { [name: string]: Json };
  children?: ViewNode[];
}

/** A text prop: a copy key, with optional arguments read from the context by path. */
export interface TextRef {
  key: string;
  args?: { [name: string]: string };
}

export interface Transition {
  target: string;
  guard: string | null;
  invoke: string | null;
  onError: string | null;
}

export interface Timer {
  event: string;
  after: number;
  target: string;
}

export interface Input {
  bind: string;
  type: string;
  required: boolean;
}

export interface State {
  name: string;
  final: boolean;
  outcome: string | null;
  view: ViewNode | null;
  on: Record<string, Transition>;
  /** A decision state's transitions, tried in order; null for every other state. */
  always: Transition[] | null;
  inputs: Input[];
}

export interface Journey {
  id: string;
  name: string;
  version: number;
  tier: string | null;
  channels: Json[];
  locales: string[];
  contextKeys: string[];
  initial: string;
  states: Record<string, State>;
  anyEvents: Record<string, Transition>;
  timers: Timer[];
  /** The health thresholds, by dimension; null when the journey has no health block. */
  health: Health | null;
  raw: JsonObject;
  machine: AnyStateMachine;
}

export interface Instance {
  id: string;
  journey: string;
  version: number;
  state: string;
  context: JsonObject;
  etag: number;
  final: boolean;
  outcome: string | null;
  timerEvent: string | null;
  timerDue: number | null;
}

export interface HistoryEntry {
  event: string;
  from: string | null;
  to: string;
  channel: string;
  at: string;
}

export interface AnalyticsEvent extends HistoryEntry {
  name: string;
  journey: string;
  journeyVersion: number;
  instance: string;
  outcome: string | null;
}

export type Guard = (context: JsonObject) => boolean;
/** The signal aborts when the engine stops waiting, after INVOKE_TIMEOUT_MS: pass it to fetch and the like. */
export type Service = (context: JsonObject, signal: AbortSignal) => Promise<JsonObject | undefined>;

export interface Registry {
  guards: Record<string, Guard>;
  services: Record<string, Service>;
}
