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

export interface DefinitionState {
  type?: string;
  outcome?: string;
  view?: DefinitionView;
  on?: Record<string, DefinitionTransition>;
  always?: DefinitionTransition[];
  load?: string | string[];
  onLoadError?: string;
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
}

/** The parts of the engine's health dashboard the inspector shows. */
export interface HealthReport {
  journeys: { id: string; overall: string }[];
}

export class EngineClient {
  readonly base: string;
  readonly fetch: typeof fetch;

  constructor(base: string, fetchImpl: typeof fetch = fetch) {
    this.base = base.replace(/\/$/, '');
    this.fetch = fetchImpl;
  }

  /** The engine's journeys, at `<basePath>/journeys`. */
  async journeys(basePath: string, acceptLanguage: string | undefined): Promise<JourneySummary[]> {
    const res = await this.call('GET', `${basePath}/journeys`, { acceptLanguage });
    if (!res.ok) throw new EngineUnavailable(`GET ${basePath}/journeys answered ${res.status}`);
    return ((await res.json()) as { journeys: JourneySummary[] }).journeys;
  }

  /** A journey's definition, or null when the engine has none: an unknown journey, or the inspector is off. */
  async definition(basePath: string, id: string): Promise<JourneyDefinition | null> {
    const path = `${basePath}/journeys/${encodeURIComponent(id)}/definition`;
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
  ): Promise<{ preview: Preview; locale: string } | null> {
    const path = `${basePath}/journeys/${encodeURIComponent(id)}/states/${encodeURIComponent(state)}/preview`;
    const res = await this.call('POST', path, { acceptLanguage, body: context });
    if (res.status === 404) return null;
    if (!res.ok) throw new EngineUnavailable(`POST ${path} answered ${res.status}`);
    return { preview: (await res.json()) as Preview, locale: res.headers.get('content-language') ?? 'en' };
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
      return await this.fetch(`${this.base}${path}`, { headers: { Accept: 'text/event-stream', 'Journey-Channel': 'web' }, signal });
    } catch (err) {
      throw new EngineUnavailable(`GET ${path}: ${(err as Error).message}`);
    }
  }

  private async call(
    method: string,
    path: string,
    opts: { acceptLanguage?: string | undefined; ifMatch?: string | undefined; body?: Json; accept?: string },
  ): Promise<Response> {
    // The renderer is the web channel: the engine picks web copy variants and records the channel.
    const headers: Record<string, string> = { Accept: opts.accept ?? MEDIA_TYPE, 'Journey-Channel': 'web' };
    if (opts.acceptLanguage) headers['Accept-Language'] = opts.acceptLanguage;
    if (opts.ifMatch) headers['If-Match'] = opts.ifMatch;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    try {
      return await this.fetch(`${this.base}${path}`, {
        method,
        headers,
        ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
        signal: AbortSignal.timeout(15_000),
      });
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
