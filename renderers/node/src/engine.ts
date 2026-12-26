// A client for one engine's JSON API, as engines/README.md describes it.
import type { Representation, JourneySummary } from './pages.ts';
import type { Json, ViewNode } from './render.ts';

const MEDIA_TYPE = 'application/vnd.journey-atlas+json; version=1';

export interface Problem {
  type: string;
  title: string;
  status: number;
  detail?: string;
  errors?: { field: string; message: string }[];
}

export type EngineResult =
  | { kind: 'ok'; status: number; rep: Representation; etag: string; locale: string; location?: string }
  | { kind: 'conflict'; rep: Representation; etag: string; locale: string }
  | { kind: 'problem'; status: number; slug: string; problem: Problem };

/** The engine could not be reached, or answered with something that is not the API. */
/** A stage as a journey's summary gives it. */
export interface JourneyStage {
  id: string;
  states: string[];
  enter?: { event: string; values: { [key: string]: Json } };
}

export class EngineUnavailable extends Error {}

/** A transition in a journey's definition, always in object form. */
export interface DefinitionTransition {
  target: string;
  guard?: string;
  invoke?: string;
  onError?: string;
  checkRequired?: boolean;
  /** Only on an `anyState` timer: an ISO 8601 duration. */
  after?: string;
}

/** A view in a journey's definition: text props are copy keys, `{ key, args }`. */
export interface DefinitionView {
  component: string;
  props?: { [name: string]: Json };
  children?: DefinitionView[];
}

export interface DefinitionCall {
  journey: string;
  context?: Record<string, string>;
  on: Record<string, { target: string; context?: Record<string, string> }>;
  onError: string;
}

export interface DefinitionState {
  type?: string;
  outcome?: string;
  view?: DefinitionView;
  on?: Record<string, DefinitionTransition>;
  always?: DefinitionTransition[];
  load?: string | string[];
  onLoadError?: string;
  /** The journey the state calls and waits for, and where each outcome it can end in leads. */
  call?: DefinitionCall;
  /** Example contexts only this state needs, beside the journey's. */
  examples?: Record<string, { [key: string]: Json }>;
}

/** A journey file as the engine's definition endpoint gives it. See "Inspector" in engines/README.md. */
export interface JourneyDefinition {
  id: string;
  name?: string;
  version: number;
  tier?: string;
  lifecycle?: string;
  persona?: string;
  goal?: string;
  trio?: Record<string, string>;
  channels?: string[];
  locales: string[];
  stages?: { id: string; states: string[] }[];
  examples?: Record<string, { [key: string]: Json }>;
  machine: {
    initial: string;
    guards?: Record<string, string>;
    anyState?: Record<string, DefinitionTransition>;
    states: Record<string, DefinitionState>;
  };
}

/** Where a transition leads, and whether its guard holds on the preview's context. */
export interface PreviewTransition {
  target: string;
  guard: string | null;
  passes: boolean;
}

/** A state drawn on a context without an instance, from the engine's preview endpoint. */
export interface Preview {
  journey: string;
  version: number;
  state: string;
  outcome?: string | null;
  view: ViewNode | null;
  context: { [key: string]: Json };
  actions: Record<string, PreviewTransition>;
  always?: PreviewTransition[];
  next?: string;
  /** Only when the app the preview was asked for cannot draw the step: what it lacks. */
  fallback?: { reason: string; components: string[] };
}

/** The parts of the engine's health dashboard the inspector shows. */
export interface HealthReport {
  journeys: { id: string; overall: string; release?: VersionHealth | null }[];
}

/** A journey's current version and its candidate, measured since the candidate first got a share. */
export interface VersionHealth {
  candidate: number;
  /** In percent of new instances. */
  share: number;
  since: string | null;
  versions: { version: number; overall: string; dimensions: { dimension: string; value: number | null; status: string; counts: Record<string, number> }[] }[];
}

/** A file as the engine read it: its path from the engine's base folder, and its text. */
export interface SourceFile {
  path: string;
  text: string;
}

/** What a draft may use; see "Authoring" in engines/README.md. */
export interface AuthoringOptions {
  components: ComponentSchema[];
  guards: string[];
  services: string[];
  providers: string[];
  contextRefs: string[];
  supported: { platforms: Record<string, { oldest: string; components: string[] }>; accepted?: Record<string, string> } | null;
}

/** A component schema, as the design system writes it. */
export interface ComponentSchema {
  component: string;
  version: string;
  description?: string;
  props?: { [name: string]: PropSchema };
  children?: { [key: string]: Json };
}

/** A prop in a component schema: its type, such as text, enum, action or component, and its rules. */
export interface PropSchema {
  type?: string;
  required?: boolean;
  enum?: string[];
  /** For a prop that holds a component, such as a form's button: that component's name. */
  component?: string;
  description?: string;
  [key: string]: Json | undefined;
}

export class EngineClient {
  readonly base: string;
  readonly fetch: typeof fetch;
  /** The token of the person this client asks for, with sessions; null for no one's. */
  token: string | null = null;
  /** Headers the host adds to each request for the person this client asks for, such as one that says who they are. */
  headers: Record<string, string> = {};
  private tokenChanged: (token: string, signedIn: boolean) => void = () => {};

  constructor(base: string, fetchImpl: typeof fetch = fetch) {
    this.base = base.replace(/\/$/, '');
    this.fetch = fetchImpl;
  }

  /** This client for one person: with their token, and told when the engine's host gives them another, and whether by signing in. */
  as(token: string | null, changed: (token: string, signedIn: boolean) => void): EngineClient {
    return Object.assign(Object.create(this) as EngineClient, { token, tokenChanged: changed });
  }

  /** This client with a host's own headers for one person, in place of a token. */
  with(headers: Record<string, string>): EngineClient {
    return Object.assign(Object.create(this) as EngineClient, { headers });
  }

  /**
   * Starts an anonymous session, whose token this client then uses. False when the engine's host
   * issues none, as when it has no sessions; see "Tokens" in engines/README.md.
   */
  async startSession(basePath: string): Promise<boolean> {
    const res = await this.call('POST', `${basePath}/sessions`, { accept: 'application/json' });
    if (res.status === 404) return false;
    if (!res.ok) throw new EngineUnavailable(`POST ${basePath}/sessions answered ${res.status}`);
    this.take(((await res.json()) as { token: string }).token, false);
    return true;
  }

  /** Signs the person out: their session ends. */
  async endSession(basePath: string): Promise<void> {
    const res = await this.call('DELETE', `${basePath}/sessions/current`, { accept: 'application/json' });
    await res.body?.cancel();
    if (!res.ok && res.status !== 404) throw new EngineUnavailable(`DELETE ${basePath}/sessions/current answered ${res.status}`);
  }

  private take(token: string, signedIn: boolean): void {
    this.token = token;
    this.tokenChanged(token, signedIn);
  }

  /** Whether the engine has a journey with this path or id. */
  async hasJourney(basePath: string, pathOrId: string): Promise<boolean> {
    const path = `${basePath}/journeys/${pathOrId}`;
    const res = await this.call('GET', path, {});
    await res.body?.cancel();
    if (!res.ok && res.status !== 404) throw new EngineUnavailable(`GET ${path} answered ${res.status}`);
    return res.ok;
  }

  /** The engine's journeys, at `<basePath>/journeys`. */
  async journeys(basePath: string, acceptLanguage: string | undefined): Promise<JourneySummary[]> {
    const res = await this.call('GET', `${basePath}/journeys`, { acceptLanguage });
    if (!res.ok) throw new EngineUnavailable(`GET ${basePath}/journeys answered ${res.status}`);
    return ((await res.json()) as { journeys: JourneySummary[] }).journeys;
  }

  /**
   * A journey's stages, from its summary at the representation's `journey` link: each with the
   * event, and values, that enters it from another stage, when it has one. An engine that does
   * not list stages gives none.
   */
  async stages(journeyHref: string): Promise<JourneyStage[]> {
    const res = await this.call('GET', journeyHref, {});
    if (!res.ok) throw new EngineUnavailable(`GET ${journeyHref} answered ${res.status}`);
    const body = (await res.json()) as { stages?: JourneyStage[] };
    return Array.isArray(body.stages) ? body.stages : [];
  }

  /** The definition of a journey's current version, or of the one asked for, or null when the engine has none: an unknown journey, or the inspector is off. */
  async definition(basePath: string, id: string, version?: number): Promise<JourneyDefinition | null> {
    const path = `${basePath}/journeys/${encodeURIComponent(id)}/definition${version === undefined ? '' : `?version=${version}`}`;
    const res = await this.call('GET', path, {});
    if (res.status === 404) return null;
    if (!res.ok) throw new EngineUnavailable(`GET ${path} answered ${res.status}`);
    return (await res.json()) as JourneyDefinition;
  }

  /** A state drawn on a context, in the locale the engine picks from `acceptLanguage`; null for an unknown state. */
  async preview(
    basePath: string,
    id: string,
    state: string,
    context: { [key: string]: Json },
    acceptLanguage: string | undefined,
    version?: number,
  ): Promise<{ preview: Preview; locale: string } | null> {
    const path = `${basePath}/journeys/${encodeURIComponent(id)}/states/${encodeURIComponent(state)}/preview${version === undefined ? '' : `?version=${version}`}`;
    const res = await this.call('POST', path, { acceptLanguage, body: context });
    if (res.status === 404) return null;
    if (!res.ok) throw new EngineUnavailable(`POST ${path} answered ${res.status}`);
    return { preview: (await res.json()) as Preview, locale: res.headers.get('content-language') ?? 'en' };
  }

  /** A journey's file as the engine read it, or null when it gives none. See "Authoring" in engines/README.md. */
  async source(basePath: string, id: string): Promise<SourceFile | null> {
    return this.authoringGet(`${basePath}/journeys/${encodeURIComponent(id)}/source`);
  }

  /** The copy files as the engine read them, in merge order, or null when it gives none. */
  async copySource(basePath: string): Promise<SourceFile[] | null> {
    return (await this.authoringGet<{ files: SourceFile[] }>(`${basePath}/copy/source`))?.files ?? null;
  }

  /** What a draft may use, or null when the engine does not say. */
  async authoring(basePath: string): Promise<AuthoringOptions | null> {
    return this.authoringGet(`${basePath}/authoring`);
  }

  /** A draft journey's validation errors, as at startup; empty when it is valid. */
  async validateDraft(basePath: string, journey: Json, copy: Json): Promise<string[]> {
    const path = `${basePath}/drafts/validate`;
    const res = await this.call('POST', path, { body: { journey, copy } });
    if (!res.ok) throw new EngineUnavailable(`POST ${path} answered ${res.status}`);
    return ((await res.json()) as { errors: string[] }).errors;
  }

  /** A state of a draft, drawn as a preview, or its errors when the draft does not validate, or null for an unknown state. */
  async previewDraft(
    basePath: string,
    draft: { journey: Json; copy: Json; state: string; context: { [key: string]: Json } },
    acceptLanguage: string | undefined,
    components?: string,
  ): Promise<{ preview: Preview; locale: string } | { errors: string[] } | null> {
    const path = `${basePath}/drafts/preview`;
    const res = await this.call('POST', path, { acceptLanguage, body: draft, ...(components ? { components } : {}) });
    if (res.status === 404) return null;
    if (res.status === 422) {
      const problem = (await res.json()) as { errors?: string[]; detail?: string };
      return { errors: problem.errors ?? [problem.detail ?? 'The draft does not validate'] };
    }
    if (!res.ok) throw new EngineUnavailable(`POST ${path} answered ${res.status}`);
    return { preview: (await res.json()) as Preview, locale: res.headers.get('content-language') ?? 'en' };
  }

  private async authoringGet<T>(path: string): Promise<T | null> {
    const res = await this.call('GET', path, {});
    if (res.status === 404) return null;
    if (!res.ok) throw new EngineUnavailable(`GET ${path} answered ${res.status}`);
    return (await res.json()) as T;
  }

  /** The health dashboard's ratings, or null when the engine does not give them. */
  async health(basePath: string): Promise<HealthReport | null> {
    try {
      const res = await this.call('GET', `${basePath}/health`, { accept: 'application/json' });
      return res.ok ? ((await res.json()) as HealthReport) : null;
    } catch {
      return null;
    }
  }

  get(path: string, acceptLanguage: string | undefined): Promise<EngineResult> {
    return this.result(this.call('GET', path, { acceptLanguage }));
  }

  post(path: string, body: Json, opts: { acceptLanguage?: string | undefined; ifMatch?: string | undefined }): Promise<EngineResult> {
    return this.result(this.call('POST', path, { ...opts, body }));
  }

  /**
   * Opens an instance's change stream. The answer is the engine's response, to pass on as it is;
   * aborting the signal closes it. There is no time limit: the stream stays open until then.
   */
  async changes(path: string, signal: AbortSignal): Promise<Response> {
    try {
      return await this.fetch(`${this.base}${path}`, {
        headers: { ...this.headers, Accept: 'text/event-stream', 'Journey-Channel': 'web', ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}) },
        signal,
      });
    } catch (err) {
      throw new EngineUnavailable(`GET ${path}: ${(err as Error).message}`);
    }
  }

  private async call(
    method: string,
    path: string,
    opts: { acceptLanguage?: string | undefined; ifMatch?: string | undefined; body?: Json; accept?: string; components?: string },
  ): Promise<Response> {
    // The renderer is the web channel: the engine picks web copy variants and records the channel.
    const headers: Record<string, string> = { ...this.headers, Accept: opts.accept ?? MEDIA_TYPE, 'Journey-Channel': 'web' };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (opts.components) headers['Journey-Components'] = opts.components;
    if (opts.acceptLanguage) headers['Accept-Language'] = opts.acceptLanguage;
    if (opts.ifMatch) headers['If-Match'] = opts.ifMatch;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    try {
      const res = await this.fetch(`${this.base}${path}`, {
        method,
        headers,
        ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
        signal: AbortSignal.timeout(15_000),
      });
      // The step signed the person in, which replaces their token.
      const replaced = res.headers.get('journey-token');
      if (replaced) this.take(replaced, true);
      return res;
    } catch (err) {
      throw new EngineUnavailable(`${method} ${path}: ${(err as Error).message}`);
    }
  }

  private async result(pending: Promise<Response>): Promise<EngineResult> {
    const res = await pending;
    const type = res.headers.get('content-type') ?? '';
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new EngineUnavailable(`answer ${res.status} is not JSON`);
    }
    const etag = res.headers.get('etag') ?? '';
    const locale = res.headers.get('content-language') ?? 'en';
    if (res.status === 412) return { kind: 'conflict', rep: body as Representation, etag, locale };
    if (res.ok) {
      const location = res.headers.get('location');
      return { kind: 'ok', status: res.status, rep: body as Representation, etag, locale, ...(location ? { location } : {}) };
    }
    if (!type.includes('problem+json')) throw new EngineUnavailable(`answer ${res.status} is not a problem`);
    const problem = body as Problem;
    return { kind: 'problem', status: res.status, slug: problem.type.split('/').pop() ?? '', problem };
  }
}
