import { randomBytes } from 'node:crypto';
import { transition } from 'xstate';
import type { Copy } from './copy.ts';
import { compileJourney } from './journeys.ts';
import { redacted, withheldBy, withhold } from './marks.ts';
import { storedShare, takesCandidate, WHOLE } from './releases.ts';
import type { AppComponents, Schemas } from './schemas.ts';
import { SessionTaken } from './store.ts';
import type { Save, SessionChange, StoredEntry, StoredSession, Store, ToErase } from './store.ts';
import type { AccessRequest, AccessRule, ActingSession, AnalyticsEvent, Call, Caller, Erasure, ErasureTarget, FallbackEvent, HistoryEntry, Instance, InstanceRef, Journey, Json, JsonObject, Provider, Registry, Release, Retention, Session, ShareChange, SignIn, Then, Transition, ViewNode } from './types.ts';
import { deepMerge, getPath, isBlank, isPlainObject, setPath } from './util.ts';


/** How to draw a step: copy in this locale and channel, and components fitted to the app's versions when it gave them. */
export interface DrawOptions {
  locale: string;
  channel: string;
  components?: AppComponents | null;
  /** The session that reads the step, which guards see. */
  session?: Session | null;
}

export class Problem extends Error {
  readonly status: number;
  readonly slug: string;
  readonly title: string;
  readonly detail: string | undefined;
  readonly extra: JsonObject;

  constructor(status: number, slug: string, title: string, detail?: string, extra: JsonObject = {}) {
    super(detail ?? title);
    this.status = status;
    this.slug = slug;
    this.title = title;
    this.detail = detail;
    this.extra = extra;
  }

  toJSON(): JsonObject {
    return {
      type: `https://atlas.example.com/problems/${this.slug}`,
      title: this.title,
      status: this.status,
      ...(this.detail ? { detail: this.detail } : {}),
      ...this.extra,
    };
  }
}

// Thrown when If-Match does not match: the HTTP layer answers 412 with the current representation.
export class PreconditionFailed extends Error {
  readonly instance: Instance;

  constructor(instance: Instance) {
    super('precondition failed');
    this.instance = instance;
  }
}

/** Who and what a transition is recorded with. */
interface Who {
  channel: string;
  client: string | null;
  actor: string | null;
  /** The person its session is signed in as, when the step being saved is what signs them in. */
  user?: string | null;
}

/** Who a new instance is for, which decides the version it starts on while its journey has a candidate. */
export interface ReleasedTo {
  /** What the host decides by, such as a device's id. */
  key?: string | null;
  user?: string | null;
  session?: string | null;
  /** The instance that leads to it, whose key it then has too. */
  from?: string | null;
}

export interface StartOptions {
  caller?: InstanceRef | null;
  session?: string | null;
  actor?: string | null;
  /** What decides the version, when the journey has a candidate, in place of the session and its user. */
  key?: string | null;
  user?: string | null;
  /** The instance that leads to this one. */
  from?: string | null;
  /** The version `choose` chose, when it was asked first. */
  chosen?: Journey;
}

/** An event's `If-Match`, and what its transition is recorded with. */
export interface FireOptions {
  ifMatch?: string;
  channel: string;
  client?: string | null;
  /** The session that acts, as `openSession` and `authorize` give it. */
  session?: Session | null;
}

/** The most instances of a journey deleted, or redacted, at once. */
const RETENTION_BATCH = 500;
const SYSTEM: Who = { channel: 'system', client: null, actor: 'system' };

/** The default access rule: an instance is for its own session, and for its user in any session. */
export const ownInstances: AccessRule = ({ caller, instance }) =>
  instance.session === caller.session || (caller.user !== null && instance.user === caller.user);

// A saved transition, whose analytics event is written once its transaction commits.
interface Saved {
  journey: Journey;
  instance: Instance;
  entry: HistoryEntry;
}

/** An instance after an event, and the session that acted as the event left it: null once it has ended. */
export interface Stepped {
  instance: Instance;
  session: Session | null;
}

/** What a side effect did to the session, kept until the step is saved. */
class Acting implements ActingSession {
  readonly id: string;
  user: string | null;
  signedInAt: number | null;
  level: string | null;
  private signedIn = false;
  private ended = false;
  private readonly clock: () => number;

  constructor(session: Session, clock: () => number) {
    this.id = session.id;
    this.user = session.user;
    this.signedInAt = session.signedInAt;
    this.level = session.level;
    this.clock = clock;
  }

  signIn({ user, level = null }: SignIn): void {
    checkSignIn(user, level);
    if (this.ended) throw new Error('the session has ended');
    if (this.user !== null && this.user !== user) throw new Error('the session has another user');
    Object.assign(this, { user, level, signedInAt: this.clock(), signedIn: true });
  }

  signOut(): void {
    this.ended = true;
  }

  /** What to save, or null when nothing changed. */
  change(): SessionChange | null {
    if (!this.signedIn && !this.ended) return null;
    const signIn = this.signedIn ? { at: this.signedInAt!, level: this.level } : null;
    return { id: this.id, user: this.user, signIn, end: this.ended, at: new Date(this.clock()).toISOString() };
  }

  after(): Session | null {
    return this.ended ? null : { id: this.id, user: this.user, signedInAt: this.signedInAt, level: this.level };
  }
}

function checkSignIn(user: unknown, level: unknown): void {
  if (typeof user !== 'string' || !user) throw new TypeError('signing in needs a user id');
  if (level !== null && typeof level !== 'string') throw new TypeError("a sign-in's level is text or null");
}

/** A step the app cannot draw: the components it lacks, as `Name@major`. */
export interface Fallback {
  reason: 'update';
  components: string[];
}

export interface Representation {
  journey: string;
  version: number;
  /** Where addresses find the journey: its path, or its id when it has none. */
  path: string;
  instance: string;
  state: string;
  /** The stage the current state is in, or null. */
  stage: string | null;
  /** What the current state is called, in the step's language, or null. */
  title: string | null;
  outcome?: string | null;
  view: ViewNode | null;
  /** Instead of a view, when the app lacks a component the step needs. */
  fallback?: Fallback;
  context: JsonObject;
  actions: Record<string, { method: 'POST'; href: string }>;
  links: Record<'self' | 'journey' | 'history', { href: string }> & Partial<Record<'next' | 'call' | 'return', { href: string }>>;
}

/** Where a transition leads, and whether its guard holds on the context given. */
export interface PreviewTransition {
  target: string;
  guard: string | null;
  passes: boolean;
}

/** A state drawn without an instance. See "Inspector" in engines/README.md. */
export interface Preview {
  journey: string;
  version: number;
  state: string;
  outcome?: string | null;
  title: string | null;
  view: ViewNode | null;
  context: JsonObject;
  actions: Record<string, PreviewTransition>;
  /** A decision state's entries, in order, and the state it would rest in. */
  always?: PreviewTransition[];
  next?: string;
  links: Record<'journey' | 'definition', { href: string }>;
}

export interface EngineDeps {
  journeys: Map<string, Journey>;
  /** The candidate versions beside them, by the journey's id. */
  candidates?: Map<string, Journey>;
  store: Store;
  schemas: Schemas;
  copy: Copy;
  registry: Registry;
  analytics: (event: AnalyticsEvent) => void;
  clock?: () => number;
  /** How long a side effect or a provider may run before it counts as failed. */
  invokeTimeoutMs?: number;
  /** The longest a fallback step pauses an instance's timer. */
  fallbackPauseMaxMs?: number;
  /** The path the journey API is served under, such as "/atlas"; links in representations start with it. */
  basePath?: string;
  /** Who may read and act on an instance. Default: its own session, and its user in any session. */
  access?: AccessRule;
  /** Where errors the engine handles on its own, such as a timer that could not fire, are reported. */
  onError?: (error: unknown, what: string) => void;
}

/** The most callers one event moves on; the sweeper takes the rest. */
const MAX_RETURNS = 16;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function checkInput(type: string, value: Json): string | null {
  switch (type) {
    case 'string':
      return typeof value === 'string' ? null : 'must be a string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? null : 'must be a number';
    case 'array':
      return Array.isArray(value) ? null : 'must be an array';
    case 'date': {
      // Date.parse rolls 2026-02-30 over to March, so the round trip must give the same day back.
      const ok = typeof value === 'string' && DATE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
        new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);
      return ok ? null : 'must be a date (YYYY-MM-DD)';
    }
    default:
      return `has unknown input type "${type}"`;
  }
}

export class Engine {
  readonly journeys: Map<string, Journey>;
  readonly candidates: Map<string, Journey>;
  private readonly store: Store;
  private readonly schemas: Schemas;
  private readonly copy: Copy;
  private readonly registry: Registry;
  private readonly analytics: (event: AnalyticsEvent) => void;
  private readonly clock: () => number;
  private readonly invokeTimeoutMs: number;
  private readonly fallbackPauseMaxMs: number;
  readonly basePath: string;
  private readonly rule: AccessRule;
  private readonly onError: (error: unknown, what: string) => void;
  private readonly pinned = new Map<string, Journey>(); // "id@version" -> journey, for instances on older versions
  private readonly locks = new Map<string, Promise<unknown>>(); // instance id -> tail of its queue

  constructor({
    journeys,
    candidates = new Map(),
    store,
    schemas,
    copy,
    registry,
    analytics,
    clock = () => Date.now(),
    invokeTimeoutMs = 10_000,
    fallbackPauseMaxMs = 30 * 24 * 3600 * 1000,
    basePath = '',
    access = ownInstances,
    onError = (error, what) => console.error(`journey-atlas: ${what}`, error),
  }: EngineDeps) {
    this.journeys = journeys;
    this.candidates = candidates;
    this.store = store;
    this.schemas = schemas;
    this.copy = copy;
    this.registry = registry;
    this.analytics = analytics;
    this.clock = clock;
    this.invokeTimeoutMs = invokeTimeoutMs;
    this.fallbackPauseMaxMs = fallbackPauseMaxMs;
    this.basePath = basePath.replace(/\/+$/, '');
    this.rule = access;
    this.onError = onError;
  }

  /** Reports an error the engine handles itself, to the host's onError. */
  reportError(error: unknown, what: string): void {
    this.onError(error, what);
  }

  /** The id of the journey an address names, by its id or its path; what it was given when neither matches. */
  journeyIdFor(idOrPath: string): string {
    if (this.journeys.has(idOrPath)) return idOrPath;
    for (const j of this.journeys.values()) if (j.path === idOrPath) return j.id;
    return idOrPath;
  }

  journey(id: string): Journey {
    const j = this.journeys.get(id);
    if (!j) throw new Problem(404, 'not-found', 'Journey not found', `No journey "${id}"`);
    return j;
  }

  /** A version of a journey: its current one without a number. Throws 404 for one that was never loaded. */
  async journeyVersion(id: string, version: number | null): Promise<Journey> {
    const current = this.journey(id);
    if (version === null || version === current.version) return current;
    if (!this.loaded({ journey: id, version }) && !(await this.store.definition(id, version))) {
      throw new Problem(404, 'not-found', 'Journey not found', `No version ${version} of ${id}`);
    }
    return this.load({ journey: id, version });
  }

  // The current version or the candidate, when it is that one.
  private loaded({ journey, version }: Pick<Instance, 'journey' | 'version'>): Journey | null {
    return [this.journeys.get(journey), this.candidates.get(journey)].find((j) => j?.version === version) ?? null;
  }

  // The definition an instance runs on: a loaded file if its version matches, else the stored
  // copy, which load() has read for every instance the engine hands out.
  definitionFor(instance: Instance): Journey {
    const loaded = this.loaded(instance);
    if (loaded) return loaded;
    const journey = this.pinned.get(`${instance.journey}@${instance.version}`);
    if (!journey) throw new Error(`definition ${instance.journey}@${instance.version} is not loaded`);
    return journey;
  }

  // Reads and compiles the stored definition of an instance on an older version, once.
  private async load(instance: Pick<Instance, 'journey' | 'version'>): Promise<Journey> {
    const loaded = this.loaded(instance);
    if (loaded) return loaded;
    const key = `${instance.journey}@${instance.version}`;
    let journey = this.pinned.get(key);
    if (!journey) {
      const raw = await this.store.definition(instance.journey, instance.version);
      if (!raw) throw new Error(`definition ${key} is missing from the database`);
      const result = compileJourney(raw, { schemas: this.schemas, copy: this.copy, registry: this.registry });
      if (!result.journey) throw new Error(`stored definition ${key} no longer validates: ${result.errors.join('; ')}`);
      journey = result.journey;
      this.pinned.set(key, journey);
    }
    return journey;
  }

  /**
   * The version of a journey a new instance starts on: its candidate for the share of keys it is
   * released to, otherwise the current one. The key is the host's own, or that of the instance that
   * leads to this one, or else the user, or the session. Without any of them it is left to chance.
   */
  async choose(journeyId: string, { key = null, user = null, session = null, from = null }: ReleasedTo = {}): Promise<Journey> {
    if (key !== null && (typeof key !== 'string' || !key)) throw new TypeError('a key is text, or null');
    const current = this.journey(journeyId);
    const candidate = this.candidates.get(journeyId);
    if (!candidate) return current;
    const known = await this.store.choice(journeyId, candidate.version, from, session);
    const by = key ?? known.key ?? user ?? known.user ?? session ?? randomBytes(8).toString('hex');
    return takesCandidate(journeyId, candidate.version, by, known.share) ? candidate : current;
  }

  /**
   * Changes the share of new instances that start on a journey's candidate, at once and in every
   * process; 0 stops it. Those already on it run on. Who changed it and why is kept.
   */
  async release(journeyId: string, { share, by, reason }: ShareChange): Promise<Release> {
    const stored = storedShare(share);
    for (const [name, value] of Object.entries({ by, reason })) {
      if (typeof value !== 'string' || !value.trim()) throw new TypeError(`a change to a share needs ${name}, as text`);
    }
    const candidate = this.candidates.get(this.journey(journeyId).id);
    if (!candidate) throw new Error(`${journeyId} has no candidate`);
    await this.store.addShare(journeyId, candidate.version, stored, by, reason, new Date(this.clock()).toISOString());
    return this.releaseOf(candidate);
  }

  /** The candidates loaded, with the share each has and how it came to it, by journey. */
  releases(): Promise<Release[]> {
    return Promise.all([...this.candidates.values()].sort((a, b) => (a.id < b.id ? -1 : 1)).map((c) => this.releaseOf(c)));
  }

  private async releaseOf({ id, version }: Journey): Promise<Release> {
    const changes = (await this.store.shares(id, version)).map((c) => ({ ...c, share: (c.share * 100) / WHOLE }));
    return { journey: id, current: this.journey(id).version, candidate: version, share: changes[0]?.share ?? 0, changes };
  }

  // Runs fn after every earlier call for the same instance, so events on one instance apply one at a time.
  private readonly effectful = new WeakMap<Journey, Set<string>>();

  /** The events that run a side effect in some state of a journey, or from any step. */
  private sideEffects(journey: Journey): Set<string> {
    let events = this.effectful.get(journey);
    if (!events) {
      events = new Set();
      for (const state of Object.values(journey.states)) for (const [e, t] of Object.entries(state.on)) if (t.invoke) events.add(e);
      for (const [e, t] of Object.entries(journey.anyEvents)) if (t.invoke) events.add(e);
      this.effectful.set(journey, events);
    }
    return events;
  }

  private async withLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(id) ?? Promise.resolve();
    const run = previous.then(fn, fn);
    const tail = run.catch(() => undefined);
    this.locks.set(id, tail);
    try {
      return await run;
    } finally {
      if (this.locks.get(id) === tail) this.locks.delete(id);
    }
  }

  /**
   * Starts the journey a final state goes on to, with its initial context taken from this one's,
   * before the transition that ends here is saved; it runs under the instance's row lock, so once.
   * When it cannot start, the instance still ends, without a next one, and the host hears why.
   */
  private async startNext(journey: Journey, from: Instance, then: Then, context: JsonObject, who: Who): Promise<Instance['next']> {
    try {
      const next = await this.start(then.journey, copyPaths(then.context, context, {}), who.channel, who.client, {
        session: from.session,
        actor: who.actor,
        user: who.user ?? null,
        from: from.id,
      });
      return { journey: next.journey, id: next.id };
    } catch (e) {
      this.onError(e, `${journey.id} could not go on to ${then.journey}`);
      return null;
    }
  }

  /** Starts the journey a call state calls, before the caller's transition is saved, as startNext does; null when it cannot start. */
  private async startCall(journey: Journey, caller: Instance, call: Call, context: JsonObject, who: Who): Promise<InstanceRef | null> {
    try {
      const called = await this.start(call.journey, copyPaths(call.context, context, {}), who.channel, who.client, {
        caller: { journey: caller.journey, id: caller.id },
        session: caller.session,
        actor: who.actor,
        user: who.user ?? null,
        from: caller.id,
      });
      return { journey: called.journey, id: called.id };
    } catch (e) {
      this.onError(e, `${journey.id} could not call ${call.journey}`);
      return null;
    }
  }

  /**
   * After a saved transition: when the instance ended and was called, its caller goes on; when it
   * called a journey that ended as it started, it goes on itself. That can end a caller that was
   * called too, and so on. A caller that cannot go on now is tried again by the sweeper, which
   * also takes what is left of a chain of calls that each end at once.
   */
  private async settleCalls(instance: Instance): Promise<void> {
    let at: Instance | null = instance;
    try {
      for (let i = 0; at && i < MAX_RETURNS; i++) {
        let called: Instance | null = at;
        if (at.call) called = await this.store.get(at.call.id);
        if (!called?.final || !called.caller) return;
        at = await this.returnTo(called.caller, called);
      }
    } catch (e) {
      this.onError(e, `the caller of instance ${instance.id} did not go on`);
    }
  }

  // Moves a caller on by the outcome of the instance it called, if it still waits for that one:
  // its own timer may have moved it. Runs under the caller's lock only, never the called one's.
  private async returnTo(caller: InstanceRef, called: Instance): Promise<Instance | null> {
    const ended = (await this.store.history(called.id)).at(-1)!;
    const session = await this.sessionOf(ended.actor);
    const saved = await this.withLock(caller.id, () =>
      this.store.locked(caller.id, async (instance, save) => {
        if (!instance || instance.final || instance.call?.id !== called.id) return null;
        const journey = await this.load(instance);
        const call = journey.states[instance.state]!.call!;
        const taken = called.outcome !== null && Object.hasOwn(call.on, called.outcome) ? call.on[called.outcome]! : { target: call.onError, context: {} };
        const context = copyPaths(taken.context, called.context, structuredClone(instance.context));
        const arrived = await this.arrive(journey, this.decide(journey, taken.target, context, session), context);
        return this.commit(journey, instance, `return:${called.outcome}`, arrived.state, arrived.context, ended, save);
      }));
    if (!saved) return null;
    this.emit(saved.journey, saved.instance, saved.entry);
    return saved.instance;
  }

  // The timer of a state just entered, which also ends any fallback.
  private timerFor(journey: Journey, stateName: string, now: number): Pick<Instance, 'timerEvent' | 'timerDue' | 'timerLeft' | 'fallbackSince'> {
    if (journey.states[stateName]!.final || journey.timers.length === 0) return { timerEvent: null, timerDue: null, timerLeft: null, fallbackSince: null };
    const next = journey.timers.reduce((a, b) => (b.after < a.after ? b : a));
    return { timerEvent: next.event, timerDue: now + next.after, timerLeft: null, fallbackSince: null };
  }

  /**
   * Starts an instance on a context the caller answers for: one from a client goes through
   * clientContext first. `session` is the one it belongs to, which openSession has stored, and
   * `actor` who its start is recorded as, by default that session. See `choose` for its version.
   */
  async start(
    journeyId: string,
    initialContext: Json | undefined,
    channel: string,
    client: string | null = null,
    { caller = null, session = null, actor = session, key = null, user = null, from = null, chosen }: StartOptions = {},
  ): Promise<Instance> {
    const journey = chosen ?? (await this.choose(journeyId, { key, user, session, from }));
    const context = checkContext(journey, initialContext, 'initial context');
    const arrived = await this.arrive(journey, journey.initial, context);
    const now = this.clock();
    const at = new Date(now).toISOString();
    const initial = journey.states[arrived.state]!;
    const instance: Instance = {
      id: randomBytes(8).toString('hex'),
      journey: journey.id,
      version: journey.version,
      state: arrived.state,
      context: arrived.context,
      etag: 1,
      final: initial.final,
      outcome: initial.outcome,
      ...this.timerFor(journey, arrived.state, now),
      next: null,
      call: null,
      caller,
      session,
    };
    const entry: HistoryEntry = { event: 'start', from: null, to: instance.state, channel, client, actor, at };
    await this.store.insert(instance, entry, key, from);
    this.emit(journey, instance, entry);
    return instance;
  }

  async get(journeyId: string, id: string): Promise<Instance> {
    const instance = this.found(journeyId, id, await this.store.get(id));
    await this.load(instance);
    return instance;
  }

  private found(journeyId: string, id: string, instance: Instance | null): Instance {
    if (!instance || instance.journey !== journeyId) throw noInstance(journeyId, id);
    return instance;
  }

  /**
   * Stores a caller's session, if it is new, so instances can be started in it. Refuses one that
   * has ended or belongs to another user with 401.
   */
  async openSession(caller: Caller): Promise<Session> {
    const { session } = await this.store.access(caller.session, null);
    return this.recognise(caller, session, true);
  }

  /**
   * Signs a session in from the host's own code, as after a sign-in outside any journey. The host
   * answers for having verified it. Refuses a session that has ended or has another user with 401.
   */
  async signIn(session: string, { user, level = null }: SignIn): Promise<void> {
    checkSignIn(user, level);
    const now = this.clock();
    try {
      await this.store.changeSession({ id: session, user, signIn: { at: now, level }, end: false, at: new Date(now).toISOString() });
    } catch (e) {
      throw e instanceof SessionTaken ? noSession() : e;
    }
  }

  /** Ends a session from the host's own code: its requests are refused, and its open change streams end. */
  async signOut(session: string): Promise<void> {
    await this.store.changeSession({ id: session, user: null, signIn: null, end: true, at: new Date(this.clock()).toISOString() });
  }

  // The session a history entry says acted, if it still can.
  private async sessionOf(actor: string | null): Promise<Session | null> {
    if (actor === null || actor === SYSTEM.actor) return null;
    const { session } = await this.store.access(actor, null);
    return session && !session.ended ? { id: actor, user: session.user, signedInAt: session.signedInAt, level: session.level } : null;
  }

  /**
   * Checks that a caller may read an instance or fire an event on it. Throws 401 when their session
   * has ended or belongs to another user, and otherwise the same 404 for an instance they may not
   * see as for one that does not exist. `get`, `fire` and `history` do not check: the HTTP handler
   * calls this first, and a host that calls them itself answers for who it acts for. Returns the session.
   */
  async authorize(caller: Caller, journeyId: string, id: string, action: AccessRequest['action']): Promise<Session> {
    const { session, instance } = await this.store.access(caller.session, id);
    const known = await this.recognise(caller, session, false);
    if (!instance || instance.journey !== journeyId) throw noInstance(journeyId, id);
    if ((await this.rule({ action, caller: { session: known.id, user: known.user }, instance: { ...instance, id } })) !== true) throw noInstance(journeyId, id);
    return known;
  }

  // The caller with the user their session has, which is kept once set. A session is stored when it
  // first starts an instance, so one that has only looked leaves nothing behind.
  private async recognise(caller: Caller, stored: StoredSession | null, store: boolean): Promise<Session> {
    const user = caller.user ?? null;
    let session = stored;
    if (session ? !session.ended && session.user === null && user !== null : store) {
      session = await this.store.saveSession(caller.session, user, new Date(this.clock()).toISOString());
    }
    if (session?.ended || (session && user !== null && session.user !== user)) throw noSession();
    return { id: caller.session, user: user ?? session?.user ?? null, signedInAt: session?.signedInAt ?? null, level: session?.level ?? null };
  }

  /** Every instance with its starting channel, for the health dashboard. */
  healthRows(): ReturnType<Store['healthRows']> {
    return this.store.healthRows();
  }

  now(): number {
    return this.clock();
  }

  async history(journeyId: string, id: string): Promise<StoredEntry[]> {
    await this.get(journeyId, id);
    return this.store.history(id);
  }

  async fire(journeyId: string, id: string, event: string, body: Json, opts: FireOptions): Promise<Instance> {
    return (await this.step(journeyId, id, event, body, opts)).instance;
  }

  /** As fire, with the session that acted as the event left it, which the step after it is drawn for. */
  async step(journeyId: string, id: string, event: string, body: Json, opts: FireOptions): Promise<Stepped> {
    this.journey(journeyId);
    // The lock here queues this process's events on the instance. Against other processes', an
    // event that runs no side effect and loads no data is read and saved without a transaction,
    // in two round trips, and saved only if no other process saved first. Anything else, or one
    // that lost that race, runs again holding the instance's row lock, which holds while a side
    // effect runs, so it runs once, and the event applies to the instance as the winner left it.
    const saved = await this.withLock(id, async () => {
      // An event with a side effect in the journey's current version goes straight to the lock.
      if (!this.sideEffects(this.journey(journeyId)).has(event)) {
        const found = this.found(journeyId, id, await this.store.get(id));
        try {
          const save: Save = async (i, h) => {
            if (!(await this.store.saveIf(i, found.etag, h))) throw new NeedsLock();
          };
          return await this.attempt(found, event, body, opts, save, true);
        } catch (e) {
          if (!(e instanceof NeedsLock)) throw e;
        }
      }
      return this.store.locked(id, async (locked, save) => this.attempt(this.found(journeyId, id, locked), event, body, opts, save));
    });
    this.emit(saved.journey, saved.instance, saved.entry);
    if (saved.instance.call || (saved.instance.final && saved.instance.caller)) {
      await this.settleCalls(saved.instance);
      // A called journey that ended at once has already moved this instance on.
      if (saved.instance.call) return { instance: await this.get(journeyId, id), session: saved.session };
    }
    return { instance: saved.instance, session: saved.session };
  }

  /** With optimistic, the instance was read without a lock: anything that must run once throws NeedsLock instead. */
  private async attempt(instance: Instance, event: string, body: Json, opts: FireOptions, save: Save, optimistic = false): Promise<Saved & Stepped> {
    const journey = await this.load(instance);
    if (instance.final) throw new Problem(409, 'journey-finished', 'Journey finished', `The instance ended in "${instance.state}"`);
    if (opts.ifMatch && !etagMatches(opts.ifMatch, instance.etag)) throw new PreconditionFailed(instance);

    const state = journey.states[instance.state]!;
    // An instance waiting for a journey it called takes no events: that journey does.
    const tr = state.call ? undefined : (state.on[event] ?? journey.anyEvents[event]);
    if (!tr) throw new Problem(409, 'event-not-allowed', 'Event not allowed', `"${event}" is not allowed in "${instance.state}"`);

    // Inputs: only the current step's fields, of the right type, required ones non-empty unless the
    // transition says otherwise, as a way out of the step such as Back does.
    if (!isPlainObject(body)) throw new Problem(400, 'bad-request', 'Bad request', 'The event body must be a JSON object');
    const inputs = new Map(state.inputs.map((i) => [i.bind, i]));
    const errors: { field: string; message: string }[] = [];
    const candidate = structuredClone(instance.context);
    for (const [field, value] of Object.entries(body)) {
      const input = inputs.get(field);
      const problem = input ? checkInput(input.type, value) : 'is not a field of this step';
      if (problem) errors.push({ field, message: problem });
      else setPath(candidate, field, value);
    }
    for (const input of tr.checkRequired ? state.inputs : []) {
      if (input.required && !errors.some((e) => e.field === input.bind) && isBlank(getPath(candidate, input.bind))) {
        errors.push({ field: input.bind, message: 'is required' });
      }
    }
    if (errors.length) throw new Problem(422, 'invalid-input', 'Invalid input', 'Some fields are not valid', { errors });

    const snapshot = journey.machine.resolveState({ value: instance.state, context: candidate });
    const session = opts.session ?? null;
    if (!snapshot.can({ type: event, session })) {
      throw new Problem(422, 'guard-failed', 'Guard failed', `"${tr.guard}" does not hold, so "${event}" cannot happen`, { guard: tr.guard });
    }

    let context = candidate;
    let target = tr.target;
    let acting: Acting | null = null;
    if (tr.invoke) {
      if (optimistic) throw new NeedsLock();
      try {
        const service = this.registry.services[tr.invoke]!;
        const actor = session && new Acting(session, this.clock);
        const result = await this.call((ctx, signal) => service(ctx, signal, actor), structuredClone(candidate));
        acting = actor;
        if (result !== undefined) context = deepMerge(candidate, result) as JsonObject;
      } catch (e) {
        if (!tr.onError) throw new Problem(502, 'invoke-failed', 'Side effect failed', `${tr.invoke}: ${(e as Error).message}`);
        target = tr.onError;
      }
    }
    // Read now, so a side effect that goes on after it has answered changes nothing.
    const change = acting?.change() ?? null;
    const after = acting ? acting.after() : session;
    const arrived = await this.arrive(journey, this.decide(journey, target, context, after), context, optimistic);
    const rests = journey.states[arrived.state]!;
    if (optimistic && (rests.then || rests.call)) throw new NeedsLock();
    const signedIn = change?.signIn && change.id === instance.session ? change.user : null;
    const who: Who = { channel: opts.channel, client: opts.client ?? null, actor: session?.id ?? null, user: signedIn };
    try {
      const saved = await this.commit(journey, instance, event, arrived.state, arrived.context, who, (i, h) => save(i, h, change));
      return { ...saved, session: after };
    } catch (e) {
      throw e instanceof SessionTaken ? noSession() : e;
    }
  }

  // Runs a side effect or a provider, which fails if it has not answered within invokeTimeoutMs.
  // Its signal aborts then, so a function that passes it on stops waiting too.
  private call(fn: Provider, context: JsonObject): Promise<JsonObject | undefined> {
    const ms = this.invokeTimeoutMs;
    const signal = AbortSignal.timeout(ms);
    const timedOut = new Promise<never>((_, reject) =>
      signal.addEventListener('abort', () => reject(new Error(`did not answer within ${ms} ms`)), { once: true }),
    );
    timedOut.catch(() => {}); // the function may answer first, leaving this rejection unobserved
    return Promise.race([fn(context, signal), timedOut]);
  }

  // Runs the providers of the state the instance comes to rest in, in order, each on the context
  // the previous ones left. If one fails, the instance goes to the state's onLoadError instead,
  // with none of what the providers returned; without one, the transition fails.
  private async arrive(journey: Journey, name: string, context: JsonObject, optimistic = false): Promise<{ state: string; context: JsonObject }> {
    const state = journey.states[name]!;
    if (optimistic && state.load.length) throw new NeedsLock();
    let loaded = context;
    for (const provider of state.load) {
      try {
        const result = await this.call(this.registry.providers[provider]!, structuredClone(loaded));
        if (result !== undefined) loaded = deepMerge(loaded, result) as JsonObject;
      } catch (e) {
        if (state.onLoadError) return { state: state.onLoadError, context };
        throw new Problem(502, 'invoke-failed', 'Data provider failed', `${provider}: ${(e as Error).message}`);
      }
    }
    return { state: name, context: loaded };
  }

  // From a decision state, follows "always" to the state the instance rests in. Validation rules out loops.
  private decide(journey: Journey, target: string, context: JsonObject, session: Session | null, preview = false): string {
    let name = target;
    for (let state = journey.states[name]!; state.always; state = journey.states[name]!) {
      const holds = (t: Transition) => (preview ? this.guardHolds(t, context) : t.guard === null || this.registry.guards[t.guard]!(context, session));
      const taken = state.always.find(holds);
      name = taken!.target;
    }
    return name;
  }

  private async commit(
    journey: Journey,
    instance: Instance,
    event: string,
    target: string,
    context: JsonObject,
    who: Who,
    save: Save,
  ): Promise<Saved> {
    const { channel, client, actor } = who;
    const now = this.clock();
    const at = new Date(now).toISOString();
    let targetState = journey.states[target]!;
    let call: InstanceRef | null = null;
    if (targetState.call) {
      call = await this.startCall(journey, instance, targetState.call, context, who);
      if (!call) targetState = journey.states[targetState.call.onError]!;
    }
    const updated: Instance = {
      ...instance,
      state: targetState.name,
      context,
      etag: instance.etag + 1,
      final: targetState.final,
      outcome: targetState.outcome,
      ...this.timerFor(journey, targetState.name, now),
      call,
      // An instance that was called goes back to its caller instead of on.
      next: targetState.then && !instance.caller ? await this.startNext(journey, instance, targetState.then, context, who) : instance.next,
    };
    const entry: HistoryEntry = { event, from: instance.state, to: targetState.name, channel, client, actor, at };
    await save(updated, entry);
    return { journey, instance: updated, entry };
  }

  // Fires every due timer. Called by the sweeper; safe to call at any time.
  async sweep(): Promise<void> {
    const now = this.clock();
    for (const id of await this.store.dueTimers(now)) {
      // A timer whose providers fail stays due, and is tried again at the next sweep.
      const saved = await this.withLock(id, () =>
        this.store.locked(id, async (instance, save) => {
          // Checked again under the lock: an event may have moved the instance since.
          if (!instance || instance.final || instance.timerDue === null || instance.timerDue > now) return null;
          const journey = await this.load(instance);
          const timer = journey.timers.find((t) => t.event === instance.timerEvent);
          if (!timer) return null;
          const snapshot = journey.machine.resolveState({ value: instance.state, context: instance.context });
          const [next] = transition(journey.machine, snapshot, { type: timer.event });
          const arrived = await this.arrive(journey, this.decide(journey, next.value as string, instance.context, null), instance.context);
          return this.commit(journey, instance, timer.event, arrived.state, arrived.context, SYSTEM, save);
        })).catch((e: unknown) => {
          this.reportError(e, `the timer of instance ${id} did not fire`);
          return null;
        });
      if (saved) this.emit(saved.journey, saved.instance, saved.entry);
    }
    // Callers not yet moved on: a timer above ended the instance they called, or an earlier try
    // failed, as when a provider did or its process stopped in between.
    for (const id of await this.store.endedCalls()) {
      const called = await this.store.get(id);
      if (called) await this.settleCalls(called);
    }
  }

  /**
   * Deletes or redacts the instances whose journeys' retention says it is time, a batch of each at a
   * time so timers are not held up, and moves on the callers of those that were still running. True
   * when there may be more to do now. Also removes sessions no instance belongs to, once nothing has
   * happened to them for sessionKeepMs.
   */
  async retain(sessionKeepMs?: number): Promise<boolean> {
    const now = this.clock();
    let more = false;
    for (const journey of [...this.journeys.values(), ...this.candidates.values()]) {
      if (!journey.retention) continue;
      // A candidate's own rules apply to the instances on it, and the current version's to all others.
      const candidate = this.candidates.get(journey.id);
      const of = candidate ? { version: candidate.version, only: journey === candidate } : null;
      for (const kind of ['finished', 'abandoned'] as const) {
        const { after, redact } = journey.retention[kind];
        const expired = [journey.id, kind === 'abandoned', new Date(now - after).toISOString(), now, RETENTION_BATCH, of] as const;
        const done = redact ? await this.redactAll(journey, await this.store.expired(...expired), now) : await this.store.remove(...expired);
        more ||= done === RETENTION_BATCH;
      }
    }
    if (await this.eraseDue(now)) more = true;
    await this.leaveLostCalls();
    if (sessionKeepMs !== undefined) await this.store.removeSessions(now - sessionKeepMs);
    return more;
  }

  /**
   * Erases a person's data on request: deletes their instances with their history, and every instance
   * linked to them by `then` or `call`, and ends and forgets their sessions. A finished instance that
   * its journey's `keepAtLeast` still protects stays as it is, and is deleted by the sweeper once that
   * time has passed. Asking again is safe, and says what is still to come. Not for a side effect to
   * call about its own instance, which it would wait for.
   */
  async erase(target: ErasureTarget): Promise<Erasure> {
    const { user = null, session = null, instance = null } = target as { user?: string; session?: string; instance?: string };
    const given = [user, session, instance].filter((v) => v !== null);
    if (given.length !== 1 || typeof given[0] !== 'string' || !given[0]) throw new TypeError('erase takes a user, a session or an instance');
    const now = this.clock();
    const at = new Date(now).toISOString();
    if (instance === null) await this.store.requestSessionErasure(session, user, at);
    const report = await this.eraseLinked({ user, session, instance }, now);
    await this.store.forgetSessions(at);
    await this.leaveLostCalls();
    return report;
  }

  // Looks again after each round, for what was started or moved on in the meantime.
  private async eraseLinked(target: { user?: string | null; session?: string | null; instance?: string | null }, now: number): Promise<Erasure> {
    let erased = 0;
    const postponed = new Map<string, Erasure['postponed'][number]>();
    const targets = [target];
    for (let at = targets[0]; at; at = targets[0]) {
      const found = (await this.store.requestErasure(at, new Date(now).toISOString())).filter((i) => !postponed.has(i.id));
      if (!found.length) targets.shift();
      for (const [key, group] of Map.groupBy(found, (i) => `${i.journey}@${i.version}`)) {
        const done = await this.eraseGroup(group, now).catch((e: unknown) => {
          this.onError(e, `instances of ${key} were not erased`);
          return { erased: 0, linked: [], kept: group.map((i) => ({ journey: i.journey, instance: i.id, until: null, reason: 'the journey could not be read' })) };
        });
        erased += done.erased;
        for (const k of done.kept) postponed.set(k.instance, k);
        targets.push(...done.linked.map((id) => ({ instance: id })));
      }
    }
    return { erased, postponed: [...postponed.values()] };
  }

  // Instances of one journey and version: those that need not be kept any more go.
  private async eraseGroup(group: ToErase[], now: number): Promise<{ erased: number; linked: string[]; kept: Erasure['postponed'] }> {
    const keep = await this.keepOf(group[0]!);
    const until = (i: ToErase) => Date.parse(i.updatedAt) + (keep?.ms ?? 0);
    const due = group.filter((i) => !keep || !i.finished || until(i) < now);
    const done = due.length ? await this.store.erase(due.map((i) => i.id), keep && new Date(now - keep.ms).toISOString(), new Date(now).toISOString()) : { erased: 0, linked: [] };
    const kept = group.filter((i) => !due.includes(i)).map((i) => ({ journey: i.journey, instance: i.id, until: new Date(until(i)).toISOString(), reason: keep!.reason }));
    return { ...done, kept };
  }

  // As for the rest of retention, the journey as loaded now decides, a candidate for the instances on
  // it; one no longer loaded still does for its own.
  private async keepOf(i: Pick<Instance, 'journey' | 'version'>): Promise<Retention['keep']> {
    return (this.loaded(i) ?? this.journeys.get(i.journey) ?? (await this.load(i))).retention?.keep ?? null;
  }

  // The erasures that were postponed, or cut short, and can be done now. True when there may be more.
  private async eraseDue(now: number): Promise<boolean> {
    let more = false;
    for (const of of await this.store.erasureJourneys()) {
      try {
        const keep = await this.keepOf(of);
        const due = await this.store.dueErasures(of.journey, of.version, keep && new Date(now - keep.ms).toISOString(), RETENTION_BATCH);
        if (!due.length) continue;
        const { linked } = await this.eraseGroup(due, now);
        for (const id of linked) await this.eraseLinked({ instance: id }, now);
        more ||= due.length === RETENTION_BATCH;
      } catch (e) {
        this.onError(e, `instances of ${of.journey}@${of.version} were not erased`);
      }
    }
    await this.store.forgetSessions(new Date(now).toISOString());
    return more;
  }

  // One caller that fails is tried again the next time, and does not keep the others waiting.
  private async leaveLostCalls(): Promise<void> {
    for (const id of await this.store.lostCalls()) {
      await this.leaveCall(id).catch((e: unknown) => this.onError(e, `instance ${id} did not go on without the one it called`));
    }
  }

  // What the version an instance runs on marks goes, and what the current one does.
  private async redactAll(journey: Journey, expired: Awaited<ReturnType<Store['expired']>>, now: number): Promise<number> {
    let done = 0;
    for (const i of expired) {
      try {
        const { marks } = await this.load(i);
        if (await this.store.redact(i.id, i.etag, redacted(i.context, [...marks, ...journey.marks]), new Date(now).toISOString())) done++;
      } catch (e) {
        this.onError(e, `instance ${i.id} was not redacted`);
      }
    }
    return done;
  }

  // Moves a caller on to its call's onError, when the instance it waits for is gone.
  private async leaveCall(id: string): Promise<void> {
    const saved = await this.withLock(id, () =>
      this.store.locked(id, async (instance, save) => {
        if (!instance?.call || instance.final || (await this.store.get(instance.call.id))) return null;
        const journey = await this.load(instance);
        return this.commit(journey, instance, 'return:removed', journey.states[instance.state]!.call!.onError, instance.context, SYSTEM, save);
      }));
    if (!saved) return;
    this.emit(saved.journey, saved.instance, saved.entry);
    await this.settleCalls(saved.instance);
  }

  private emit(journey: Journey, instance: Instance, entry: HistoryEntry): void {
    const to = journey.states[entry.to]!;
    this.analytics({
      name: `${journey.id}.${entry.from ?? entry.to}.${entry.event}`,
      journey: journey.id,
      journeyVersion: journey.version,
      instance: instance.id,
      event: entry.event,
      from: entry.from,
      to: entry.to,
      outcome: to.final ? to.outcome : null,
      channel: entry.channel,
      client: entry.client,
      at: entry.at,
    });
  }

  representation(instance: Instance, { locale, channel, components, session = null }: DrawOptions): Representation {
    const journey = this.definitionFor(instance);
    const state = journey.states[instance.state]!;
    const base = `${this.basePath}/journeys/${journey.id}/instances/${instance.id}`;
    const actions: Representation['actions'] = {};
    if (!state.final && !state.call) {
      const snapshot = journey.machine.resolveState({ value: instance.state, context: instance.context });
      const hasInputs = state.inputs.length > 0;
      const events = [...Object.entries(state.on), ...Object.entries(journey.anyEvents).filter(([e]) => !(e in state.on))];
      for (const [event, tr] of events) {
        if ((tr.guard && hasInputs) || snapshot.can({ type: event, session })) {
          actions[event] = { method: 'POST', href: `${base}/events/${encodeURIComponent(event)}` };
        }
      }
    }
    const step = this.drawStep(state.view, { locale, channel, components }, instance.context);
    // A step the app cannot draw offers no actions, so nothing is sent from a step nobody saw.
    if (step.fallback) for (const event of Object.keys(actions)) delete actions[event];
    return {
      journey: journey.id,
      version: journey.version,
      // The path of the journey as loaded now, which is where addresses find it.
      path: this.journeys.get(journey.id)?.path ?? journey.path,
      instance: instance.id,
      state: instance.state,
      stage: journey.stageOf[instance.state] ?? null,
      title: state.title ? this.copy.text(state.title, { locale, channel, context: instance.context }) : null,
      ...(state.final ? { outcome: state.outcome } : {}),
      ...step,
      // A fallback shows nothing of the step, so it leaves out every sensitive value.
      context: withhold(instance.context, step.fallback ? withheldBy(journey.marks, null, []) : journey.withheld[instance.state]!),
      actions,
      links: {
        self: { href: base },
        journey: { href: this.journeyHref(journey) },
        history: { href: `${base}/history` },
        ...(instance.next ? { next: { href: this.hrefOf(instance.next) } } : {}),
        ...(instance.call ? { call: { href: this.hrefOf(instance.call) } } : {}),
        ...(instance.final && instance.caller ? { return: { href: this.hrefOf(instance.caller) } } : {}),
      },
    };
  }

  // Names the version when it is not the current one, whose stages and states may be others.
  private journeyHref({ id, version }: Journey): string {
    const current = this.journeys.get(id);
    return `${this.basePath}/journeys/${id}${current && current.version !== version ? `?version=${version}` : ''}`;
  }

  private hrefOf({ journey, id }: InstanceRef): string {
    return `${this.basePath}/journeys/${journey}/instances/${id}`;
  }

  /**
   * A state of a version of a journey, drawn on the given context without an instance:
   * nothing is saved, and no side effect, provider or timer runs. Guards do run, on that context.
   */
  preview(journey: Journey, stateName: string, context: Json | undefined, options: DrawOptions): Preview {
    const preview = this.previewJourney(journey, this.copy, stateName, context, options);
    if (journey.version === this.journey(journey.id).version) return preview;
    const query = `?version=${journey.version}`;
    const { journey: self, definition } = preview.links;
    return { ...preview, links: { journey: { href: self.href + query }, definition: { href: definition.href + query } } };
  }

  /** A preview of a state of any compiled journey, such as a draft, with its copy. */
  previewJourney(journey: Journey, copy: Copy, stateName: string, context: Json | undefined, { locale, channel, components }: DrawOptions): Preview {
    const state = journey.states[stateName];
    if (!state) throw new Problem(404, 'not-found', 'State not found', `No state "${stateName}" in ${journey.id}`);
    const ctx = checkContext(journey, context, 'context');
    const passes = (tr: Transition): PreviewTransition => ({ target: tr.target, guard: tr.guard, passes: this.guardHolds(tr, ctx) });
    const actions: Preview['actions'] = {};
    if (!state.final && !state.always && !state.call) {
      for (const [event, tr] of Object.entries(state.on)) actions[event] = passes(tr);
      for (const [event, tr] of Object.entries(journey.anyEvents)) if (!(event in state.on)) actions[event] = passes(tr);
    }
    const journeyHref = `${this.basePath}/journeys/${journey.id}`;
    return {
      journey: journey.id,
      version: journey.version,
      state: state.name,
      ...(state.final ? { outcome: state.outcome } : {}),
      title: state.title ? copy.text(state.title, { locale, channel, context: ctx }) : null,
      ...this.drawStep(state.view, { locale, channel, components }, ctx, copy),
      context: ctx,
      actions,
      ...(state.always ? { always: state.always.map(passes), next: this.decide(journey, state.name, ctx, null, true) } : {}),
      links: { journey: { href: journeyHref }, definition: { href: `${journeyHref}/definition` } },
    };
  }

  // A step's view fitted to the app's component versions, when it said which it has, with its copy
  // resolved; or, when the app still lacks a component after fitting, a fallback in its place.
  private drawStep(view: ViewNode | null, { locale, channel, components }: DrawOptions, context: JsonObject, copy: Copy = this.copy): { view: ViewNode | null; fallback?: Fallback } {
    if (!view) return { view: null };
    const fitted = components ? this.schemas.fit(view, components) : view;
    const lacking = components ? this.schemas.missing(fitted, components) : [];
    if (lacking.length > 0) return { view: null, fallback: { reason: 'update', components: lacking } };
    return { view: copy.resolveView(fitted, this.schemas, { locale, channel, context }) };
  }

  /**
   * Settles an instance just answered with or without a fallback step. Only the fallback and timer
   * columns change: not the version, context or history.
   *
   * A step that becomes a fallback is marked from now, counted, and recorded as one analytics event,
   * and its timer pauses, so updating the app does not abandon the journey. A pause lasts at most
   * fallbackPauseMaxMs: the paused deadline is that much later than the running one, so the sweeper
   * fires it then. A timer with pausesOnFallback false is left running. A step answered without a
   * fallback again ends it: its time is added up for health, and the timer resumes with the time it
   * had left. Another fallback answer while it is one changes nothing.
   */
  async settleFallback(instance: Instance, fallback: Fallback | undefined, who: { channel: string; client: string | null }): Promise<void> {
    if (instance.final) return;
    const now = this.clock();
    if (fallback && instance.fallbackSince === null) {
      const journey = this.definitionFor(instance);
      const timer = journey.timers.find((t) => t.event === instance.timerEvent);
      const pause = timer?.pausesOnFallback && instance.timerDue !== null && instance.timerLeft === null
        ? { due: now + this.fallbackPauseMaxMs + Math.max(0, instance.timerDue - now), left: Math.max(0, instance.timerDue - now) }
        : null;
      if (!(await this.store.startFallback(instance.id, instance.etag, now, pause))) return;
      const event: FallbackEvent = {
        name: `${journey.id}.${instance.state}.fallback`,
        journey: journey.id,
        journeyVersion: journey.version,
        instance: instance.id,
        event: 'fallback',
        state: instance.state,
        components: fallback.components,
        channel: who.channel,
        client: who.client,
        at: new Date(now).toISOString(),
      };
      this.analytics(event);
    } else if (!fallback && (instance.fallbackSince !== null || instance.timerLeft !== null)) {
      const due = instance.timerLeft !== null && instance.timerDue !== null ? Math.min(instance.timerDue, now + instance.timerLeft) : null;
      await this.store.endFallback(instance.id, instance.etag, instance.fallbackSince, now, due);
    }
  }

  // A guard that fails with an error does not hold. Only previews ask, on a context someone wrote.
  private guardHolds(tr: Transition, context: JsonObject): boolean {
    if (tr.guard === null) return true;
    try {
      return this.registry.guards[tr.guard]!(context, null) === true;
    } catch {
      return false;
    }
  }
}

// Copies the values at paths of one context to paths of another, `to` → `from`, leaving out those with none or null.
function copyPaths(mapping: Record<string, string>, from: JsonObject, into: JsonObject): JsonObject {
  for (const [to, path] of Object.entries(mapping)) {
    const value = getPath(from, path);
    if (value !== undefined && value !== null) setPath(into, to, structuredClone(value));
  }
  return into;
}

// A context sent to the engine: a JSON object with only the top-level keys the journey declares.
function checkContext(journey: Journey, context: Json | undefined, what: string): JsonObject {
  const ctx = context ?? {};
  if (!isPlainObject(ctx)) throw new Problem(400, 'bad-request', 'Bad request', `The ${what} must be a JSON object`);
  const undeclared = Object.keys(ctx).filter((k) => !journey.contextKeys.includes(k));
  if (undeclared.length) {
    throw new Problem(422, 'invalid-context', `Invalid ${what}`, `Not declared in the journey's context: ${undeclared.join(', ')}`);
  }
  return ctx;
}

/**
 * The initial context a client sent, checked: only what the journey's `startContext` lists. Values
 * from the host, and from the journeys that go on to this one or call it, go straight to start.
 */
export function clientContext(journey: Journey, body: Json | undefined): JsonObject {
  const context = checkContext(journey, body, 'initial context');
  const refused = notAllowed(context, journey.startContext);
  if (refused.length) {
    throw new Problem(422, 'invalid-context', 'Invalid initial context', `A client may not set: ${refused.join(', ')}`);
  }
  return context;
}

// The paths in a context that are neither in `allowed` nor inside a path that is.
function notAllowed(context: JsonObject, allowed: string[][], at = ''): string[] {
  return Object.entries(context).flatMap(([key, value]) => {
    const inside = allowed.filter((path) => path[0] === key).map((path) => path.slice(1));
    if (inside.some((path) => path.length === 0)) return [];
    if (inside.length && isPlainObject(value)) return notAllowed(value, inside, `${at}${key}.`);
    return [`${at}${key}`];
  });
}

/** The answer for an instance that does not exist, and for one the caller may not see, so neither tells the other apart. */
const noInstance = (journeyId: string, id: string) => new Problem(404, 'not-found', 'Instance not found', `No instance "${id}" of ${journeyId}`);

/** The answer to a request whose session is missing, has ended or is someone else's. */
export const noSession = () => new Problem(401, 'no-session', 'No session', 'The request has no valid session');

export function etagOf(instance: Instance): string {
  return `"v${instance.etag}"`;
}

function etagMatches(header: string, etag: number): boolean {
  return header
    .split(',')
    .map((s) => s.trim())
    .some((t) => t === '*' || t === `"v${etag}"`);
}

/** An event read without a lock that must run once, or lost a race with another process: it runs again under the row lock. */
class NeedsLock extends Error {}
