// HTML documents and fragments: the page shell, the step section, the journey list and errors.
import { escapeHtml, renderNode, renderNotice, viewTitle } from './render.ts';
import type { Json, RenderContext, Tone, ViewNode } from './render.ts';
import type { WebMapping } from './mapping.ts';
import type { MessageKey, Messages } from './messages.ts';

/** The engine's JSON representation of an instance; see engines/README.md. */
export interface Representation {
  journey: string;
  version: number;
  /** Where addresses find the journey: its path, or its id. Older engines leave it out. */
  path?: string;
  instance: string;
  state: string;
  /** The stage the current state is in, or null. Older engines leave it out. */
  stage?: string | null;
  /** What the current state is called, in the step's language, or null. Older engines leave it out. */
  title?: string | null;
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
  notice?: { key: MessageKey; tone: Tone };
  errors?: ReadonlyMap<string, string>;
  warn?: (text: string) => void;
  /** The other stages the step can enter now: stage → the event and values that enter it. */
  enter?: Record<string, { event: string; values: { [key: string]: Json } }>;
}

export interface JourneySummary {
  id: string;
  name: string;
  version: number;
}

/** What a page is for, which decides what it loads; see `page`. */
export type PageKind = 'step' | 'inspector' | 'editor' | 'frame';

/** A script a page loads: an asset name or a URL, as a module unless `module` is false. */
export type Script = string | { src: string; module?: boolean };

export interface PagesOptions {
  mapping: WebMapping;
  messages: Messages;
  /** The path everything is served under, without a trailing slash; "" for the root. */
  base: string;
  /** The event the design system's elements fire for an action. */
  actionEvent: string;
  stylesheets: readonly string[];
  scripts: readonly Script[];
}

export type Pages = ReturnType<typeof createPages>;

const attr = (value: string) => escapeHtml(value);

/**
 * The page title of a step: the state's title, then the step's heading, such as "Sent – Mail",
 * each when there is one and the two differ; the journey's id when there is neither.
 */
export function stepTitle(rep: Representation): string {
  const parts = [rep.title?.trim() || null, viewTitle(rep.view)?.trim() || null].filter((p): p is string => Boolean(p));
  return [...new Set(parts)].join(' – ') || rep.journey;
}

/** The address the browser shows for an instance: its journey's path, the instance, and its stage. */
export function addressOf(rep: Representation, base = ''): string {
  const stage = rep.stage ? `/${encodeURIComponent(rep.stage)}` : '';
  return `${base}/${encodeURIComponent(rep.path ?? rep.journey)}/${encodeURIComponent(rep.instance)}${stage}`;
}

export function createPages(opts: PagesOptions) {
  const { mapping, messages, base, actionEvent } = opts;
  const text = (key: MessageKey, locale: string) => messages.text(key, locale);
  const context = (locale: string): RenderContext => ({ mapping, messages, locale, context: {}, actions: new Set() });

  /** An asset name becomes its URL under the base path; anything with a slash or colon is a URL already. */
  const url = (ref: string) => (/^[\w.-]+$/.test(ref) ? `${base}/assets/${ref}` : ref);

  /** Kept in every section, so the browser can say it is offline in the step's language. */
  const offlineTemplate = (locale: string) =>
    `<template data-offline-notice>${renderNotice('critical', text('offline', locale), context(locale), ' data-offline')}</template>`;

  /**
   * The step as a `<section id="journey">`. htmx posts to it on every action event that reaches
   * it; the client script picks the action's URL from `data-actions` and sends the form's values
   * as JSON with the step's ETag, and the response replaces the section.
   */
  function stepSection(rep: Representation, step: StepOptions): string {
    const actions = Object.fromEntries(Object.entries(rep.actions).map(([name, a]) => [name, a.href]));
    const ctx: RenderContext = {
      mapping,
      messages,
      locale: step.locale,
      context: rep.context,
      actions: new Set(Object.keys(actions)),
      ...(step.errors ? { errors: step.errors } : {}),
      ...(step.warn ? { warn: step.warn } : {}),
    };
    const notice = step.notice ? renderNotice(step.notice.tone, text(step.notice.key, step.locale), ctx, ' data-renderer-notice') : '';
    const body = rep.view ? renderNode(rep.view, ctx, undefined, ' data-step') : renderNotice('info', text('ended', step.locale), ctx, ' data-step');
    return `<section id="journey" lang="${attr(step.locale)}" data-journey="${attr(rep.journey)}" data-state="${attr(rep.state)}"${
      rep.outcome ? ` data-outcome="${attr(rep.outcome)}"` : ''
    } data-etag="${attr(step.etag)}" data-address="${attr(addressOf(rep, base))}"${rep.stage ? ` data-stage="${attr(rep.stage)}"` : ''}${
      step.enter && Object.keys(step.enter).length ? ` data-enter="${attr(JSON.stringify(step.enter))}"` : ''
    } data-title="${attr(stepTitle(rep))}" data-actions="${attr(JSON.stringify(actions))}" hx-ext="atlas-journey, morph" hx-post="${attr(rep.links.self?.href ?? '')}" hx-trigger="${attr(actionEvent)}" hx-target="this" hx-swap="outerHTML" hx-sync="this:drop" hx-headers="${attr(
      JSON.stringify({ 'If-Match': step.etag }),
    )}">${offlineTemplate(step.locale)}${notice}${body}</section>`;
  }

  /**
   * A full HTML document around a body. A `step` page, the default, loads the design system and
   * htmx, and puts the body in `<main>`; an `inspector` page loads neither, only the renderer's
   * styles and the inspector's workspace script, and its body brings its own `<main>`; a `frame`,
   * a preview in the inspector, loads the design system and inspector.js in place of htmx; an
   * `editor` page is an inspector page with the journey editor's script too.
   */
  function page(title: string, locale: string, body: string, kind: PageKind = 'step'): string {
    const workspace = kind === 'inspector' || kind === 'editor';
    const own = workspace ? ['renderer.css', 'inspector.css'] : ['renderer.css'];
    const styles = [...(workspace ? [] : opts.stylesheets.map(url)), ...own.map((name) => `${base}/assets/renderer/${name}`)]
      .map((href) => `<link rel="stylesheet" href="${attr(href)}">`)
      .join('\n');
    const designSystem = workspace ? [] : opts.scripts
      .map((s) => (typeof s === 'string' ? { src: s, module: true } : s))
      .map((s) => `<script${s.module === false ? '' : ' type="module"'} src="${attr(url(s.src))}"></script>`);
    const renderer =
      kind === 'step'
        ? [
            `<script src="${base}/assets/renderer/htmx.min.js"></script>`,
            `<script src="${base}/assets/renderer/idiomorph-ext.min.js"></script>`,
            `<script src="${base}/assets/renderer/journey.js" data-action-event="${attr(actionEvent)}"></script>`,
          ]
        : kind === 'frame'
          ? [
              `<script src="${base}/assets/renderer/theme.js"></script>`,
              `<script src="${base}/assets/renderer/inspector.js" data-action-event="${attr(actionEvent)}"></script>`,
            ]
          : [
              `<script src="${base}/assets/renderer/theme.js"></script>`,
              `<script src="${base}/assets/renderer/workspace.js" defer></script>`,
              ...(kind === 'editor' ? [`<script src="${base}/assets/renderer/editor.js" defer></script>`] : []),
            ];
    return `<!doctype html>
<html lang="${attr(locale)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
${styles}
${[...designSystem, ...renderer].join('\n')}
</head>
<body>
${workspace ? body : `<main>${body}</main>`}
</body>
</html>
`;
  }

  function stepPage(rep: Representation, step: StepOptions): string {
    return page(stepTitle(rep), step.locale, stepSection(rep, step));
  }

  /** The start page: every journey the engine serves, each with a button that starts it, and one to sign out for someone who is signed in. */
  function journeyListPage(journeys: JourneySummary[], locale: string, session: 'signIn' | 'signOut' | null = null): string {
    const items = journeys
      .map(
        (j) => `<li><form method="post" action="${base}/journeys/${encodeURIComponent(j.id)}/instances">
<span class="journey-name">${escapeHtml(j.name)} <span class="journey-id">${escapeHtml(j.id)}</span></span>
<button type="submit">${escapeHtml(text('start', locale))}</button>
</form></li>`,
      )
      .join('\n');
    return page(text('journeys', locale), locale, `<h1>${escapeHtml(text('journeys', locale))}</h1>\n<ul class="journeys">\n${items}\n</ul>${session ? `\n${sessionForm(session, locale)}` : ''}`);
  }

  /** A button that signs the person in, and brings them back to a path, or signs them out. */
  function sessionForm(action: 'signIn' | 'signOut', locale: string, path?: string): string {
    const back = path === undefined ? '' : `<input type="hidden" name="return" value="${attr(path)}">`;
    return `<form class="session" method="post" action="${base}/${action === 'signIn' ? 'sign-in' : 'sign-out'}">${back}<button type="submit">${escapeHtml(text(action, locale))}</button></form>`;
  }

  /** In place of a step the person may not see: why, and what they can do about it. */
  function refusedSection(key: MessageKey, locale: string, offer: 'signIn' | 'signOut' | null, path: string): string {
    const form = offer === 'signIn' ? sessionForm('signIn', locale, path) : offer ? sessionForm('signOut', locale) : '';
    const tone = key === 'signInNeeded' || key === 'sessionEnded' ? 'info' : 'critical';
    return `<section id="journey" lang="${attr(locale)}">${offlineTemplate(locale)}${renderNotice(tone, text(key, locale), context(locale), ' data-step')}${form}</section>`;
  }

  /** A notice on its own, as a fragment, for when there is no step to show. */
  function noticeSection(key: MessageKey, locale: string): string {
    return `<section id="journey" lang="${attr(locale)}">${offlineTemplate(locale)}${renderNotice('critical', text(key, locale), context(locale), ' data-step')}</section>`;
  }

  function errorPage(key: MessageKey, locale: string): string {
    return page(text(key, locale), locale, noticeSection(key, locale));
  }

  return { stepSection, page, stepPage, journeyListPage, noticeSection, refusedSection, errorPage };
}
