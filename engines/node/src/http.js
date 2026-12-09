import { createServer } from 'node:http';
import { negotiateLocale } from './copy.js';
import { etagOf, PreconditionFailed, Problem } from './engine.js';

export const MEDIA_TYPE = 'application/vnd.journey-atlas+json; version=1';
const ACCEPTED = ['application/vnd.journey-atlas+json', 'application/json', 'application/*', '*/*'];
const MAX_BODY = 1024 * 1024;

function acceptable(header) {
  if (!header) return true;
  return header.split(',').some((range) => {
    const [type, ...params] = range.trim().split(';').map((s) => s.trim());
    const q = params.find((p) => p.startsWith('q='));
    return ACCEPTED.includes(type.toLowerCase()) && (!q || Number(q.slice(2)) > 0);
  });
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Problem(413, 'bad-request', 'Body too large', 'The body is over 1 MiB');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new Problem(400, 'bad-request', 'Bad request', 'The body is not valid JSON');
  }
}

function send(res, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': MEDIA_TYPE, 'Content-Length': Buffer.byteLength(payload), ...headers });
  res.end(payload);
}

function sendProblem(res, problem) {
  const payload = JSON.stringify(problem);
  res.writeHead(problem.status, { 'Content-Type': 'application/problem+json', 'Content-Length': Buffer.byteLength(payload) });
  res.end(payload);
}

const ROUTES = [
  ['GET', /^\/journeys$/, 'listJourneys'],
  ['GET', /^\/journeys\/([^/]+)$/, 'getJourney'],
  ['POST', /^\/journeys\/([^/]+)\/instances$/, 'startInstance'],
  ['GET', /^\/journeys\/([^/]+)\/instances\/([^/]+)$/, 'getInstance'],
  ['GET', /^\/journeys\/([^/]+)\/instances\/([^/]+)\/history$/, 'getHistory'],
  ['POST', /^\/journeys\/([^/]+)\/instances\/([^/]+)\/events\/([^/]+)$/, 'fireEvent'],
];

export function createApp(engine, { defaultLocale }) {
  const instanceResponse = (res, req, instance, status, extra = {}) => {
    const journey = engine.definitionFor(instance);
    const locale = negotiateLocale(req.headers['accept-language'], journey.locales, defaultLocale);
    const channel = req.headers['journey-channel'] || 'unknown';
    send(res, status, engine.representation(instance, { locale, channel }), {
      ETag: etagOf(instance),
      'Content-Language': locale,
      Vary: 'Accept-Language',
      ...extra,
    });
  };

  const handlers = {
    listJourneys: (req, res) => {
      const journeys = [...engine.journeys.values()].map((j) => ({
        id: j.id, name: j.name, version: j.version, links: { self: { href: `/journeys/${j.id}` } },
      }));
      send(res, 200, { journeys });
    },
    getJourney: (req, res, [id]) => {
      const j = engine.journey(id);
      send(res, 200, {
        id: j.id, name: j.name, version: j.version, tier: j.tier, channels: j.channels, locales: j.locales,
        initial: j.initial, states: Object.keys(j.states),
        links: { self: { href: `/journeys/${j.id}` }, instances: { href: `/journeys/${j.id}/instances`, method: 'POST' } },
      });
    },
    startInstance: async (req, res, [id]) => {
      engine.journey(id);
      const body = await readJson(req);
      const instance = engine.start(id, body, req.headers['journey-channel'] || 'unknown');
      instanceResponse(res, req, instance, 201, { Location: `/journeys/${id}/instances/${instance.id}` });
    },
    getInstance: (req, res, [id, iid]) => instanceResponse(res, req, engine.get(id, iid), 200),
    getHistory: (req, res, [id, iid]) => send(res, 200, { entries: engine.history(id, iid) }),
    fireEvent: async (req, res, [id, iid, event]) => {
      const body = (await readJson(req)) ?? {};
      try {
        const instance = await engine.fire(id, iid, event, body, {
          ifMatch: req.headers['if-match'],
          channel: req.headers['journey-channel'] || 'unknown',
        });
        instanceResponse(res, req, instance, 200);
      } catch (e) {
        if (e instanceof PreconditionFailed) instanceResponse(res, req, e.instance, 412);
        else throw e;
      }
    },
  };

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (!acceptable(req.headers.accept)) {
        throw new Problem(406, 'not-acceptable', 'Not acceptable', `This server serves ${MEDIA_TYPE}`);
      }
      let pathMatched = false;
      for (const [method, pattern, name] of ROUTES) {
        const m = pattern.exec(url.pathname);
        if (!m) continue;
        pathMatched = true;
        if (method !== req.method) continue;
        await handlers[name](req, res, m.slice(1).map(decodeURIComponent));
        return;
      }
      if (pathMatched) throw new Problem(405, 'method-not-allowed', 'Method not allowed', `${req.method} is not allowed here`);
      throw new Problem(404, 'not-found', 'Not found', `No resource at ${url.pathname}`);
    } catch (e) {
      if (e instanceof Problem) return sendProblem(res, e);
      console.error(e);
      sendProblem(res, new Problem(500, 'internal', 'Internal error', 'The engine failed; see its log'));
    }
  });
}
