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
  /** Whether the event needs the step's required fields filled. False for ways out, such as Back. */
  checkRequired: boolean;
}

export interface Timer {
  event: string;
  after: number;
  target: string;
  /** Whether a fallback step pauses it. False for a deadline outside the journey. */
  pausesOnFallback: boolean;
}

export interface Input {
  bind: string;
  type: string;
  required: boolean;
}

/** A context path a journey marks, which covers everything inside it. */
export interface Mark {
  path: string;
  level: 'personal' | 'sensitive';
}

/** What happens to an instance this many milliseconds after its last event: its marked values are removed, or all of it. */
export interface RetentionRule {
  after: number;
  redact: boolean;
}

/** Abandoned instances ended in the outcome `abandoned`, or still run with nothing left that would move them on. */
export interface Retention {
  finished: RetentionRule;
  abandoned: RetentionRule;
  /** How long a finished instance must be kept after its last event, whoever asks for it to be erased, and why; null when it need not be. */
  keep: { ms: number; reason: string } | null;
}

/** A context path left out of a step's answer, except for the paths inside it that the step names. */
export interface Withheld {
  path: string;
  except: string[];
}

export interface State {
  name: string;
  final: boolean;
  outcome: string | null;
  /** What the state is called, for a page title, as copy; null for none. */
  title: TextRef | null;
  view: ViewNode | null;
  on: Record<string, Transition>;
  /** A decision state's transitions, tried in order; null for every other state. */
  always: Transition[] | null;
  inputs: Input[];
  /** Context data providers that run, in order, whenever an instance comes to rest in this state. */
  load: string[];
  /** Where the instance goes instead when a provider in `load` fails; null to fail the transition. */
  onLoadError: string | null;
  /** On a final state: the journey an instance goes on to when it ends here; null for none. */
  then: Then | null;
  /** The journey an instance in this state calls and waits for; null for every other state. */
  call: Call | null;
}

/** A group of states for people, and the event, with values, that enters it from another stage. */
export interface Stage {
  id: string;
  states: string[];
  enter: { event: string; values: JsonObject } | null;
}

/** A journey to go on to, and its initial context: context path in it → context path in this one. */
export interface Then {
  journey: string;
  context: Record<string, string>;
}

/**
 * A journey a state calls: its initial context, as in Then, and where the caller goes for each
 * outcome it can end in, taking values from its context: path in the caller → path in the called.
 */
export interface Call extends Then {
  on: Record<string, { target: string; context: Record<string, string> }>;
  /** Where the caller goes when the journey cannot start, or ends in an outcome not in `on`. */
  onError: string;
}

export interface Journey {
  id: string;
  name: string;
  version: number;
  tier: string | null;
  channels: Json[];
  locales: string[];
  contextKeys: string[];
  /** The context paths a client may set when it starts an instance, each split into its keys. */
  startContext: string[][];
  /** The context paths marked personal or sensitive. */
  marks: Mark[];
  /** For each state, the sensitive values its view does not name, which its answers leave out. */
  withheld: Record<string, Withheld[]>;
  /** How long instances are kept; null for good. */
  retention: Retention | null;
  /** Where the journey is found in addresses: its `path`, or its id when it has none. */
  path: string;
  /** The stage each state is in; a state in no stage is left out. */
  stageOf: Record<string, string>;
  /** The journey's stages, in order. */
  stages: Stage[];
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
  /** While the timer is paused for a fallback step: the time it had left, in ms. Otherwise null. */
  timerLeft: number | null;
  /** While the step is a fallback: when it first was, in ms since 1970. Otherwise null. */
  fallbackSince: number | null;
  /** The instance this one went on to when it ended, from its final state's `then`; null for none. */
  next: InstanceRef | null;
  /** The instance this one called and waits for, while it is in a call state; otherwise null. */
  call: InstanceRef | null;
  /** The instance that called this one; null for none. */
  caller: InstanceRef | null;
  /** The session it was started in, or that of the instance that led to it; null when it has none. */
  session: string | null;
}

export interface InstanceRef {
  journey: string;
  id: string;
}

export interface HistoryEntry {
  event: string;
  from: string | null;
  to: string;
  channel: string;
  /** The app and its version from Journey-Client, such as atlas-sample-ios/1.4.0; null without it. */
  client: string | null;
  /** The session that acted, `system` for a timer, or null when the engine was not told. */
  actor: string | null;
  at: string;
}

/** Who a request comes from, as the host's `identify` found it. */
export interface Caller {
  /** The session's id: any text but `system`. Never the token that proves it, since history shows it. */
  session: string;
  /** The person signed in, by an id of the host's choosing; none while the session is anonymous. */
  user?: string | null;
  /**
   * What decides which version of a journey they start on while a candidate is released gradually,
   * such as a device's id. Default their user, or their session while it is anonymous.
   */
  key?: string | null;
}

/** A change to the share of new instances that start on a journey's candidate, and who made it and why. */
export interface ShareChange {
  /** In percent, from 0, which stops the candidate, to 100, with at most two decimals. */
  share: number;
  by: string;
  reason: string;
}

/** A journey's candidate version, and how much of its new instances it gets. */
export interface Release {
  journey: string;
  /** The current version, which the rest start on. */
  current: number;
  candidate: number;
  /** In percent; 0 until it is first set. */
  share: number;
  /** Every change, the latest first. */
  changes: (ShareChange & { at: string })[];
}

/** The session that acts or reads, as guards and side effects see it. */
export interface Session {
  id: string;
  /** The person signed in, or null while the session is anonymous. */
  user: string | null;
  /** When they last signed in, in milliseconds since 1970; null when the engine was not told, as when only `identify` names the user. */
  signedInAt: number | null;
  /** How strongly they signed in, in the host's own words, such as `bankid`; null when not told. */
  level: string | null;
}

/** A verified sign-in. */
export interface SignIn {
  /** The person, by an id of the host's choosing: the one `identify` uses for them. */
  user: string;
  level?: string | null;
}

/** The session that acts, which a side effect can sign in or out. Either is saved with the step, or not at all. */
export interface ActingSession extends Readonly<Session> {
  /** Signs the session in, or in again. Throws when it has another user, which fails the side effect unless caught. */
  signIn(signIn: SignIn): void;
  /** Ends the session: its later requests are refused, and its open change streams end. */
  signOut(): void;
}

/** What an access rule decides on. */
export interface AccessRequest {
  /** `read` for the step, its history and its changes; `fire` for an event. */
  action: 'read' | 'fire';
  caller: { session: string; user: string | null };
  /** The instance, with the session it belongs to and that session's user; null for none. */
  instance: { journey: string; id: string; session: string | null; user: string | null };
}

/** Whether a caller may do what they ask. Anything but `true` refuses. */
export type AccessRule = (request: AccessRequest) => boolean | Promise<boolean>;

/** A transition, including the start of an instance and a fired timer. */
export interface TransitionEvent extends Omit<HistoryEntry, 'actor'> {
  name: string;
  journey: string;
  journeyVersion: number;
  instance: string;
  outcome: string | null;
}

/** A step that became a fallback, because the app lacks the components it lists. */
export interface FallbackEvent {
  name: string;
  journey: string;
  journeyVersion: number;
  instance: string;
  event: 'fallback';
  state: string;
  components: string[];
  channel: string;
  client: string | null;
  at: string;
}

export type AnalyticsEvent = TransitionEvent | FallbackEvent;

/**
 * A named rule a transition or decision checks. It only reads: the context, and the session that acts
 * or, when a step is drawn, reads. That is null with sessions off, for a timer and in previews.
 */
export type Guard = (context: JsonObject, session: Session | null) => boolean;
/**
 * A side effect a transition names with `invoke`. It returns the part of the context to merge, or
 * throws to fail. The signal aborts when the engine stops waiting, after `invokeTimeoutMs`: pass
 * it to fetch and the like. The session is the one that acts, or null with sessions off.
 */
export type Service = (context: JsonObject, signal: AbortSignal, session: ActingSession | null) => Promise<JsonObject | undefined>;
/**
 * A context data provider a state names with `load`. It runs each time an instance comes to rest
 * in that state, with the same contract as a side effect, but should only read: it can run more
 * than once for the same state.
 */
export type Provider = (context: JsonObject, signal: AbortSignal) => Promise<JsonObject | undefined>;

export interface Registry {
  guards: Record<string, Guard>;
  services: Record<string, Service>;
  providers: Record<string, Provider>;
}

/** Whose instances to erase: a person's, by the user id of their sessions; a session's; or one instance's. */
export type ErasureTarget = { user: string } | { session: string } | { instance: string };

/** What an erasure did. */
export interface Erasure {
  /** How many instances were deleted. */
  erased: number;
  /** Those that must be kept for now, and are deleted once `until` has passed; null when that is not known. */
  postponed: { journey: string; instance: string; until: string | null; reason: string }[];
}
