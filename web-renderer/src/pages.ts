// HTML documents and fragments: the page shell, the step section, the journey list and errors.
import { escapeHtml, renderNode, viewTitle } from './render.ts';
import type { Json, RenderContext, ViewNode } from './render.ts';
import { message } from './messages.ts';
import type { MessageKey } from './messages.ts';

/** The engine's JSON representation of an instance; see engines/README.md. */
export interface Representation {
  journey: string;
  version: number;
  instance: string;
  state: string;
  outcome?: string | null;
  view: ViewNode | null;
  context: { [key: string]: Json };
  actions: Record<string, { method: string; href: string }>;
  links: Record<string, { href: string }>;
}

export interface StepOptions {
  locale: string;
  etag: string;
  /** A notice above the step, such as a conflict or a failed guard. */
  notice?: { key: MessageKey; tone: 'info' | 'warning' | 'critical' };
  errors?: ReadonlyMap<string, string>;
  warn?: (text: string) => void;
}

const attr = (value: string) => escapeHtml(value);

/**
 * The step as a `<section id="journey">`. htmx posts to it on every `ds-action` that reaches it;
 * the client script picks the action's URL from `data-actions` and sends the form's values as
 * JSON with the step's ETag, and the response replaces the section.
 */
export function stepSection(rep: Representation, opts: StepOptions): string {
  const actions = Object.fromEntries(Object.entries(rep.actions).map(([name, a]) => [name, a.href]));
  const ctx: RenderContext = {
    locale: opts.locale,
    context: rep.context,
    actions: new Set(Object.keys(actions)),
    ...(opts.errors ? { errors: opts.errors } : {}),
    ...(opts.warn ? { warn: opts.warn } : {}),
  };
  const notice = opts.notice
    ? `<ds-notice tone="${opts.notice.tone}" data-renderer-notice>${escapeHtml(message(opts.notice.key, opts.locale))}</ds-notice>`
    : '';
  const body = rep.view
    ? renderNode(rep.view, ctx, undefined, ' data-step')
    : `<ds-notice tone="info" data-step>${escapeHtml(message('ended', opts.locale))}</ds-notice>`;
  return `<section id="journey" lang="${attr(opts.locale)}" data-journey="${attr(rep.journey)}" data-state="${attr(rep.state)}"${
    rep.outcome ? ` data-outcome="${attr(rep.outcome)}"` : ''
  } data-etag="${attr(opts.etag)}" data-title="${attr(viewTitle(rep.view) ?? rep.journey)}" data-actions="${attr(JSON.stringify(actions))}" hx-ext="ds-journey, morph" hx-post="${attr(rep.links.self?.href ?? '')}" hx-trigger="ds-action" hx-target="this" hx-swap="outerHTML" hx-sync="this:drop" hx-headers="${attr(
    JSON.stringify({ 'If-Match': opts.etag }),
  )}">${notice}${body}</section>`;
}

/** A full HTML document around a body. */
export function page(title: string, locale: string, body: string): string {
  return `<!doctype html>
<html lang="${attr(locale)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="/assets/tokens.css">
<link rel="stylesheet" href="/assets/renderer.css">
<script type="module" src="/assets/ds.js"></script>
<script src="/assets/htmx.min.js"></script>
<script src="/assets/idiomorph-ext.min.js"></script>
<script src="/assets/journey.js"></script>
</head>
<body>
<main>${body}</main>
</body>
</html>
`;
}

export function stepPage(rep: Representation, opts: StepOptions): string {
  return page(viewTitle(rep.view) ?? rep.journey, opts.locale, stepSection(rep, opts));
}

export interface JourneySummary {
  id: string;
  name: string;
  version: number;
}

/** The start page: every journey the engine serves, each with a button that starts it. */
export function journeyListPage(journeys: JourneySummary[], locale: string): string {
  const items = journeys
    .map(
      (j) => `<li><form method="post" action="/journeys/${encodeURIComponent(j.id)}/instances">
<span class="journey-name">${escapeHtml(j.name)} <span class="journey-id">${escapeHtml(j.id)}</span></span>
<button type="submit">${escapeHtml(message('start', locale))}</button>
</form></li>`,
    )
    .join('\n');
  return page(message('journeys', locale), locale, `<h1>${escapeHtml(message('journeys', locale))}</h1>\n<ul class="journeys">\n${items}\n</ul>`);
}

/** A notice on its own, as a fragment, for when there is no step to show. */
export function noticeSection(key: MessageKey, locale: string): string {
  return `<section id="journey" lang="${attr(locale)}"><ds-notice tone="critical" data-step>${escapeHtml(message(key, locale))}</ds-notice></section>`;
}

export function errorPage(key: MessageKey, locale: string): string {
  return page(message(key, locale), locale, noticeSection(key, locale));
}
