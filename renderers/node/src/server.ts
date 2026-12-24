// The renderer's request handler. It mirrors the engine's URL space, so a link the engine returns
// is also a page here: GET an instance for its step, POST an event to move on. htmx requests (with
// HX-Request) get the step's <section> alone; others get a whole page.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { extname } from 'node:path';
import { EngineClient, EngineUnavailable } from './engine.ts';
import type { EngineResult, JourneyStage } from './engine.ts';
import { createEditor, EDIT } from './editor.ts';
import type { EditRequest } from './editor.ts';
import { createInspector } from './inspector.ts';
import { addressOf, createPages } from './pages.ts';

export { addressOf };
import type { Representation, Script, StepOptions } from './pages.ts';
import type { WebMapping } from './mapping.ts';
import type { Json } from './render.ts';
import { Messages } from './messages.ts';
import type { MessageKey, MessageOverrides } from './messages.ts';

/** The host's design system, as the renderer uses it. */
export interface DesignSystem {
  /** How each component that journeys' views name becomes the design system's elements. */
  mapping: WebMapping;
  /**
   * The event the design system's elements fire for an action, bubbling and composed, with the
   * action's name in `detail.action`, a form's values in `detail.values`, and `detail.auto` when
   * no person fired it, such as a waiting step's check.
   */
  actionEvent: string;
  /** Files served under `<basePath>/assets/`, by name: name → path on disk. */
  assets?: Record<string, string>;
  /** Style sheets every page loads, in order: asset names or URLs. */
  stylesheets?: string[];
  /** Scripts every page loads, in order: asset names or URLs, as modules unless `module` is false. */
  scripts?: Script[];
}

export interface RendererOptions {
  /** The engine's URL without its base path, such as `http://localhost:4001`, or a client for it. */
  engine: string | EngineClient;
  designSystem: DesignSystem;
  /**
   * The engine's base path. The renderer serves the same paths as the engine, so the links in
   * the engine's answers are pages here, and needs to be mounted at the same base path.
   */
  basePath?: string;
  /** More languages, or other text for the renderer's own messages; see DEFAULT_MESSAGES. */
  messages?: MessageOverrides;
  /** Whether `<basePath>/` lists the engine's journeys with a button to start each. Default true. */
  journeyList?: boolean;
  /**
   * Whether to serve the journey inspector under `<basePath>/inspector/`. It needs the engine's
   * definition and preview endpoints, which the engine serves only with its own inspector option.
   * Default false.
   */
  inspector?: boolean;
  /**
   * Whether the inspector offers the journey editor under `<basePath>/inspector/journeys/{id}/edit`.
   * It needs the inspector and the engine's authoring endpoints. Default false.
   */
  editor?: boolean;
  /**
   * For an engine whose host issues session tokens; see "Tokens" in engines/README.md. The renderer
   * keeps each person's token in a cookie no script can read, starts an anonymous session when a
   * journey is started without one, and shows a step that offers to sign in where the engine lets no
   * one in. With an engine whose host issues none, nothing changes. Default: no sessions.
   */
  sessions?: SessionOptions | HostSessions;
  log?: (line: string) => void;
}

export interface SessionOptions {
  /** The journey that signs a person in, by its id or path, such as `J-015`. Without it, no one is offered to. */
  signIn?: string;
  /**
   * Whether the cookies are only for HTTPS, as they must be in production. Browsers count
   * `http://localhost` as secure, except Safari. Default true.
   */
  secure?: boolean;
}

/**
 * Sessions the host keeps itself, as when it signs people in with OpenID Connect: for an engine that
 * trusts what the host says about them, such as in a signed header. The renderer's **Sign in** button
 * posts the path to come back to, as `return`, to `<basePath>/sign-in`, and **Sign out** posts to
 * `<basePath>/sign-out`. The host answers both before it hands a request to the renderer.
 */
export interface HostSessions {
  /**
   * Who a request comes from. `starting` is true when it starts a journey: someone without a session
   * needs one then, and the host sets its cookie on the response.
   */
  visitor(req: IncomingMessage, res: ServerResponse, starting: boolean): HostVisitor | Promise<HostVisitor>;
}

export interface HostVisitor {
  /** Headers that tell the engine who asks, sent with each request to it; none without a session. */
  headers: Record<string, string>;
  /** Whether the person has signed in. */
  signedIn: boolean;
}

/** Whoever a request comes from: the engine as they may use it, and where they were going when asked to sign in. */
interface Visitor {
  api: EngineClient;
  /** Whether they have signed in, as far as the renderer knows: the session may have ended since. */
  signedIn: boolean;
  /** The path to go back to once signed in, which is then forgotten; null for none. */
  signedInFrom: () => string | null;
}

/** For `node:http` (`createServer(handler)`) or Express-style middleware, which passes `next`. */
export type RendererHandler = (req: IncomingMessage, res: ServerResponse, next?: (err?: unknown) => void) => void;

const require = createRequire(import.meta.url);
const here = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));

/** The renderer's own assets, served under `<basePath>/assets/renderer/`. */
const OWN_ASSETS: Record<string, string> = {
  'htmx.min.js': require.resolve('htmx.org/dist/htmx.min.js'),
  'idiomorph-ext.min.js': require.resolve('idiomorph/dist/idiomorph-ext.min.js'),
  'journey.js': here('../public/journey.js'),
  'renderer.css': here('../public/renderer.css'),
  'inspector.js': here('../public/inspector.js'),
  'inspector.css': here('../public/inspector.css'),
  'workspace.js': here('../public/workspace.js'),
  'theme.js': here('../public/theme.js'),
  'editor.js': here('../public/editor.js'),
};

const INSTANCE = /^\/journeys\/([^/]+)\/instances\/([^/]+)$/;
const EVENT = /^\/journeys\/([^/]+)\/instances\/([^/]+)\/events\/([^/]+)$/;
const START = /^\/journeys\/([^/]+)\/instances$/;
const CHANGES = /^\/journeys\/([^/]+)\/instances\/([^/]+)\/changes$/;
/** An instance's address: `/{journey path}/{instance}`, then its stage when it has one. */
const ADDRESS = /^\/([^/]+)\/([^/]+)(?:\/([^/]+))?$/;
/** First path segments the renderer serves other things under, which no journey path may be. */
const RESERVED = new Set(['journeys', 'inspector', 'assets']);


/** A path to go back to: on this site, with nothing a browser could read as another one. */
const LOCAL_PATH = /^(?:\/[\w.%~-]+)+$/;

/** A path the host may send a person back to after signing in, or null when it could lead to another site. */
export const localPath = (path: string | null | undefined): string | null => (path && LOCAL_PATH.test(path) ? path : null);

/** How long a cookie lasts: as long as browsers keep one, since the engine's host decides when a token expires. */
const COOKIE_DAYS = 400;
/** How long someone who was asked to sign in is taken back to where they were. */
const RETURN_SECONDS = 15 * 60;

function readCookie(req: IncomingMessage, name: string): string | null {
  for (const pair of (req.headers.cookie ?? '').split(';')) {
    const at = pair.indexOf('=');
    if (at > 0 && pair.slice(0, at).trim() === name) return pair.slice(at + 1).trim();
  }
  return null;
}

const CONTENT_TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json',
};

/** What the renderer shows above the step for each problem the engine can answer an event with. */
const PROBLEM_NOTICES: Record<string, MessageKey> = {
  'invalid-input': 'invalidInput',
  'guard-failed': 'guardFailed',
  'event-not-allowed': 'notAllowed',
  'journey-finished': 'finished',
  'invoke-failed': 'unavailable',
};

const isObject = (v: unknown): v is { [key: string]: Json } => typeof v === 'object' && v !== null && !Array.isArray(v);

function setPath(obj: { [key: string]: Json }, path: string, value: Json): void {
  const parts = path.split('.');
  let cur = obj;
  for (const part of parts.slice(0, -1)) {
    if (!isObject(cur[part])) cur[part] = {};
    cur = cur[part] as { [key: string]: Json };
  }
  cur[parts.at(-1)!] = value;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 1_000_000) throw new Error('body too large');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** How long to wait, each time, for a caller to go on after the journey it called has ended. */
const RETURN_WAITS_MS = [50, 100, 200, 400, 800];

/** The web renderer, in front of one engine, with the host's design system. */
export function createRenderer(opts: RendererOptions): RendererHandler {
  const engine = typeof opts.engine === 'string' ? new EngineClient(opts.engine) : opts.engine;
  const log = opts.log ?? ((line: string) => console.log(line));
  const base = (opts.basePath ?? '').replace(/\/+$/, '');
  const ds = opts.designSystem;
  const messages = new Messages(opts.messages);
  const sessions = opts.sessions ?? null;
  const hosted = sessions && 'visitor' in sessions ? sessions : null;
  const own = sessions && !('visitor' in sessions) ? sessions : null;
  // The prefix makes a browser refuse one set by another subdomain or without HTTPS.
  const secure = own?.secure ?? true;
  const cookieName = (name: string) => `${secure ? '__Host-' : ''}${name}`;
  const setCookie = (res: ServerResponse, name: string, value: string, seconds: number) =>
    res.appendHeader('Set-Cookie', `${cookieName(name)}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);

  /** Who a request comes from: the cookie holds their token after `1.` when they have signed in, or `0.`. */
  const visitorOf = async (req: IncomingMessage, res: ServerResponse, starting: boolean): Promise<Visitor> => {
    if (hosted) {
      const { headers, signedIn } = await hosted.visitor(req, res, starting);
      return { api: engine.with(headers), signedIn, signedInFrom: () => null };
    }
    if (!own) return { api: engine, signedIn: false, signedInFrom: () => null };
    const [, mark, token = null] = /^([01])\.([\w.~+/=-]+)$/.exec(readCookie(req, cookieName('journey-session')) ?? '') ?? [];
    return {
      api: engine.as(token, (now, signedIn) => setCookie(res, 'journey-session', `${signedIn ? 1 : 0}.${now}`, COOKIE_DAYS * 24 * 3600)),
      signedIn: mark === '1',
      signedInFrom: () => {
        const path = readCookie(req, cookieName('journey-return'));
        if (path === null) return null;
        setCookie(res, 'journey-return', '', 0);
        return localPath(path);
      },
    };
  };

  const pickLocale = (acceptLanguage: string | undefined) => messages.pick(acceptLanguage);
  const { errorPage, journeyListPage, noticeSection, page, refusedSection, stepPage, stepSection } = createPages({
    mapping: ds.mapping,
    messages,
    base,
    actionEvent: ds.actionEvent,
    stylesheets: ds.stylesheets ?? [],
    scripts: ds.scripts ?? [],
  });

  const inspect = opts.inspector
    ? createInspector({ engine, base, messages, mapping: ds.mapping, page, warn: (text) => log(`warning: inspector: ${text}`), editor: opts.editor ?? false })
    : null;
  const editor = inspect && opts.editor
    ? createEditor({ engine, base, messages, mapping: ds.mapping, page, warn: (text) => log(`warning: editor: ${text}`), sidebar: inspect.sidebar })
    : null;

  const send = (res: ServerResponse, status: number, html: string, headers: Record<string, string> = {}) => {
    res.writeHead(status, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Vary': 'HX-Request, Accept-Language',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    });
    res.end(html);
  };

  /** Where an instance with no step of its own to show leads: the journey it went on to or called, or its caller. */
  const leadsTo = (rep: Representation) => (rep.links.next ?? rep.links.call ?? rep.links.return)?.href;

  /**
   * Follows an instance's links to the one that has a step to show: `href` is where the last link
   * led, and `found` what is there. A caller goes on just after the journey it called has ended, so
   * when the links lead back to an instance already seen, follows them again after a moment; null
   * when they still do after a few times.
   */
  const follow = async (api: EngineClient, rep: Representation, acceptLanguage: string | undefined): Promise<{ href: string; found: EngineResult } | null> => {
    const seen = new Set([rep.links.self?.href]);
    const waits = [...RETURN_WAITS_MS];
    let href = leadsTo(rep)!;
    for (;;) {
      if (seen.has(href)) {
        const wait = waits.shift();
        if (wait === undefined) return null;
        await new Promise((r) => setTimeout(r, wait));
        seen.clear();
      }
      seen.add(href);
      const found = await api.get(href, acceptLanguage);
      const onwards = found.kind === 'ok' ? leadsTo(found.rep) : undefined;
      if (!onwards) return { href, found };
      href = onwards;
    }
  };

  /**
   * An address that names another stage of an instance waiting for a journey it called, as the
   * browser's back button gives: leaves that journey by its step's own `back`, when it offers one,
   * and answers with the instance as it then is.
   */
  const leaveCall = async (api: EngineClient, waiting: EngineResult & { kind: 'ok' }, acceptLanguage: string | undefined) => {
    const called = (await follow(api, waiting.rep, acceptLanguage))?.found;
    const back = called?.kind === 'ok' ? called.rep.actions.back : undefined;
    if (called?.kind !== 'ok' || !back) return waiting;
    await api.post(back.href, {}, { acceptLanguage, ifMatch: called.etag });
    const now = await api.get(waiting.rep.links.self!.href, acceptLanguage);
    return now.kind === 'ok' ? now : waiting;
  };

  // A journey's stages, from its summary, kept for each version an instance is seen on. An engine
  // that cannot be asked gives none for now, and is asked again next time.
  const stageCache = new Map<string, Promise<JourneyStage[]>>();
  const stagesOf = (rep: Representation): Promise<JourneyStage[]> => {
    const journeyHref = rep.links.journey?.href;
    if (!journeyHref) return Promise.resolve([]);
    const key = `${journeyHref} ${rep.version}`;
    let found = stageCache.get(key);
    if (!found) {
      found = engine.stages(journeyHref).catch(() => {
        stageCache.delete(key);
        return [];
      });
      stageCache.set(key, found);
    }
    return found;
  };

  /** The other stages a step can enter now: those whose event it offers. */
  const enterable = async (rep: Representation): Promise<StepOptions['enter']> => {
    if (rep.outcome) return {};
    const enter: NonNullable<StepOptions['enter']> = {};
    for (const s of await stagesOf(rep)) {
      if (s.enter && s.id !== rep.stage && rep.actions[s.enter.event]) enter[s.id] = { event: s.enter.event, values: s.enter.values ?? {} };
    }
    return enter;
  };

  /**
   * Moves an instance into a stage by the event its journey enters the stage with, when the step
   * offers that event: the answer, or null when the stage has no such event, the step does not
   * offer it, or the engine refuses it.
   */
  const enterStage = async (api: EngineClient, rep: Representation, etag: string, stage: string, acceptLanguage: string | undefined) => {
    const enter = (await stagesOf(rep)).find((s) => s.id === stage)?.enter;
    const action = enter && rep.actions[enter.event];
    if (!enter || !action) return null;
    const moved = await api.post(action.href, enter.values ?? {}, { acceptLanguage, ifMatch: etag });
    return moved.kind === 'ok' ? moved : null;
  };

  /** A step as a page or, for htmx, as the section that replaces the current one. */
  const sendStep = async (api: EngineClient, res: ServerResponse, htmx: boolean, rep: Representation, opts: StepOptions, status = 200, acceptLanguage?: string) => {
    // An instance that went on to another journey, called one or was called takes the person to
    // the one with a step to show.
    if (leadsTo(rep)) {
      const shown = await follow(api, rep, acceptLanguage);
      if (!shown) return sendError(res, htmx, 503, 'unavailable', opts.locale);
      const to = shown.found.kind === 'ok' ? addressOf(shown.found.rep, base) : shown.href;
      if (htmx) return void res.writeHead(200, { 'HX-Redirect': to, 'Cache-Control': 'no-store' }).end();
      return void res.writeHead(303, { Location: to, 'Cache-Control': 'no-store' }).end();
    }
    const warn = (text: string) => log(`warning: ${rep.journey} ${rep.state}: ${text}`);
    const options = { ...opts, warn, enter: await enterable(rep) };
    if (htmx) {
      // htmx swaps only 2xx answers, so a step shown again with a notice is still a 200. The
      // section carries the instance's address, and the client script puts it in the address bar
      // and the browser's history.
      send(res, 200, stepSection(rep, options));
    } else send(res, status, stepPage(rep, options));
  };

  const sendError = (res: ServerResponse, htmx: boolean, status: number, key: MessageKey, locale: string) => {
    if (htmx) send(res, 200, noticeSection(key, locale), { 'HX-Retarget': '#journey', 'HX-Reswap': 'outerHTML' });
    else send(res, status, errorPage(key, locale));
  };

  /** Whether the engine refused to show an instance to this person, as far as they can tell. */
  const refusal = (result: EngineResult) => sessions !== null && result.kind === 'problem' && (result.status === 401 || result.slug === 'not-found');

  /**
   * In place of a step the engine refused to show: without a valid session, or when the instance is
   * someone else's or does not exist, which the engine does not tell apart. It offers to sign in, and
   * come back to the path, or to sign out when the person is signed in as someone it is not for.
   */
  const refuse = (visitor: Visitor, res: ServerResponse, htmx: boolean, status: number, path: string, locale: string) => {
    // A host knows who has signed in, so when the engine still refuses them, signing in again would not help.
    const offer = visitor.signedIn && (status === 404 || hosted) ? 'signOut' : hosted || own?.signIn ? 'signIn' : null;
    const key = status === 401 ? (offer === 'signIn' ? 'signInNeeded' : 'sessionEnded') : offer === 'signIn' ? 'notFoundSignIn' : 'notFound';
    if (htmx) send(res, 200, refusedSection(key, locale, offer, path), { 'HX-Retarget': '#journey', 'HX-Reswap': 'outerHTML' });
    else send(res, status, page(messages.text(key, locale), locale, refusedSection(key, locale, offer, path)));
  };

  async function asset(res: ServerResponse, name: string): Promise<void> {
    const own = name.startsWith('renderer/') ? name.slice('renderer/'.length) : null;
    const files = own === null ? (ds.assets ?? {}) : OWN_ASSETS;
    const key = own ?? name;
    const file = Object.hasOwn(files, key) ? files[key] : undefined;
    if (!file) return void send(res, 404, errorPage('notFound', 'en'));
    try {
      const body = await readFile(file);
      res.writeHead(200, {
        'Content-Type': CONTENT_TYPES[extname(name)] ?? 'application/octet-stream',
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(body);
    } catch {
      log(`error: asset ${name} is missing at ${file}`);
      send(res, 404, errorPage('notFound', 'en'));
    }
  }

  async function event(visitor: Visitor, req: IncomingMessage, res: ServerResponse, path: string, htmx: boolean, acceptLanguage?: string) {
    let values: { [key: string]: Json };
    try {
      const raw = await readBody(req);
      const parsed: unknown = raw ? JSON.parse(raw) : {};
      if (!isObject(parsed)) throw new Error('not an object');
      values = parsed;
    } catch {
      return sendError(res, htmx, 400, 'notFound', pickLocale(acceptLanguage));
    }
    const ifMatch = req.headers['if-match'];
    const { api } = visitor;
    const before = api.token;
    const result = await api.post(path, values, { acceptLanguage, ifMatch });
    // The step signed the person in: when they did so to see a page, they go back to it.
    const back = result.kind === 'ok' && api.token !== before ? visitor.signedInFrom() : null;
    if (back) {
      if (htmx) return void res.writeHead(200, { 'HX-Redirect': back, 'Cache-Control': 'no-store' }).end();
      return void res.writeHead(303, { Location: back, 'Cache-Control': 'no-store' }).end();
    }
    if (result.kind === 'ok') return sendStep(api, res, htmx, result.rep, { locale: result.locale, etag: result.etag }, 200, acceptLanguage);
    if (result.kind === 'conflict') {
      return sendStep(api, res, htmx, result.rep, { locale: result.locale, etag: result.etag, notice: { key: 'conflict', tone: 'warning' } }, 412, acceptLanguage);
    }

    const notice = PROBLEM_NOTICES[result.slug];
    const self = path.replace(/\/events\/[^/]+$/, '');
    if (refusal(result)) return refuse(visitor, res, htmx, result.status, self, pickLocale(acceptLanguage));
    const current = notice ? await api.get(self, acceptLanguage) : null;
    if (!notice || current?.kind !== 'ok') {
      return sendError(res, htmx, result.status, result.status === 404 ? 'notFound' : 'unavailable', pickLocale(acceptLanguage));
    }

    // Show the step again with what the user entered, so nothing they typed is lost.
    const rep = current.rep;
    const keep = result.slug === 'invalid-input' || result.slug === 'guard-failed';
    if (keep) {
      const context = structuredClone(rep.context);
      for (const [bind, value] of Object.entries(values)) setPath(context, bind, value);
      rep.context = context;
    }
    const errors = new Map((result.problem.errors ?? []).map((e) => [e.field, messages.field(e.message, current.locale)]));
    const tone = result.slug === 'invoke-failed' || keep ? 'critical' : 'warning';
    await sendStep(api, res, htmx, rep, { locale: current.locale, etag: current.etag, notice: { key: notice, tone }, errors }, result.status, acceptLanguage);
  }

  // Passes the engine's change stream on to the browser, and closes it when the browser goes.
  async function changes(api: EngineClient, req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const upstream = new AbortController();
    const closed = () => upstream.abort();
    req.on('close', closed);
    let answer: Response;
    try {
      answer = await api.changes(path, upstream.signal);
    } catch (err) {
      req.off('close', closed);
      if (upstream.signal.aborted) return void res.end();
      throw err;
    }
    if (!answer.ok || !answer.body || !(answer.headers.get('content-type') ?? '').startsWith('text/event-stream')) {
      req.off('close', closed);
      await answer.body?.cancel();
      const status = answer.status === 404 || answer.status === 401 ? answer.status : 502;
      const text = status === 404 ? 'not found\n' : status === 401 ? 'no session\n' : 'engine unavailable\n';
      return void res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end(text);
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    const body = Readable.fromWeb(answer.body as WebReadableStream<Uint8Array>);
    body.on('error', () => res.end());
    body.pipe(res);
  }

  /**
   * Starts an instance. With sessions, someone without one gets one first, and so does someone whose
   * session has ended or expired.
   */
  const start = async (api: EngineClient, path: string, acceptLanguage: string | undefined): Promise<EngineResult> => {
    if (own && !api.token) await api.startSession(base);
    const result = await api.post(path, {}, { acceptLanguage });
    const ended = own && result.kind === 'problem' && result.status === 401;
    return ended && (await api.startSession(base)) ? api.post(path, {}, { acceptLanguage }) : result;
  };

  /** Answers a request under the base path; false when it is not the renderer's. */
  async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = new URL(req.url ?? '/', 'http://renderer');
    // The engine's links carry the base path: match without it, and pass the whole path on.
    if (base && url.pathname !== base && !url.pathname.startsWith(`${base}/`)) return false;
    const full = url.pathname;
    const path = full.slice(base.length) || '/';
    const htmx = req.headers['hx-request'] === 'true';
    const acceptLanguage = req.headers['accept-language'];
    const method = req.method ?? 'GET';
    let match: RegExpMatchArray | null;

    if (method === 'GET' && path.startsWith('/assets/')) {
      await asset(res, path.slice('/assets/'.length));
      return true;
    }
    if (method === 'GET' && path === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok\n');
      return true;
    }

    // Another site's form would come without the cookie, and get a session that replaces the person's own.
    if (sessions && method === 'POST' && req.headers['sec-fetch-site'] === 'cross-site') {
      sendError(res, htmx, 403, 'notAllowed', pickLocale(acceptLanguage));
      return true;
    }
    const visitor = await visitorOf(req, res, method === 'POST' && START.test(path));
    const { api } = visitor;

    if (method === 'GET' && path === '/' && opts.journeyList !== false) {
      const locale = pickLocale(acceptLanguage);
      // With the renderer's own sessions, the journey that signs a person in is in the list already.
      const session = visitor.signedIn ? 'signOut' : hosted ? 'signIn' : null;
      send(res, 200, journeyListPage(await engine.journeys(base, acceptLanguage), locale, session));
      return true;
    }

    if (editor && (match = path.match(EDIT))) {
      const locale = pickLocale(acceptLanguage);
      let id: string;
      try {
        id = decodeURIComponent(match[1]!);
      } catch {
        return false;
      }
      if (method === 'GET') {
        const shown = await editor.editPage(id, locale, acceptLanguage);
        send(res, shown.status, shown.html);
        return true;
      }
      if (method === 'POST') {
        let request: EditRequest;
        try {
          request = JSON.parse(await readBody(req)) as EditRequest;
        } catch {
          res.writeHead(400, { 'Content-Type': 'text/plain' }).end('The body must be JSON\n');
          return true;
        }
        const done = await editor.editPost(id, request, locale, acceptLanguage);
        if (!done) return false;
        const body = JSON.stringify(done.answer);
        res.writeHead(done.status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' }).end(body);
        return true;
      }
    }

    if (inspect && method === 'GET' && (path === '/inspector' || path.startsWith('/inspector/'))) {
      const shown = await inspect(path, url, acceptLanguage);
      if (!shown) return false;
      send(res, shown.status, shown.html);
      return true;
    }

    if (own && method === 'POST' && path === '/sign-out') {
      await api.endSession(base);
      setCookie(res, 'journey-session', '', 0);
      setCookie(res, 'journey-return', '', 0);
      res.writeHead(303, { Location: `${base}/`, 'Cache-Control': 'no-store' }).end();
      return true;
    }

    // Starts the journey that signs a person in, and remembers where they were going.
    if (own?.signIn && method === 'POST' && path === '/sign-in') {
      const back = new URLSearchParams(await readBody(req)).get('return') ?? '';
      const result = await start(api, `${base}/journeys/${encodeURIComponent(own.signIn)}/instances`, acceptLanguage);
      if (result.kind !== 'ok') {
        sendError(res, htmx, 502, 'unavailable', pickLocale(acceptLanguage));
        return true;
      }
      if (localPath(back)) setCookie(res, 'journey-return', back, RETURN_SECONDS);
      res.writeHead(303, { Location: addressOf(result.rep, base), 'Cache-Control': 'no-store' }).end();
      return true;
    }

    if (method === 'POST' && (match = path.match(START))) {
      const result = await start(api, full, acceptLanguage);
      if (result.kind === 'ok' && result.location) {
        res.writeHead(303, { Location: addressOf(result.rep, base) }).end();
        return true;
      }
      sendError(res, htmx, result.kind === 'problem' ? result.status : 502, result.kind === 'problem' && result.status === 404 ? 'notFound' : 'unavailable', pickLocale(acceptLanguage));
      return true;
    }

    if (method === 'GET' && (match = path.match(INSTANCE))) {
      const result: EngineResult = await api.get(full, acceptLanguage);
      if (result.kind === 'ok') {
        // The page script fetches the step here; a person who comes here is sent to its address.
        if (!htmx && !leadsTo(result.rep)) {
          res.writeHead(302, { Location: addressOf(result.rep, base), 'Cache-Control': 'no-store' }).end();
          return true;
        }
        await sendStep(api, res, htmx, result.rep, { locale: result.locale, etag: result.etag }, 200, acceptLanguage);
        return true;
      }
      if (refusal(result)) {
        refuse(visitor, res, htmx, result.kind === 'problem' ? result.status : 404, full, pickLocale(acceptLanguage));
        return true;
      }
      const status = result.kind === 'problem' ? result.status : 502;
      sendError(res, htmx, status, status === 404 ? 'notFound' : 'unavailable', pickLocale(acceptLanguage));
      return true;
    }

    if (method === 'POST' && (match = path.match(EVENT))) {
      await event(visitor, req, res, full, htmx, acceptLanguage);
      return true;
    }

    if (method === 'GET' && (match = path.match(CHANGES))) {
      await changes(api, req, res, full);
      return true;
    }

    // An instance's address. The step shown is always its current one. An address that names
    // another stage moves the instance there when the stage says how it is entered and the step
    // offers that event; any other address is sent to the current one.
    if (method === 'GET' && (match = path.match(ADDRESS)) && !RESERVED.has(match[1]!)) {
      let result: EngineResult = await api.get(`${base}/journeys/${match[1]}/instances/${match[2]}`, acceptLanguage);
      // Refused: the renderer's when the path starts with a journey's, and otherwise the host's.
      if (result.kind === 'problem' && refusal(result)) {
        if (!(await engine.hasJourney(base, match[1]!))) return false;
        refuse(visitor, res, htmx, result.status, full, pickLocale(acceptLanguage));
        return true;
      }
      // Not an instance: the path may be the host's.
      if (result.kind === 'problem' && result.status === 404) return false;
      if (result.kind !== 'ok') {
        sendError(res, htmx, result.kind === 'problem' ? result.status : 502, 'unavailable', pickLocale(acceptLanguage));
        return true;
      }
      const wanted = match[3] === undefined ? null : decodeURIComponent(match[3]);
      if (!htmx && wanted !== null && wanted !== result.rep.stage && !result.rep.outcome) {
        if (result.rep.links.call) result = await leaveCall(api, result, acceptLanguage);
        const moved = await enterStage(api, result.rep, result.etag, wanted, acceptLanguage);
        if (moved) result = moved;
      }
      const address = addressOf(result.rep, base);
      if (!htmx && !leadsTo(result.rep) && full !== address) {
        res.writeHead(302, { Location: address, 'Cache-Control': 'no-store' }).end();
        return true;
      }
      await sendStep(api, res, htmx, result.rep, { locale: result.locale, etag: result.etag }, 200, acceptLanguage);
      return true;
    }

    return false;
  }

  return (req, res, next) => {
    const started = Date.now();
    const logged = () => log(`${req.method} ${req.url} ${res.statusCode} ${Date.now() - started}ms`);
    res.on('finish', logged);
    handle(req, res).then((handled) => {
      if (handled) return;
      res.off('finish', logged);
      if (next) return next();
      res.on('finish', logged);
      sendError(res, req.headers['hx-request'] === 'true', 404, 'notFound', pickLocale(req.headers['accept-language']));
    }, (err: unknown) => {
      const locale = pickLocale(req.headers['accept-language']);
      if (err instanceof EngineUnavailable) log(`error: engine unavailable: ${err.message}`);
      else log(`error: ${(err as Error).stack ?? String(err)}`);
      if (res.headersSent) return void res.end();
      if (req.headers['hx-request'] === 'true') send(res, 200, noticeSection('unavailable', locale));
      else send(res, 502, page('Error', locale, noticeSection('unavailable', locale)));
    });
  };
}
