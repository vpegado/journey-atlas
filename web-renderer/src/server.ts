// The renderer's HTTP server. It mirrors the engine's URL space, so a link the engine returns is
// also a page here: GET an instance for its step, POST an event to move on. htmx requests (with
// HX-Request) get the step's <section> alone; others get a whole page.
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { extname } from 'node:path';
import { EngineClient, EngineUnavailable } from './engine.ts';
import type { EngineResult } from './engine.ts';
import { errorPage, journeyListPage, noticeSection, page, stepPage, stepSection } from './pages.ts';
import type { Representation, StepOptions } from './pages.ts';
import type { Json } from './render.ts';
import { fieldMessage, pickLocale } from './messages.ts';
import type { MessageKey } from './messages.ts';

export interface RendererOptions {
  engine: EngineClient;
  /** Served path under /assets/ → file on disk. */
  assets: Record<string, string>;
  log?: (line: string) => void;
}

const INSTANCE = /^\/journeys\/([^/]+)\/instances\/([^/]+)$/;
const EVENT = /^\/journeys\/([^/]+)\/instances\/([^/]+)\/events\/([^/]+)$/;
const START = /^\/journeys\/([^/]+)\/instances$/;
const CHANGES = /^\/journeys\/([^/]+)\/instances\/([^/]+)\/changes$/;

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

export function createRenderer(opts: RendererOptions): Server {
  const { engine } = opts;
  const log = opts.log ?? ((line: string) => console.log(line));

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

  /** A step as a page or, for htmx, as the section that replaces the current one. */
  const sendStep = (res: ServerResponse, htmx: boolean, rep: Representation, opts: StepOptions, status = 200) => {
    const warn = (text: string) => log(`warning: ${rep.journey} ${rep.state}: ${text}`);
    const options = { ...opts, warn };
    if (htmx) {
      // htmx swaps only 2xx answers, so a step shown again with a notice is still a 200.
      send(res, 200, stepSection(rep, options), { 'HX-Replace-Url': rep.links.self?.href ?? '' });
    } else send(res, status, stepPage(rep, options));
  };

  const sendError = (res: ServerResponse, htmx: boolean, status: number, key: MessageKey, locale: string) => {
    if (htmx) send(res, 200, noticeSection(key, locale), { 'HX-Retarget': '#journey', 'HX-Reswap': 'outerHTML' });
    else send(res, status, errorPage(key, locale));
  };

  async function asset(res: ServerResponse, name: string): Promise<void> {
    const file = opts.assets[name];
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
      log(`error: asset ${name} is missing at ${file}; run npm run build:design-system`);
      send(res, 404, errorPage('notFound', 'en'));
    }
  }

  async function event(req: IncomingMessage, res: ServerResponse, path: string, htmx: boolean, acceptLanguage?: string) {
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
    const result = await engine.post(path, values, { acceptLanguage, ifMatch });
    if (result.kind === 'ok') return sendStep(res, htmx, result.rep, { locale: result.locale, etag: result.etag });
    if (result.kind === 'conflict') {
      return sendStep(res, htmx, result.rep, { locale: result.locale, etag: result.etag, notice: { key: 'conflict', tone: 'warning' } }, 412);
    }

    const notice = PROBLEM_NOTICES[result.slug];
    const self = path.replace(/\/events\/[^/]+$/, '');
    const current = notice ? await engine.get(self, acceptLanguage) : null;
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
    const errors = new Map((result.problem.errors ?? []).map((e) => [e.field, fieldMessage(e.message, current.locale)]));
    const tone = result.slug === 'invoke-failed' || keep ? 'critical' : 'warning';
    sendStep(res, htmx, rep, { locale: current.locale, etag: current.etag, notice: { key: notice, tone }, errors }, result.status);
  }

  // Passes the engine's change stream on to the browser, and closes it when the browser goes.
  async function changes(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const upstream = new AbortController();
    const closed = () => upstream.abort();
    req.on('close', closed);
    let answer: Response;
    try {
      answer = await engine.changes(path, upstream.signal);
    } catch (err) {
      req.off('close', closed);
      if (upstream.signal.aborted) return void res.end();
      throw err;
    }
    if (!answer.ok || !answer.body || !(answer.headers.get('content-type') ?? '').startsWith('text/event-stream')) {
      req.off('close', closed);
      await answer.body?.cancel();
      const status = answer.status === 404 ? 404 : 502;
      return void res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end(status === 404 ? 'not found\n' : 'engine unavailable\n');
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    const body = Readable.fromWeb(answer.body as WebReadableStream<Uint8Array>);
    body.on('error', () => res.end());
    body.pipe(res);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://renderer');
    const path = url.pathname;
    const htmx = req.headers['hx-request'] === 'true';
    const acceptLanguage = req.headers['accept-language'];
    const method = req.method ?? 'GET';
    let match: RegExpMatchArray | null;

    if (method === 'GET' && path.startsWith('/assets/')) return asset(res, path.slice('/assets/'.length));
    if (method === 'GET' && path === '/healthz') return void res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok\n');

    if (method === 'GET' && path === '/') {
      const locale = pickLocale(acceptLanguage);
      return send(res, 200, journeyListPage(await engine.journeys(acceptLanguage), locale));
    }

    if (method === 'POST' && (match = path.match(START))) {
      const result = await engine.post(path, {}, { acceptLanguage });
      if (result.kind === 'ok' && result.location) return void res.writeHead(303, { Location: result.location }).end();
      return sendError(res, htmx, result.kind === 'problem' ? result.status : 502, result.kind === 'problem' && result.status === 404 ? 'notFound' : 'unavailable', pickLocale(acceptLanguage));
    }

    if (method === 'GET' && (match = path.match(INSTANCE))) {
      const result: EngineResult = await engine.get(path, acceptLanguage);
      if (result.kind === 'ok') return sendStep(res, htmx, result.rep, { locale: result.locale, etag: result.etag });
      const status = result.kind === 'problem' ? result.status : 502;
      return sendError(res, htmx, status, status === 404 ? 'notFound' : 'unavailable', pickLocale(acceptLanguage));
    }

    if (method === 'POST' && (match = path.match(EVENT))) return event(req, res, path, htmx, acceptLanguage);

    if (method === 'GET' && (match = path.match(CHANGES))) return changes(req, res, path);

    sendError(res, htmx, 404, 'notFound', pickLocale(acceptLanguage));
  }

  return createServer((req, res) => {
    const started = Date.now();
    res.on('finish', () => log(`${req.method} ${req.url} ${res.statusCode} ${Date.now() - started}ms`));
    handle(req, res).catch((err: unknown) => {
      const locale = pickLocale(req.headers['accept-language']);
      if (err instanceof EngineUnavailable) log(`error: engine unavailable: ${err.message}`);
      else log(`error: ${(err as Error).stack ?? String(err)}`);
      if (res.headersSent) return void res.end();
      if (req.headers['hx-request'] === 'true') send(res, 200, noticeSection('unavailable', locale));
      else send(res, 502, page('Error', locale, noticeSection('unavailable', locale)));
    });
  });
}
