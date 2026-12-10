# Web renderer

Serves journeys to browsers as HTML. A separate service in front of any of the three [engines](../engines/README.md): it reads the engine's JSON API and turns each step into the [design system's](../design-system/README.md) web components, and htmx moves the user from step to step. The renderer holds no journey logic and no journey-specific code.

[Back to Overview](../docs/design/Overview.md)

## How it works

The renderer mirrors the engine's URL space, so every link the engine returns is also a page here.

| Request | Renderer does |
| --- | --- |
| `GET /` | Lists the engine's journeys, each with a Start button |
| `POST /journeys/{id}/instances` | Starts an instance on the engine and redirects (`303`) to it |
| `GET /journeys/{id}/instances/{iid}` | The current step as a full page, or as its `<section>` alone for htmx (`HX-Request: true`) |
| `POST /journeys/{id}/instances/{iid}/events/{event}` | Forwards the JSON body and `If-Match` to the engine and returns the next step |
| `GET /journeys/{id}/instances/{iid}/changes` | Passes the engine's change stream on, and closes it when the browser goes |
| `GET /assets/…` | `tokens.css` and `ds.js` from the design system build, htmx, and the files in `public/` |
| `GET /healthz` | `ok` |

The step for a Swedish user at Confirm details:

```html
<section id="journey" lang="sv" data-journey="J-014" data-state="confirm-details"
         data-actions='{"send": "/journeys/J-014/instances/8f3c/events/send", "edit": "…/events/edit"}'
         hx-ext="ds-journey" hx-trigger="ds-action" hx-target="this" hx-swap="outerHTML"
         hx-headers='{"If-Match": "\"v3\""}'>
  <ds-review-and-confirm data-step heading="Kontrollera din faktura">
    <ds-button slot="primary-action" action="send" variant="primary">Skicka faktura</ds-button>
    <ds-button slot="secondary-action" action="edit">Ändra</ds-button>
    <ds-summary-list>
      <ds-summary-item label="Kund">Acme AB</ds-summary-item>
      <ds-summary-item label="Belopp">12 500 kr</ds-summary-item>
      <ds-summary-item label="Förfallodag">31 december 2026</ds-summary-item>
    </ds-summary-list>
  </ds-review-and-confirm>
</section>
```

- **Rendering.** [`src/render.ts`](src/render.ts) follows the design system's [`mapping.ts`](../design-system/web/src/mapping.ts) for every prop: attribute, slot or text content. Copy arrives already localized from the engine. All text is HTML-escaped.
- **Actions.** Every button fires `ds-action`. The section catches it, and [`public/journey.js`](public/journey.js), a small htmx extension, posts to that action's URL with the values a `ds-form` attached, as JSON, and with the step's `ETag` in `If-Match`. The answer replaces the section. A button for an action the engine does not offer, because its guard fails, is left out.
- **Fields** start from the values in the context, so going back to edit shows what was entered.
- **Summaries** read each `SummaryItem`'s context path and format it for the locale: `number`, `currency` or `date`.
- **Focus.** After each swap, focus moves to the new step's heading, or to the renderer's notice when there is one, and the page title follows the step.
- **Waiting steps.** A `ds-waiting` element fires its action on its own, such as `collect` every two seconds in [J-015](../journeys/J-015.md). When the answer is the same step again, the section is updated in place with [idiomorph](https://github.com/bigskysoftware/idiomorph) instead of replaced, so the status message is announced through its live region, focus stays where it was, and the QR code changes without a flash. A new step always replaces the old one, so no field carries over from one step to another.
- **Several windows and devices.** Every window that shows an instance follows it, wherever it changes: in another window or browser, on another device, through another renderer, or by a timer. While the window is visible, [`public/journey.js`](public/journey.js) listens to the instance's change stream, which the renderer passes on from the engine (see [Changes](../engines/README.md#changes)). Whenever the stream is ahead of the step on screen, the window fetches the current step. A fetch that finds the version already shown changes nothing, so a notice or what the person was typing stays. A hidden window closes its stream and opens it again when it is shown. The stream's first event is the current version, so the window catches up at once. A finished journey needs no stream.
- **Clicks during a request.** htmx drops a request while another is in flight. An automatic check can be dropped, but a click, such as Cancel during a check, is kept and sent once the step is updated, if the action is still offered.

### When an event fails

The step is shown again, as a `200` for htmx because htmx swaps only successful answers, with a notice above it:

| Engine answer | The user sees |
| --- | --- |
| `412`, another tab moved on | The current step: "This step changed in another window or tab." |
| `422 invalid-input` | The same step, with each field's error in their language and everything they typed |
| `422 guard-failed` | The same step and values: "Some details are missing or not valid." |
| `409 event-not-allowed`, `409 journey-finished` | The current step, with a notice |
| `502 invoke-failed` | The current step: "The service isn't responding." |
| Engine unreachable | A notice in place of the step (`502` for a full page) |

The renderer's own messages, in English and Swedish, are in [`src/messages.ts`](src/messages.ts).

## Running it

Needs Node 24 (see [`mise.toml`](../mise.toml)) and a running engine.

```sh
(cd design-system/web && npm install && npm run build)
cd web-renderer
npm install
ENGINE_URL=http://localhost:4001 PORT=4000 npm start   # then open http://localhost:4000
npm run dev       # the same, restarting when the renderer's code or the design system mapping changes
npm test          # rendering, plus J-014 end to end against the Node engine
npm run typecheck
```

| Variable | Default | Meaning |
| --- | --- | --- |
| `ENGINE_URL` | `http://localhost:4001` | The engine's JSON API; the Node engine's default port |
| `PORT` | `4000` | The renderer's port |

For development, run the Node engine with `npm run dev` too, so both restart on their own: the engine when a journey, schema or copy file changes, and the renderer when its code or [`mapping.ts`](../design-system/web/src/mapping.ts) changes. The engine's dev script watches the default `journeys`, `schemas` and `copy` folders, not other `JOURNEY_DIRS` or `COPY_FILES`. The renderer serves `ds.js` and `tokens.css` from the design system's `dist/` on each request, so after changing a component or a token, run `npm run build` in `design-system/web` and reload the page.

Each visible window holds one change stream open. Browsers allow only six connections to one server over HTTP/1.1, so with more than six visible windows on the renderer, new requests wait. Hidden tabs hold none. Behind a gateway that speaks HTTP/2, the streams share one connection, so the limit goes away.

## Compared with Architecture

[Channel renderers](../docs/design/Architecture.md#channel-renderers) has the engine serve HTML and JSON from one instance URL. Here the renderer is its own service with the same paths, so one URL still works: put both behind a gateway that sends `Accept: text/html` to the renderer and everything else to the engine. The engines stay JSON-only and need no change to add a channel.

Architecture also shows `hx-post` on each button. The renderer catches `ds-action` on the section instead, so a form can check its fields and attach their values first, and every component fires actions the same way.

## Not yet

- **ICU number and date arguments.** Values inside messages, such as the amount in "12500 invoice sent to Acme AB", are formatted by the engine's copy resolver, which does not yet support `{amount, number}`.
- **Without JavaScript.** Steps need the components and htmx. Only the journey list works without scripts.
- **Browser tests.** The tests check the HTML and the HTTP flow. The htmx extension and focus handling have no automated browser test yet.
