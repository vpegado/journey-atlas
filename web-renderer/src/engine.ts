// A client for one engine's JSON API, as engines/README.md describes it.
import type { Representation, JourneySummary } from './pages.ts';
import type { Json } from './render.ts';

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
    opts: { acceptLanguage?: string | undefined; ifMatch?: string | undefined; body?: Json },
  ): Promise<Response> {
    // The renderer is the web channel: the engine picks web copy variants and records the channel.
    const headers: Record<string, string> = { Accept: MEDIA_TYPE, 'Journey-Channel': 'web' };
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
