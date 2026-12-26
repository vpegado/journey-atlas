# Web renderer

`@journey-atlas/web-renderer`: serves journeys to browsers as HTML, as a library. It sits in front of any of the three [engines](../../engines/README.md), reads the engine's JSON API, and turns each step into the web components of the host's design system, and htmx moves the user from step to step. The renderer holds no journey logic, no journey-specific code and no design system of its own: the host project gives it its components' mapping, scripts and style sheets.

This repository's own front end, with the [design system](../../design-system/README.md) in this repository, is in [`hosts/web`](../../hosts/web/).

[Back to Overview](../../docs/design/Overview.md)

## Using it in a project

```sh
npm install @journey-atlas/web-renderer
```

```ts
import { createServer } from 'node:http';
import { createRenderer } from '@journey-atlas/web-renderer';
import type { DesignSystem } from '@journey-atlas/web-renderer';

const designSystem: DesignSystem = {
  mapping: {
    Button: { tag: 'acme-button', props: { label: { content: true }, action: { attribute: 'action', action: true } } },
    Form: { tag: 'acme-form', props: { title: { attribute: 'heading' }, submit: { slot: 'submit' } }, children: true },
    TextField: { tag: 'acme-text-field', props: { bind: { attribute: 'name' }, label: { attribute: 'label' } } },
    Notice: { tag: 'acme-notice', props: { tone: { attribute: 'tone' }, message: { content: true } } },
  },
  actionEvent: 'acme-action',
  assets: { 'acme.js': '/srv/acme/dist/acme.js', 'acme.css': '/srv/acme/dist/acme.css' },
  stylesheets: ['acme.css'],
  scripts: ['acme.js'],
};

const handler = createRenderer({ engine: 'http://localhost:4001', designSystem });
createServer(handler).listen(4000);
```

The handler also works as Express-style middleware: paths that are not the renderer's go to `next`. Without `next` they answer 404.

### Options

| Option | Default | Meaning |
| --- | --- | --- |
| `engine` | | The engine's URL without its base path, or an `EngineClient` |
| `designSystem` | | The host's design system; see below |
| `basePath` | `""` | The engine's base path. The renderer serves the same paths as the engine, so every link in the engine's answers is a page here; mount it at the same base path |
| `messages` | | More languages, or other text, for the renderer's own messages; see [Messages](#messages) |
| `journeyList` | `true` | Whether `<basePath>/` lists the engine's journeys, each with a Start button |
| `sessions` | | `{ signIn?, secure? }`, for an engine whose host issues [tokens](../../engines/README.md#tokens): each browser has a session of its own. Or `{ visitor }`, when your front end keeps the sessions itself. See [Sessions](#sessions) |
| `inspector` | `false` | Whether to serve the [journey inspector](#journey-inspector) under `<basePath>/inspector/` |
| `editor` | `false` | With `inspector`, whether to offer the [journey editor](#journey-editor) under `<basePath>/inspector/journeys/{id}/edit` |
| `log` | `console.log` | Receives one line per request, and warnings about views the mapping cannot show |

### What the design system provides

| `designSystem` field | Meaning |
| --- | --- |
| `mapping` | For each component a journey's view names, its element's tag and how each prop appears; see below |
| `actionEvent` | The event the elements fire for an action: it bubbles and is composed, with the action's name in `detail.action`, a form's values in `detail.values`, and `detail.auto` when no person fired it, such as a waiting step's check |
| `assets` | Files served under `<basePath>/assets/`, by name: name → path on disk |
| `stylesheets`, `scripts` | What every page loads, in order: asset names or URLs. Scripts load as modules unless given as `{ src, module: false }` |

A component's `props` map each schema prop to one of:

| Mapping | Meaning |
| --- | --- |
| `{ attribute: 'name' }` | An attribute. With `fromContext: true` the prop is a context path, and the attribute gets the value there. With `action: true` the prop names an engine action: the element is left out when the engine does not offer it, and gets `data-action` |
| `{ content: true }` | The element's text. With `fromContext: true` the prop is a context path, and the text is the value there, formatted for the locale by the component's `format` (`text`, `number`, `currency`, `date`) and `currency` props |
| `{ slot: 'name' }` | A nested component, in that slot |
| `{ renderer: 'why' }` | A prop the renderer reads for another one, such as `format`, and does not show |

`children: true` puts the component's children in the element's default slot. `layout: 'wide'` makes a component that is a step's root element ask for a wide page, with `data-layout="wide"` written into the HTML, so the page is wide from its first paint, before any script runs.

An instance with `links.next` has [gone on to another journey](../../engines/README.md#going-on-to-another-journey), one with `links.call` waits for [a journey it called](../../engines/README.md#calling-another-journey), and one with `links.return` was called and has ended. None has a step to show, so the renderer follows the links to the instance that has, and sends the browser to its address, with a `303` for a page and `HX-Redirect` for htmx. A caller goes on just after the journey it called has ended, so when the links lead back to an instance already seen, the renderer follows them again for up to two seconds, then says the journey is unavailable. An address that names another stage of a waiting instance, as the browser's back button does, first sends the called step's `back` event, when it offers one, so going back leaves the called journey. A component that has no mapping is shown as a warning notice, and logged.

The renderer shows its own notices with the mapping's `Notice` component, through its `tone` (`info`, `warning`, `critical`) and `message` props. Without one, it draws a plain `<div class="atlas-notice">`. An element with a `focusHeading()` method gets focus through it when its step is shown; any other step element is focused itself.

The page around a step, and the journey list, are styled by the renderer's own `renderer.css`, from `--atlas-*` custom properties with defaults, such as `--atlas-color-accent` and `--atlas-space-5`. The page is as wide as a form, `--atlas-content-width`, unless the step's root element has `data-layout="wide"`, as a layout with a sidebar has from its mapping's `layout`: then it is `--atlas-wide-width`, 72rem by default. A host sets them from its own tokens in one of its style sheets, as [`hosts/web`](../../hosts/web/public/atlas-theme.css) does.

### Messages

The renderer's own text, such as "This step changed in another window or tab", is in English and Swedish in [`src/messages.ts`](src/messages.ts). The `messages` option adds languages and changes any text, by language and key, and keys left out fall back to English:

```ts
createRenderer({ engine, designSystem, messages: { de: { invalidInput: 'Bitte prüfen Sie die markierten Felder.' } } });
```

Pages with no journey, such as the journey list, are in the first language of `Accept-Language` that the renderer has text in. A step's notices are in the step's language, as the engine chose it.

## How it works

People see an instance at its address, `/{journey path}/{instance}/{stage}`, such as `/identify-with-bankid/3f2a/approve`: the journey's [path](../../engines/README.md#paths-and-stages), or its id without one, the instance, and the stage its current state is in, left out when it is in none. Events and the change stream use the engine's URL space, which the renderer mirrors.

| Request | Renderer does |
| --- | --- |
| `GET /` | Lists the engine's journeys, each with a Start button |
| `POST /journeys/{id}/instances` | Starts an instance on the engine and redirects (`303`) to its address |
| `GET /{path}/{iid}/{stage}` | The current step as a full page. Another stage moves the instance there when the stage has an [`enter`](../../engines/README.md#paths-and-stages) event and the current step offers it: the renderer sends that event, with its values and the step's `ETag`, and shows the step it leads to, or redirects to that step's address when it is in yet another stage. Otherwise another stage, no stage, or the journey's id in place of its path redirects (`302`) to the current address. A path that is no instance on the engine goes to the host's `next` |
| `GET /journeys/{id}/instances/{iid}` | The current step as its `<section>` alone for htmx (`HX-Request: true`), which the page fetches when the instance changes elsewhere. A page redirects (`302`) to the instance's address |
| `POST /journeys/{id}/instances/{iid}/events/{event}` | Forwards the JSON body and `If-Match` to the engine and returns the next step |
| `GET /journeys/{id}/instances/{iid}/changes` | Passes the engine's change stream on, and closes it when the browser goes |
| `POST /sign-in` | With `sessions` and its `signIn`: starts the sign-in journey, and remembers the page in the form's `return` to come back to |
| `POST /sign-out` | With `sessions`: ends the session on the engine, forgets the cookie and goes to the list of journeys |
| `GET /inspector/…` | The [journey inspector](#journey-inspector)'s pages, with the `inspector` option |
| `GET /assets/…` | The design system's assets, and under `/assets/renderer/` htmx, idiomorph and the files in `public/` |
| `GET /healthz` | `ok` |

Every path is under the `basePath`. The examples below use [`hosts/web`](../../hosts/web/), with this repository's design system.

The step for a Swedish user at Confirm details:

```html
<section id="journey" lang="sv" data-journey="J-014" data-state="confirm-details"
         data-actions='{"send": "/journeys/J-014/instances/8f3c/events/send", "edit": "…/events/edit"}'
         hx-ext="atlas-journey, morph" hx-trigger="ds-action" hx-target="this" hx-swap="outerHTML"
         hx-headers='{"If-Match": "\"v3\""}'>
  <ds-review-and-confirm data-step heading="Kontrollera din faktura">
    <ds-button slot="primary-action" action="send" variant="primary" data-action="send">Skicka faktura</ds-button>
    <ds-button slot="secondary-action" action="edit" data-action="edit">Ändra</ds-button>
    <ds-summary-list>
      <ds-summary-item label="Kund">Acme AB</ds-summary-item>
      <ds-summary-item label="Belopp">12 500 kr</ds-summary-item>
      <ds-summary-item label="Förfallodag">31 december 2026</ds-summary-item>
    </ds-summary-list>
  </ds-review-and-confirm>
</section>
```

- **Rendering.** [`src/render.ts`](src/render.ts) follows the host's mapping for every prop: attribute, slot or text content. Copy arrives already localized from the engine. All text is HTML-escaped.
- **Actions.** Every button fires the design system's action event. The section catches it, and [`public/journey.js`](public/journey.js), a small htmx extension, posts to that action's URL with the values a form attached, as JSON, and with the step's `ETag` in `If-Match`. The answer replaces the section. An element for an action the engine does not offer, because its guard fails, is left out.
- **Address.** Each step carries the instance's address in `data-address`, and [`public/journey.js`](public/journey.js) puts it in the address bar, so the address follows the stage, and a reload or a shared link shows the current step. Reserved first segments, `journeys`, `inspector` and `assets`, are never addresses, and the engines refuse them as a journey's path.
- **Back and forward.** The browser's back and forward buttons move the journey where its state machine allows. A person's action that leads to another state adds a history entry at the new step's address, and the entry keeps the action and the values it was sent with, and the stage. Each step says, in `data-enter`, which other stages it can enter now: those with an [`enter`](../../engines/README.md#paths-and-stages) event it offers, read from the journey's summary, which the renderer keeps for each version. Going to an entry whose stage the step can enter sends that event, however far back or forward the entry is, such as from Archive back to Inbox in [J-018](../../journeys/J-018.md). Otherwise back sends the step's `back` event, and forward sends the entry's action again with the same values, such as opening the same message; each only when the step on screen offers it. Otherwise, as on a step without a `back` event, or while a request is in flight, the browser returns to the entry it left, so the address bar always shows the step on screen. A step reached in another way, such as by a timer, an automatic action or another window, replaces the entry instead of adding one. To let people go back from a step with the browser, give its state an event named `back`.
- **Fields** start from the values in the context, so going back to edit shows what was entered.
- **Summaries** read a context path, such as a `SummaryItem`'s value, and format it for the locale: `number`, `currency` or `date`.
- **Focus.** After each swap, focus moves to the new step's heading, or to the renderer's notice when there is one.
- **Page title.** The state's [`title`](../../engines/README.md#paths-and-stages), then the step's heading, such as "Sent – Mail", each when there is one and the two differ, or the journey's id when there is neither. It follows the step after each swap.
- **Waiting steps.** A waiting element, such as `ds-waiting`, fires its action on its own, such as `collect` every two seconds in [J-015](../../journeys/J-015.md). When the answer is the same step again, the section is updated in place with [idiomorph](https://github.com/bigskysoftware/idiomorph) instead of replaced, so the status message is announced through its live region, focus stays where it was, and the QR code changes without a flash. A new step always replaces the old one, so no field carries over from one step to another.
- **Several windows and devices.** Every window that shows an instance follows it, wherever it changes: in another window or browser, on another device, through another renderer, or by a timer. While the window is visible, [`public/journey.js`](public/journey.js) listens to the instance's change stream, which the renderer passes on from the engine (see [Changes](../../engines/README.md#changes)). Whenever the stream is ahead of the step on screen, the window fetches the current step. A fetch that finds the version already shown changes nothing, so a notice or what the person was typing stays. A hidden window closes its stream and opens it again when it is shown. The stream's first event is the current version, so the window catches up at once. A finished journey needs no stream.
- **Clicks during a request.** htmx drops a request while another is in flight. An automatic check can be dropped, but a click, such as Cancel during a check, is kept and sent once the step is updated, if the action is still offered.
- **Offline.** When the renderer cannot be reached, a notice says so above the step, in the step's language. The renderer puts it in each section as a template, so the browser needs no text of its own.

### When an event fails

The step is shown again, as a `200` for htmx because htmx swaps only successful answers, with a notice above it:

| Engine answer | The user sees |
| --- | --- |
| `412`, another tab moved on | The current step: "This step changed in another window or tab." |
| `422 invalid-input` | The same step, with each field's error in their language and everything they typed |
| `422 guard-failed` | The same step and values: "Some details are missing or not valid." |
| `409 event-not-allowed`, `409 journey-finished` | The current step, with a notice |
| `401`, with `sessions` | In place of the step: "You need to sign in to continue." and a **Sign in** button |
| `502 invoke-failed` | The current step: "The service isn't responding." |
| Engine unreachable | A notice in place of the step (`502` for a full page) |

The texts are the renderer's own; see [Messages](#messages).

## Sessions

When the engine's host issues [tokens](../../engines/README.md#tokens), pass `sessions`, and only the person whose journey it is can see it:

```ts
createRenderer({ engine, designSystem, sessions: { signIn: 'J-015' } });
```

- **The cookie.** The first journey a browser starts gets an anonymous session. Its token is in the cookie `__Host-journey-session`, which is `HttpOnly`, `Secure` and `SameSite=Lax`, so no script can read it, and it never appears in a page. The renderer keeps no sessions itself, so any number of them can run side by side. The cookie outlives the token: how long a session lasts is the engine's host's choice.
- **Signing in.** When a journey's step signs the person in, the engine answers with a new token, which replaces the one in the cookie. With `signIn`, the journey that does it, by its id or path, a person the engine does not let in is offered a **Sign in** button, and comes back to the page they asked for afterwards. Without it they are only told that the session has ended.
- **Someone else's journey** gives the same page as one that does not exist, with `404`. It says that signing in may help, or, when the person is signed in already, offers to sign out.
- **Signing out.** The list of journeys has a **Sign out** button when a person is signed in. A page of your own can have one with `<form method="post" action="<basePath>/sign-out">`.
- **Other sites.** A form on another site cannot start a journey, sign a person in or sign them out: such a request, by its `Sec-Fetch-Site`, is refused with `403`.
- **Your own sign-in.** When your front end signs people in itself, such as with OpenID Connect, pass `sessions: { visitor }` instead. `visitor(req, res, starting)` returns the `headers` that tell the engine who asks and whether the person has `signedIn`. When `starting` is true, a journey is being started, so give someone without a session one. The renderer then keeps no cookie and shows the same buttons, with **Sign in** on the list of journeys too, but your own code answers `POST <basePath>/sign-in`, whose `return` field is the path to come back to, and `POST <basePath>/sign-out`. Check `return` with `localPath`, which gives null for anything that could lead to another site. [`hosts/web/src/oidc.ts`](../../hosts/web/src/oidc.ts) is a worked example.
- **Plain HTTP.** Browsers keep `Secure` cookies from `http://localhost`, except Safari. `secure: false` leaves `Secure` and the `__Host-` prefix out, for development only.

Leave `sessions` out when a gateway in front proves who the person is, or when the engine is open to everyone.

## Journey inspector

With `inspector: true`, the renderer serves pages for looking through the engine's journeys without starting an instance: every state, drawn by the host's design system, with the ways in and out of it and its copy in each language. It reads the engine's [definition and preview endpoints](../../engines/README.md#inspector), which the engine serves only with its own inspector option (`INSPECTOR=true` in this repository's hosts). Without them, the inspector says so. Both show how journeys work inside, so they are off by default. The setting alone decides, in production as anywhere else: where it is on, anyone who can reach the renderer can open the inspector, so put it behind the host's own access control when only some people should.

The inspector is a workspace, laid out like a component explorer: a sidebar lists every journey, with its overview and its states grouped by stage, each marked with its kind as in the flow chart. A state page puts the preview on a canvas, with a toolbar above it for the language, example and width, and a panel below it with tabs for the ways out, the ways in, the copy and the view's source.

| Page | Shows |
| --- | --- |
| `/inspector/` | Every journey: version, tier, lifecycle, owner and its health rating from the engine's dashboard, with a journey's [candidate](../../engines/README.md#gradual-release) under it |
| `/inspector/journeys/{id}` | The journey's overview: its record, its flow chart, and its states by stage: kind, view component and where each leads |
| `/inspector/journeys/{id}/states/{state}` | The state: a preview, its ways out with each guard and whether it holds, its ways in, and every copy key its view uses with the text in each language |
| `/inspector/journeys/{id}/states/{state}/frame` | The preview alone, which the state page shows in an `<iframe>` |

With `?version=`, each journey and state page shows that version instead of the current one, and its links stay on it. The overview of a journey with a candidate links to the other version and shows the health of the two side by side. The journey editor opens only the current version.

- **Preview.** The frame draws the state's view as a step page would, with the design system's style sheets and scripts, on the context of one of the [examples](../../engines/README.md#examples): the state's own, listed first, or the journey's. The state page's query picks it: `locale`, one of the journey's languages; `example`, an example's name, or empty for an empty context, and without one the state's first example, or else the journey's first; and `width`, `narrow` (the default) or `wide`. The links on the page keep them, so a view can be linked to from a review. A state's own example applies only there: a link to another state, or an action in the preview, leaves it behind for that state's first.
- **Actions in the preview** post nothing. The frame loads [`public/inspector.js`](public/inspector.js) in place of htmx: an action moves the state page to the state the action leads to, so the preview walks through the journey's views. Every action's element is drawn, including those whose guard does not hold on the example. Actions no person fired, such as a waiting step's check, are ignored.
- **Flow chart.** Drawn on the server as inline SVG, laid out by [dagre](https://github.com/dagrejs/dagre), so it needs no script. States are grouped by stage, and each is a link to its page: a step is a box with its view component, a decision a diamond, a final state a double box with its outcome, and a dot marks the initial state. Edges carry the event, the guard in brackets and the side effect below it; an `onError` or `onLoadError` edge is dashed red, and a decision's entries are dotted. Transitions from any step would draw an edge from every state, so they are a line under the chart. The chart keeps its size and scrolls sideways when it is wider than the page. The states table below it gives the same as text.
- **Decision states** have no view: the page shows their entries in order, whether each guard holds, and the state the example leads to.
- **Copy.** A key the engine has no text for in a language, which the engine gives back as the key itself, is marked missing.
- **Sidebar.** Links to states keep the preview's language and width, but not its example. With [`public/workspace.js`](public/workspace.js), a search box above the tree finds journeys and states by name: `/` goes to it and Escape clears it.
- **Panel.** With `workspace.js`, the panel's sections become tabs, which the arrow keys, Home and End move between; the tab chosen last is chosen again on the next state for the rest of the browser session. Without the script, the sections follow one another, each under its heading, and the sidebar lists everything.
- **Theme.** Light or dark, following the operating system. A switch at the foot of the sidebar chooses System, Light or Dark, which this browser keeps and the previews follow too, so a step can be checked in either theme. [`public/theme.js`](public/theme.js) sets it as `data-theme` on each inspector page and preview before it is drawn, the attribute the design system's tokens follow. Journey pages are left to the design system's own theme.
- **Pages** are in the first language of `Accept-Language` the renderer has text in, like the journey list, and styled by `renderer.css` and [`public/inspector.css`](public/inspector.css) from the same `--atlas-*` properties, whose light and dark values `inspector.css` sets itself. They load neither the design system nor htmx, only `theme.js` and `workspace.js`; only the frame loads the design system. On a narrow window the sidebar sits above the page.

## Journey editor

With `editor: true` as well as `inspector: true`, a journey's page in the inspector has an **Edit** link to `/inspector/journeys/{id}/edit`, where a person changes the journey in the browser and downloads the changed file to put in place of the one in the repository. Nothing on the server changes: the draft lives in the browser, and the change goes through review like any other. It needs the engine's [authoring endpoints](../../engines/README.md#authoring), which come with the engine's inspector option; without them the editor says so. The plan is [Journey editor](../../docs/design/Journey%20editor.md).

- **The draft** is the journey's file, as the engine read it, parsed, plus any copy it adds. [`public/editor.js`](public/editor.js) keeps it in the browser's `localStorage`, so a reload keeps it. The renderer keeps no drafts: each change posts the draft and an operation, such as renaming a state, to the same address, and the renderer applies it with [`src/draft.ts`](src/draft.ts), checks the result with the engine, and answers with the redrawn editor and the new draft. **Download draft** and **Open draft** move a draft between browsers; that file is not one for the repository. When the journey's file has changed since the draft was started, the editor says so and offers to keep the draft or start again.
- **Operations** keep the journey consistent. Renaming a state renames it in `initial`, the stages, and every transition that leads to it; a state something leads to cannot be deleted, and the editor says from where; renaming an event renames the view's actions that fire it, found through the component schemas' `action` props. A transition with only a target is written as the state's name, as the journey files here write it.
- **Views** are edited through forms made from the component schemas the engine gives in `GET /authoring` ([`src/editor-view.ts`](src/editor-view.ts)): the component, from every name and major version there is, with a note when a newer major is out; each prop by its schema's type, an enum as a list and an action as one of the state's events; a nested component, such as a form's button, in its own form; and children, from those the schema allows, added, moved and removed. Changing a component keeps the props the new one has and says which it left out.
- **Copy.** A text prop names a copy key, new or existing, offered from the catalog, with its text typed in each of the journey's languages side by side. A changed key stays in its copy file and keeps what is not typed here, such as channel variants; a new key goes into the file chosen, when the engine reads several. When a key is used elsewhere, in another state or journey, the form says where.
- **Release order.** For each platform the journey is offered on, the engine draws the shown state, and on the problems and download tabs every step, for the components of the oldest supported app; a step that app would get as a fallback, and that is not accepted in `supported.json`, is listed, as the hosts' validation would refuse it.
- **Examples.** The journey's examples, on the journey tab, and a state's own, on its tab, are edited as JSON, with the context keys the journey declares listed; the engine refuses any other.
- **A new journey.** With the editor on, the inspector's list links to a new journey with the next free id, such as `J-018`, which starts from a small template ([`newJourney`](src/draft.ts)): one step and one final state, at version 0, so its first download is version 1. Its file goes beside the other journeys' and is downloaded whole.
- **What is shown** follows the address's hash: `#journey` for the record, stages, states, timers and guards; `#state=<name>` for a state's events or branches; `#problems` for the engine's validation errors, each linked to its state; and `#download`. A node on the flow chart, which is drawn from the draft, selects its state, and so does an action in the state's preview, which the engine draws from the draft with its first example.
- **Download** needs a draft without validation errors, except a guard, side effect or provider the host does not implement yet, which is listed as work for the host. It asks who made the change and why, for a new entry at the top of `history`, raises `version` by one, and shows each file's changes as a line diff before its download link. The files are written in the [canonical JSON layout](src/json-layout.ts), so a file differs from the original only where the draft does.
- **Pages** are in the language of `Accept-Language`, like the inspector's, and need `editor.js`: without it the editor shows the file as it is and cannot change it.

## Developing it

```sh
npm install
npm run typecheck   # tsc, strict
npm test            # rendering and the request handler, with a fixture design system and a fake engine
```

[`test/fixture.ts`](test/fixture.ts) is a small design system of the tests' own, with `acme-*` elements, so the tests show that nothing in the renderer is tied to this repository's. The end-to-end test, against the Node engine, is in [`hosts/web`](../../hosts/web/). Projects that install the package get JavaScript with type declarations, built from `src/` into `dist/` when it is packed; inside this repository, hosts run the TypeScript source through the `source` export condition.

Each visible window holds one change stream open. Browsers allow only six connections to one server over HTTP/1.1, so with more than six visible windows on the renderer, new requests wait. Hidden tabs hold none. Behind a gateway that speaks HTTP/2, the streams share one connection, so the limit goes away.

## Compared with Architecture

[Channel renderers](../../docs/design/Architecture.md#channel-renderers) has the engine serve HTML and JSON from one instance URL. Here the renderer is its own service with the same paths, so one URL still works: put both behind a gateway that sends `Accept: text/html` to the renderer and everything else to the engine. The engines stay JSON-only and need no change to add a channel.

Architecture also shows `hx-post` on each button. The renderer catches the action event on the section instead, so a form can check its fields and attach their values first, and every component fires actions the same way.

## Not yet

- **ICU number and date arguments.** Values inside messages, such as the amount in "12500 invoice sent to Acme AB", are formatted by the engine's copy resolver, which does not yet support `{amount, number}`.
- **Without JavaScript.** Steps need the components and htmx. Only the journey list works without scripts.
- **Browser tests.** The tests check the HTML and the HTTP flow. The htmx extension and focus handling have no automated browser test yet.
