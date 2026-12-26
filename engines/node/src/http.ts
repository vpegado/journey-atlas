import type { IncomingMessage, ServerResponse } from 'node:http';
import { acceptsEventStream, KEEP_ALIVE_MS } from './changes.ts';
import type { Authoring } from './authoring.ts';
import type { Changes } from './changes.ts';
import { negotiateLocale } from './copy.ts';
import { clientContext, etagOf, noSession, PreconditionFailed, Problem } from './engine.ts';
import type { Engine } from './engine.ts';
import { coverageOf, healthHtml, healthReport } from './health.ts';
import { definitionOf } from './journeys.ts';
import { parseAppComponents } from './schemas.ts';
import type { AccessRequest, Caller, Instance, Json, Session } from './types.ts';

export const MEDIA_TYPE = 'application/vnd.journey-atlas+json; version=1';
const ACCEPTED = ['application/vnd.journey-atlas+json', 'application/json', 'application/*', '*/*'];
const MAX_BODY = 1024 * 1024;

type Handler = (req: IncomingMessage, res: ServerResponse, params: string[]) => void | Promise<void>;

function acceptable(header: string | undefined): boolean {
  if (!header) return true;
  return header.split(',').some((range) => {
    const [type = '', ...params] = range.trim().split(';').map((s) => s.trim());
    const q = params.find((p) => p.startsWith('q='));
    return ACCEPTED.includes(type.toLowerCase()) && (!q || Number(q.slice(2)) > 0);
  });
}

async function readJson(req: IncomingMessage): Promise<Json | undefined> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Problem(413, 'bad-request', 'Body too large', 'The body is over 1 MiB');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return undefined;
  try {
    return JSON.parse(text) as Json;
  } catch {
    throw new Problem(400, 'bad-request', 'Bad request', 'The body is not valid JSON');
  }
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': MEDIA_TYPE, 'Content-Length': Buffer.byteLength(payload), ...headers });
  res.end(payload);
}

function sendProblem(res: ServerResponse, problem: Problem): void {
  const payload = JSON.stringify(problem);
  res.writeHead(problem.status, {
    'Content-Type': 'application/problem+json',
    'Content-Length': Buffer.byteLength(payload),
    // A 401 must name a scheme; how a session is proven is the host's own.
    ...(problem.status === 401 ? { 'WWW-Authenticate': 'Journey-Session' } : {}),
  });
  res.end(payload);
}

const channelOf = (req: IncomingMessage) => (req.headers['journey-channel'] as string | undefined) || 'unknown';
const clientOf = (req: IncomingMessage) => (req.headers['journey-client'] as string | undefined)?.trim() || null;
const componentsOf = (req: IncomingMessage) => parseAppComponents(req.headers['journey-components']);
/** A step's body differs by language, and by the component versions the app said it has. */
const VARY = 'Accept-Language, Journey-Components';

const CHANGES = /^\/journeys\/([^/]+)\/instances\/([^/]+)\/changes$/;

/** Finds who a request comes from, by its token or a gateway's signed header; null without a valid session. */
export type Identify = (req: IncomingMessage) => Caller | null | Promise<Caller | null>;

/**
 * Called once a step that signed its session in is saved, before it is answered. Returns headers to
 * add to the answer, such as the token that replaces the session's old one.
 */
export type OnSignIn = (req: IncomingMessage, session: Session) => Record<string, string> | Promise<Record<string, string>>;

export interface HandlerOptions {
  defaultLocale: string;
  /** Turns sessions on; see "Sessions and access" in engines/README.md. Without it, anyone may use any instance. */
  identify?: Identify;
  /** With sessions on, whether a request may read /health. Default: none may. */
  healthAccess?: (req: IncomingMessage) => boolean | Promise<boolean>;
  /** With sessions on, called when a step has signed its session in; see OnSignIn. */
  onSignIn?: OnSignIn;
  /** Analytics events from test runs, for the health dashboard's coverage. Read on each request to /health. */
  coverage?: () => Iterable<unknown> | Promise<Iterable<unknown>>;
  /** Change streams; without them, the changes resource answers 404. */
  changes?: Changes;
  /** Whether to serve the definition and preview endpoints; see "Inspector" in engines/README.md. Default false. */
  inspector?: boolean;
  /** What the journey editor reads and checks drafts with; served with the inspector. */
  authoring?: Authoring;
}

/**
 * A request handler for node:http, and middleware for Express, Connect and the like. It serves the
 * journey API under the engine's basePath, which it strips when the host has not. A request for
 * any other path goes to `next` when there is one, and is answered 404 otherwise.
 */
export type JourneyHandler = (req: IncomingMessage, res: ServerResponse, next?: (error?: unknown) => void) => Promise<void>;

export function createHandler(engine: Engine, { defaultLocale, coverage = () => [], changes, inspector = false, authoring, identify, healthAccess, onSignIn }: HandlerOptions): JourneyHandler {
  const basePath = engine.basePath;
  // Who a request comes from; null when sessions are off. No session is 401, before anything else is told.
  const callerOf = async (req: IncomingMessage): Promise<Caller | null> => {
    if (!identify) return null;
    const caller = await identify(req);
    if (!caller) throw noSession();
    if (typeof caller.session !== 'string' || !caller.session || caller.session === 'system' || caller.user === '') {
      throw new Error('identify must return a session id, which cannot be "system", and a user id or none');
    }
    return caller;
  };
  // Checked before an instance is read or its body answered, since reading a step can pause its
  // timer and a 412 holds the whole step.
  const allow = async (req: IncomingMessage, id: string, iid: string, action: AccessRequest['action']): Promise<Session | null> => {
    const caller = await callerOf(req);
    return caller && engine.authorize(caller, id, iid, action);
  };
  // With sessions on, what one person sees must not be kept for the next.
  const personal: Record<string, string> = identify ? { 'Cache-Control': 'no-store' } : {};
  const instanceResponse = async (req: IncomingMessage, res: ServerResponse, instance: Instance, session: Session | null, status: number, extra: Record<string, string> = {}) => {
    const journey = engine.definitionFor(instance);
    const locale = negotiateLocale(req.headers['accept-language'], journey.locales, defaultLocale);
    const representation = engine.representation(instance, { locale, channel: channelOf(req), components: componentsOf(req), session });
    await engine.settleFallback(instance, representation.fallback, { channel: channelOf(req), client: clientOf(req) });
    send(res, status, representation, {
      ETag: etagOf(instance),
      'Content-Language': locale,
      Vary: VARY,
      ...personal,
      ...extra,
    });
  };

  const listJourneys: Handler = (_req, res) => {
    const journeys = [...engine.journeys.values()].map((j) => ({
      id: j.id,
      name: j.name,
      path: j.path,
      version: j.version,
      ...(inspector ? { candidate: engine.candidates.get(j.id)?.version ?? null } : {}),
      links: { self: { href: `${basePath}/journeys/${j.id}` } },
    }));
    send(res, 200, { journeys });
  };

  // The version of a journey a request asks for with ?version=, or its current one.
  const versionOf = async (req: IncomingMessage, id: string) => {
    const version = new URL(req.url!, 'http://localhost').searchParams.get('version');
    if (version !== null && !/^[1-9]\d{0,8}$/.test(version)) throw new Problem(400, 'bad-request', 'Bad request', 'version must be a whole number above 0');
    return engine.journeyVersion(id, version === null ? null : Number(version));
  };

  const getJourney: Handler = async (req, res, [id = '']) => {
    const j = await versionOf(req, id);
    send(res, 200, {
      id: j.id,
      name: j.name,
      path: j.path,
      version: j.version,
      tier: j.tier,
      channels: j.channels,
      locales: j.locales,
      initial: j.initial,
      states: Object.keys(j.states),
      stages: j.stages.map((s) => ({ id: s.id, states: s.states, ...(s.enter ? { enter: s.enter } : {}) })),
      links: { self: { href: `${basePath}/journeys/${j.id}` }, instances: { href: `${basePath}/journeys/${j.id}/instances`, method: 'POST' } },
    });
  };

  const getDefinition: Handler = async (req, res, [id = '']) => send(res, 200, definitionOf(await versionOf(req, id)));

  const previewState: Handler = async (req, res, [id = '', state = '']) => {
    const journey = await versionOf(req, id);
    const body = await readJson(req);
    const locale = negotiateLocale(req.headers['accept-language'], journey.locales, defaultLocale);
    send(res, 200, engine.preview(journey, state, body, { locale, channel: channelOf(req), components: componentsOf(req) }), { 'Content-Language': locale, Vary: VARY });
  };

  const getSource: Handler = (_req, res, [id = '']) => {
    engine.journey(id);
    const source = authoring?.source(id);
    if (!source) throw new Problem(404, 'not-found', 'Source not found', `The host gave no source file for ${id}`);
    send(res, 200, source);
  };

  const getCopySource: Handler = (_req, res) => send(res, 200, { files: authoring?.copySources() ?? [] });

  const getAuthoring: Handler = (_req, res) => send(res, 200, authoring?.options() ?? {});

  // A draft's body: { journey, copy?, ... }, where copy holds catalog entries over the loaded ones.
  const draftOf = async (req: IncomingMessage) => {
    const body = await readJson(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Problem(400, 'bad-request', 'Bad request', 'The body must be a JSON object');
    const { journey, copy } = body;
    if (journey === undefined) throw new Problem(400, 'bad-request', 'Bad request', 'The body has no journey');
    if (copy !== undefined && (!copy || typeof copy !== 'object' || Array.isArray(copy))) {
      throw new Problem(400, 'bad-request', 'Bad request', 'copy must be an object of catalog entries');
    }
    if (!authoring) throw new Problem(404, 'not-found', 'Not found', 'Drafts are not served');
    return { body, result: authoring.compile(journey, copy) };
  };

  const validateDraft: Handler = async (req, res) => send(res, 200, { errors: (await draftOf(req)).result.errors });

  const previewDraft: Handler = async (req, res) => {
    const { body, result } = await draftOf(req);
    if (typeof body.state !== 'string') throw new Problem(400, 'bad-request', 'Bad request', 'The body has no state');
    if (!result.journey) throw new Problem(422, 'invalid-journey', 'Invalid journey', 'The draft does not validate', { errors: result.errors });
    const locale = negotiateLocale(req.headers['accept-language'], result.journey.locales, defaultLocale);
    const preview = engine.previewJourney(result.journey, result.copy, body.state, body.context, { locale, channel: channelOf(req), components: componentsOf(req) });
    send(res, 200, preview, { 'Content-Language': locale, Vary: VARY });
  };

  const startInstance: Handler = async (req, res, [id = '']) => {
    const caller = await callerOf(req);
    engine.journey(id);
    const body = await readJson(req);
    // What a client may set is for the version it gets to say.
    const chosen = await engine.choose(id, caller ?? {});
    const context = clientContext(chosen, body);
    const session = caller && (await engine.openSession(caller));
    const instance = await engine.start(id, context, channelOf(req), clientOf(req), { session: session?.id ?? null, key: caller?.key ?? null, chosen });
    await instanceResponse(req, res, instance, session, 201, { Location: `${basePath}/journeys/${id}/instances/${instance.id}` });
  };

  const getInstance: Handler = async (req, res, [id = '', iid = '']) => {
    const session = await allow(req, id, iid, 'read');
    await instanceResponse(req, res, await engine.get(id, iid), session, 200);
  };

  const getHistory: Handler = async (req, res, [id = '', iid = '']) => {
    await allow(req, id, iid, 'read');
    send(res, 200, { entries: await engine.history(id, iid) }, personal);
  };

  const fireEvent: Handler = async (req, res, [id = '', iid = '', event = '']) => {
    const session = await allow(req, id, iid, 'fire');
    const body = (await readJson(req)) ?? {};
    try {
      const ifMatch = req.headers['if-match'];
      const stepped = await engine.step(id, iid, event, body, { ...(ifMatch ? { ifMatch } : {}), channel: channelOf(req), client: clientOf(req), session });
      const signedIn = session && stepped.session?.signedInAt && stepped.session.signedInAt !== session.signedInAt ? stepped.session : null;
      const extra = (signedIn && (await onSignIn?.(req, signedIn))) || {};
      await instanceResponse(req, res, stepped.instance, stepped.session, 200, extra);
    } catch (e) {
      if (e instanceof PreconditionFailed) await instanceResponse(req, res, e.instance, session, 412);
      else throw e;
    }
  };

  // The instance's versions as server-sent events: the current one first, then each newer one,
  // with a keep-alive comment that also reads the version again. See "Changes" in engines/README.md.
  const streamChanges = async (req: IncomingMessage, res: ServerResponse, [id = '', iid = '']: string[]) => {
    if (!changes) throw new Problem(404, 'not-found', 'Not found', 'This server streams no changes');
    if (!acceptsEventStream(req.headers.accept)) {
      throw new Problem(406, 'not-acceptable', 'Not acceptable', 'This resource is served as text/event-stream');
    }
    const caller = await callerOf(req);
    if (caller) await engine.authorize(caller, id, iid, 'read');
    let last = 0;
    let open = false;
    let early = 0;
    let ended = false;
    const send = (etag: number) => {
      if (!open) return void (early = Math.max(early, etag));
      if (etag <= last) return;
      last = etag;
      res.write(`event: change\ndata: ${JSON.stringify({ etag: `"v${etag}"` })}\n\n`);
    };
    // The session ended, or the engine is stopping: also while the stream is still opening.
    const end = () => {
      ended = true;
      if (open) res.end();
    };
    // Cleaned up when the client goes, even while the stream is still opening.
    let gone = false;
    let cleanup = () => {};
    res.on('close', () => {
      gone = true;
      cleanup();
    });
    // Subscribed before the read, so a change saved in between is not missed.
    const unsubscribe = await changes.subscribe(iid, { session: caller?.session ?? null, change: send, end });
    cleanup = unsubscribe;
    if (gone) return unsubscribe();
    let instance: Instance;
    try {
      instance = await engine.get(id, iid);
    } catch (e) {
      unsubscribe();
      throw e;
    }
    if (gone) return;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    open = true;
    send(Math.max(instance.etag, early));
    if (ended) return void res.end();
    const keepAlive = setInterval(() => {
      res.write(': keep-alive\n\n');
      // Asked again each time, so a session that has ended does not keep its streams.
      const allowed = caller ? engine.authorize(caller, id, iid, 'read') : Promise.resolve();
      allowed.then(() => engine.get(id, iid)).then((i) => send(i.etag), (e) => void (caller && e instanceof Problem && res.end()));
    }, KEEP_ALIVE_MS);
    cleanup = () => {
      clearInterval(keepAlive);
      unsubscribe();
    };
  };

  // The health dashboard: HTML for browsers, JSON when asked for. See "Health dashboard" in engines/README.md.
  const health = async (req: IncomingMessage, res: ServerResponse, url: URL) => {
    if (req.method !== 'GET') throw new Problem(405, 'method-not-allowed', 'Method not allowed', `${req.method} is not allowed here`);
    if (identify && (await healthAccess?.(req)) !== true) throw new Problem(403, 'forbidden', 'Forbidden', 'The health dashboard is not open to this request');
    const days = Number(url.searchParams.get('days') ?? '28');
    const min = Number(url.searchParams.get('min') ?? '20');
    if (!(days > 0) || !Number.isInteger(min) || min < 1) {
      throw new Problem(400, 'bad-request', 'Bad request', 'days must be above 0, and min a whole number of at least 1');
    }
    const report = healthReport([...engine.journeys.values()], await engine.healthRows(), coverageOf(await coverage()), { now: engine.now(), days, minSample: min },
      (await engine.releases()).map((release) => ({ journey: engine.candidates.get(release.journey)!, release })));
    const accept = (req.headers.accept ?? '').toLowerCase();
    const json = accept.includes('application/json') && !accept.includes('text/html');
    const body = json ? JSON.stringify(report) : healthHtml(report);
    res.writeHead(200, {
      'Content-Type': json ? 'application/json' : 'text/html; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
      Vary: 'Accept',
    });
    res.end(body);
  };

  const routes: [string, RegExp, Handler][] = [
    ['GET', /^\/journeys$/, listJourneys],
    ['GET', /^\/journeys\/([^/]+)$/, getJourney],
    ['POST', /^\/journeys\/([^/]+)\/instances$/, startInstance],
    ['GET', /^\/journeys\/([^/]+)\/instances\/([^/]+)$/, getInstance],
    ['GET', /^\/journeys\/([^/]+)\/instances\/([^/]+)\/history$/, getHistory],
    // Only to answer 405 for other methods: GET is handled above, before the media type check.
    ['GET', CHANGES, () => undefined],
    ['POST', /^\/journeys\/([^/]+)\/instances\/([^/]+)\/events\/([^/]+)$/, fireEvent],
  ];
  if (inspector) {
    routes.push(
      ['GET', /^\/journeys\/([^/]+)\/definition$/, getDefinition],
      ['POST', /^\/journeys\/([^/]+)\/states\/([^/]+)\/preview$/, previewState],
      ['GET', /^\/journeys\/([^/]+)\/source$/, getSource],
      ['GET', /^\/copy\/source$/, getCopySource],
      ['GET', /^\/authoring$/, getAuthoring],
      ['POST', /^\/drafts\/validate$/, validateDraft],
      ['POST', /^\/drafts\/preview$/, previewDraft],
    );
  }

  // A journey's path names it in a URL as its id does.
  const journeyParams = (path: string, groups: (string | undefined)[]) => {
    const params = groups.map((s) => decodeURIComponent(s ?? ''));
    if (path.startsWith('/journeys/') && params[0]) params[0] = engine.journeyIdFor(params[0]);
    return params;
  };

  return async (req, res, next) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      let path = url.pathname;
      if (basePath && (path === basePath || path.startsWith(`${basePath}/`))) path = path.slice(basePath.length) || '/';
      const ours = path === '/health' || path === '/journeys' || path.startsWith('/journeys/') ||
        (inspector && (path === '/copy/source' || path === '/authoring' || path.startsWith('/drafts/')));
      if (!ours && next) return next();
      if (path === '/health') return await health(req, res, url);
      const stream = CHANGES.exec(path);
      if (stream && req.method === 'GET') return await streamChanges(req, res, journeyParams(path, stream.slice(1)));
      if (!acceptable(req.headers.accept)) {
        throw new Problem(406, 'not-acceptable', 'Not acceptable', `This server serves ${MEDIA_TYPE}`);
      }
      let pathMatched = false;
      for (const [method, pattern, handler] of routes) {
        const m = pattern.exec(path);
        if (!m) continue;
        pathMatched = true;
        if (method !== req.method) continue;
        await handler(req, res, journeyParams(path, m.slice(1)));
        return;
      }
      if (pathMatched) throw new Problem(405, 'method-not-allowed', 'Method not allowed', `${req.method} is not allowed here`);
      throw new Problem(404, 'not-found', 'Not found', `No resource at ${url.pathname}`);
    } catch (e) {
      if (res.headersSent) {
        // A change stream that failed after it opened: all that is left is to close it.
        res.destroy(e as Error);
        return;
      }
      if (e instanceof Problem) return sendProblem(res, e);
      engine.reportError(e, `${req.method} ${req.url} failed`);
      sendProblem(res, new Problem(500, 'internal', 'Internal error', 'The engine failed; see its log'));
    }
  };
}
