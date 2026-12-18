# Architecture

[← Overview](Overview.md)

How journeys are modelled, built from the design system, served at runtime and rendered in each channel. This part is for engineering and the design system team; sources are listed in the Reference part.

## Overview

&#91;embedded content: architecture · from journey file to every channel\]

Each journey is one file holding its record, state machine and step specifications, validated against the component schemas. The interpreter runs it, resolves copy from the catalog, and the journey API serves each step as JSON to native apps or as HTML to the web.

**What the architecture enables**

- **Coherence by construction.** Journeys can only be expressed with approved components, so they stay consistent without manual review.
- **Validation before build.** Missing fields, wrong children, unknown components, unreachable states and dead ends fail in CI, before any channel builds them.
- **Designed edge cases.** Errors, edits, retries and exits are states and transitions, not surprises found in production.
- **Continuity across channels.** State and context live outside any channel, so a user can start on web and finish on iOS or from an email link.
- **Changes without releases.** Flow and copy changes ship from the server.
- **Generic clients.** One renderer per channel that follows actions, with no code per journey; transitions and guards are enforced in one place.
- **Precise impact.** Because journeys are data, a query shows every journey and step that uses a component, field or pattern.
- **Generated tests and analytics.** Path tests exercise every transition, and each transition is an analytics event.
- **Content review.** Copy sits in named fields, so it can be reviewed, translated and tested apart from layout.

## Journey as a state machine

A journey is modelled as a finite state machine. Its states are the steps, each rendered from its step specification. Its transitions are the user actions and system events that move between them. Every journey has one initial state and at least one final state that records how it ended.

&#91;embedded content: invoice journey · 6 states, 2 final\]

| Element | Meaning | Example |
| --- | --- | --- |
| State | A step the user can be in; points to its step specification | Confirm details |
| Transition | A move from one state to another, fired by an event | `send` moves Confirm details to Invoice sent |
| Event | A user action or system response that fires a transition | User taps Send; payment service returns an error |
| Guard | A condition that must hold for a transition to fire | Invoice has an amount and a due date |
| Final state | An end of the journey, with its outcome | Invoice sent (success), Abandoned |
| Context | Data carried through the journey from state to state | The draft invoice |

The machine is stored in the journey file next to the step specifications. It can follow an existing statechart format such as SCXML or the XState JSON format, so tooling does not need to be invented. Shortened example; the Reference part has the full file:

```json
{
  "journey": "J-014",
  "initial": "add-client",
  "states": {
    "add-client": { "spec": "J-014.add-client", "on": { "save": "create-invoice" } },
    "create-invoice": { "spec": "J-014.create-invoice", "on": { "next": "confirm-details" } },
    "confirm-details": {
      "spec": "J-014.confirm-details",
      "on": {
        "send": { "target": "invoice-sent", "guard": "invoiceIsComplete" },
        "edit": "create-invoice",
        "fail": "send-failed"
      }
    },
    "send-failed": { "spec": "J-014.send-failed", "on": { "retry": "confirm-details" } },
    "invoice-sent": { "type": "final", "outcome": "success" },
    "abandoned": { "type": "final", "outcome": "abandoned" }
  },
  "anyState": { "timeout": "abandoned" }
}
```

## Design system and component schemas

Journeys describe what the user does and needs, never how a screen looks. Each step is defined once, without a channel, and the common design system renders it in every channel the journey is offered in. A journey can reach a new channel without being redesigned.

&#91;embedded content: three layers · journey, design system, channels\]

| Layer | Defines | Owned by | Example |
| --- | --- | --- | --- |
| Journey | Steps as user intents and system responses, free of any channel | Journey trio | Confirm invoice details |
| Design system | Patterns, components, tokens and content rules, each implemented for every supported channel | Design system team | Review-and-confirm pattern |
| Channel incarnation | How a step appears in one channel, assembled from that channel's components | Channel designers and engineers | Web summary page, iOS sheet, email summary |

**Rules**

1. A step names its intent and the pattern that serves it, never a specific screen.
2. Channel incarnations are built from the design system. Any deviation is logged in the journey record as an exception with a reason and an end date.
3. When no pattern fits, the gap goes to the design system backlog instead of becoming a one-off design.
4. A breaking change to a pattern triggers a pattern impact check on every journey that uses it.
5. A journey lists the channels it is offered in. Its metrics are reported per channel and combined.

**Component schemas.** Every design system component is standardised and publishes a schema listing each parameter it accepts, its type, whether it is required, and which child components it can hold. The schema is the single, channel-agnostic language for composing and editing journeys: every step is authored as a step specification, a tree of component instances that validates against the schemas. Channel designs and code are derived from the specification, never the other way round.

Each channel has a renderer that maps a component to its native form, so the same specification becomes a web page, an iOS sheet or an email section. A field a channel cannot show, such as an image in voice, is marked optional and the renderer may skip it.

Example schema for one component, shortened:

```json
{
  "component": "ReviewAndConfirm",
  "version": "2.1.0",
  "props": {
    "title": { "type": "text", "required": true },
    "description": { "type": "text" },
    "primaryAction": { "component": "Button", "required": true },
    "secondaryAction": { "component": "Button" }
  },
  "children": { "allowed": ["SummaryList", "Notice"], "min": 1 }
}
```

A step specification that uses it:

```json
{
  "step": "J-014.confirm-details",
  "component": "ReviewAndConfirm@2",
  "props": {
    "title": { "key": "invoice.confirm.title" },
    "primaryAction": { "component": "Button", "props": { "label": { "key": "invoice.confirm.send" }, "action": "send" } },
    "secondaryAction": { "component": "Button", "props": { "label": { "key": "common.edit" }, "action": "edit" } }
  },
  "children": [
    { "component": "SummaryList", "props": { "items": ["client", "amount", "dueDate"] } }
  ]
}
```

**Schema versioning.** Schemas use semantic versioning. A new optional field is a minor version. Removing or renaming a field, or changing allowed children, is a major version and triggers a pattern impact check on every specification that uses it.

## Authoring

In version one, journeys are JSON files in a repository. Editors validate them against the schemas as they are typed, CI validates them again, and state machines are drawn in a visual editor that exports XState JSON. Changes are reviewed like code.

Later, a schema-driven journey composer replaces hand-edited files for everyone:

1. Add states, connect them with transitions and guards, and group them into stages.
2. Pick a component for each step; the composer offers only components the schemas allow.
3. Fill its fields and nest child components through forms generated from the schema, with validation as you type.
4. Preview the step in each channel the journey is offered in, rendered by that channel's renderer.
5. Save the change as a proposed journey version, reviewed by the journey trio before it is merged.

Because the composer is generated from the schemas, a new component or field appears in it as soon as the design system publishes it.

## Copy and localization

Copy is managed through the schema and never typed into a channel. Schemas separate two field types: `string` holds data, while `text` holds a copy key. The key points to an entry in the copy catalog, which holds the source copy and every translation.

The server resolves copy for each request:

1. The client sends the user's preferred languages in the `Accept-Language` header, such as `sv-SE, sv;q=0.9, en;q=0.5`.
2. The server picks the best supported locale by those weights and falls back from region to language to the product default: `sv-SE`, then `sv`, then `en`.
3. It returns the step with every copy key replaced by text, and sets `Content-Language` and `Vary: Accept-Language` so caches keep locales apart.

Catalog entries use ICU MessageFormat for variables, plurals and gender, so `{count, plural, one {# invoice} other {# invoices}}` is translated once and correct in every locale. An entry can hold channel variants under the same key, such as a shorter label for small screens or a spoken form for voice.

- Content designers own copy keys and source copy, and edit them in the context of the step: in the catalog file in version one, in the composer later.
- CI fails when a golden or core journey uses a key that is missing in any supported locale.
- Changing source copy marks its translations for review.

## Hypermedia runtime

At runtime a journey is a resource served as hypermedia. The convention is inspired by HATEOAS but uses JSON, not XML. The server runs the state machine and clients hold no flow logic: each response says where the user is, what to show and what they can do next, and the client renders it and follows the actions.

| Part | Holds |
| --- | --- |
| `state`, `stage` | The current state of the journey's machine, and the stage it is in |
| `title` | What the state is called, in the negotiated locale, for the page title, such as "Sent"; `null` without one |
| `view` | The step specification, with copy resolved for the negotiated locale |
| `context` | Journey data the view needs, such as the draft invoice |
| `actions` | The transitions available now, each with method and URL; guards already applied |
| `links` | Related resources, such as itself and the journey definition |
| `path` | Where the journey is found in addresses, such as `send-first-invoice` |

Example response to `GET /journeys/J-014/instances/8f3c` with `Accept-Language: sv-SE`:

```json
{
  "journey": "J-014",
  "version": 7,
  "path": "send-first-invoice",
  "state": "confirm-details",
  "stage": "invoice",
  "title": null,
  "view": {
    "component": "ReviewAndConfirm@2",
    "props": {
      "title": "Kontrollera din faktura",
      "primaryAction": { "component": "Button", "props": { "label": "Skicka faktura", "action": "send" } },
      "secondaryAction": { "component": "Button", "props": { "label": "Redigera", "action": "edit" } }
    },
    "children": [
      { "component": "SummaryList", "props": { "items": ["client", "amount", "dueDate"] } }
    ]
  },
  "context": { "invoice": { "client": "Acme AB", "amount": 12500, "currency": "SEK", "dueDate": "2026-12-31" } },
  "actions": {
    "send": { "method": "POST", "href": "/journeys/J-014/instances/8f3c/events/send" },
    "edit": { "method": "POST", "href": "/journeys/J-014/instances/8f3c/events/edit" }
  },
  "links": {
    "self": { "href": "/journeys/J-014/instances/8f3c" },
    "journey": { "href": "/journeys/J-014" }
  }
}
```

Buttons name the action they trigger, which ties the view to the state machine. If the `invoiceIsComplete` guard fails, `send` is left out of `actions`, so no channel can show a button for a step the user cannot take.

**Conventions**

- **Media type.** A versioned JSON media type of our own, such as `application/vnd.journey-atlas+json; version=1`, negotiated with `Accept`. Its actions and links are inspired by Siren, whose model of actions as state transitions fits journeys well, but Siren itself is not adopted.
- **Language.** Negotiated with `Accept-Language`, as described under Copy and localization.
- **Transitions.** Firing an event is a `POST` to its action URL; the response is the new state's representation.
- **Concurrency.** Instances carry an `ETag`, and events send `If-Match`, so two channels cannot apply conflicting events.

## Runtime engine

The runtime is a thin journey interpreter of our own, running on an existing platform for durable state, timers and per-instance concurrency. No library reads the journey format directly, but the interpreter stays small because journeys are flat machines with named guards.

**What the interpreter does, on any stack**

1. Load the journey definition and validate it and its step specifications against the schemas.
2. Apply an event: check it is allowed in the current state, evaluate its guard, move to the target state and update the context.
3. Run side effects named by `invoke` and route failures to `onError`.
4. Schedule and cancel timers, such as the any-state timeout.
5. Build the response: the resolved view, the context, the actions whose guards pass, and the links.
6. Emit one analytics event per transition.

| Stack | Recommended base | State and timers | Strengths | Caveats |
| --- | --- | --- | --- | --- |
| Node | XState v5 as interpreter, on Restate | Restate virtual objects through its XState integration | Journey JSON is close to XState's format; its graph tools generate path tests; idle journeys cost only storage | Guards and services must be mapped to named functions |
| Erlang/Elixir | Own interpreter in one generic `gen_statem`; Phoenix for the API | One process per instance; state saved on every transition; long timers in persistent storage such as Oban | Natural model for many concurrent instances; built-in state timeouts; real-time push to every open channel | More built in-house; persistence and durable timers are our job |
| Java/Spring Boot | Own interpreter on Restate virtual objects, or on Temporal | Restate: keyed persistent state, durable timers, one event at a time per instance | Fits Spring teams; MIT-licensed SDK with a Spring Boot starter; same runtime model as the Node option | Interpreter written from scratch; Temporal needs deterministic code and versioning of in-flight journeys |

**Recommendation**

- **Default:** Node with XState and Restate, which needs the least custom code.
- **Erlang/Elixir teams:** a `gen_statem` interpreter, the most elegant model for real-time continuity across channels.
- **Java/Spring teams:** a Spring Boot interpreter on Restate, or on Temporal if the organisation already runs it.

Every option sits behind the same journey API and media type, so the stack can differ per product without changing journeys, authoring or channel renderers. In version one, journey state lives in a plain database; a durable execution platform is added when timers and retries need it.

**Not recommended**

- **Spring Statemachine:** in maintenance mode, and machines are defined in Java code rather than loaded as data.
- **Apache Commons SCXML:** the last release, 0.9, dates from 2008 and 2.0 was never released.
- **Rust state machine crates such as statig:** built for compile-time machines, not definitions loaded at runtime.
- **BPMN engines such as Camunda or Flowable:** they bring their own process model, so journeys would have to be translated into BPMN.

## Channel renderers

Every channel renders the same `view`. The web gets server-rendered HTML; native apps get JSON. Both come from the same instance on the engine, so no channel can drift from the others.

**Addresses.** People see an instance at its address, `/{journey path}/{instance}/{stage}`, such as `/identify-with-bankid/3f2a/approve`. Each journey has a `path`, lower-case words joined by hyphens, or is found at its id without one. The stage is the one the current state is in, and is left out when the state is in none. The step shown is always the current one. A stage may say how it is entered, with an event and its values; an address that names that stage sends the event when the current step offers it, so changing the address moves the journey where its state machine allows. Any other stage, or none, leads to the current address. The engine finds a journey by its path wherever its URLs take an id, so an address is turned into the instance's URL on the engine without a lookup: `/identify-with-bankid/3f2a/approve` is `/journeys/identify-with-bankid/instances/3f2a`. A journey's path should stay as it is once addresses have been handed out, since an old path is not kept.

### Web: Lit and htmx

The server turns each `view` into HTML made of design system custom elements, htmx follows the actions, and the browser upgrades the elements as they arrive. The web client holds no journey logic and no journey-specific code.

| Layer | Role |
| --- | --- |
| Web renderer (server) | Turns the step specification into HTML: one custom element per component, props as attributes, children as nested elements, copy already localized. Adds htmx attributes for each action. |
| htmx (browser) | Sends the event to the action URL, swaps the returned step into the page, updates the address bar and history. |
| Lit components (browser) | The design system's web incarnation, one element per component schema, such as `ds-review-and-confirm`. Rendering, styling, accessibility and input behaviour. |

**One instance, two representations.** Native clients ask the engine for `application/vnd.journey-atlas+json` and get JSON. The browser gets a full page at the instance's address on first load, or just the step fragment when the request carries htmx's `HX-Request` header. Events are still posted to the engine's action URLs, through the web renderer, and the page fetches the step there when it changes elsewhere; the engine's instance URL itself leads a browser to the address.

The Confirm details step as the server renders it for a Swedish user:

```html
<section id="journey" data-state="confirm-details"
         hx-target="#journey" hx-swap="outerHTML"
         hx-headers='{"If-Match": "\"v12\""}'>
  <ds-review-and-confirm heading="Kontrollera din faktura">
    <ds-summary-list>
      <ds-summary-item label="Kund">Acme AB</ds-summary-item>
      <ds-summary-item label="Belopp">12 500 kr</ds-summary-item>
      <ds-summary-item label="Förfallodag">31 december 2026</ds-summary-item>
    </ds-summary-list>
    <ds-button slot="primary" variant="primary"
               hx-post="/journeys/J-014/instances/8f3c/events/send">Skicka faktura</ds-button>
    <ds-button slot="secondary"
               hx-post="/journeys/J-014/instances/8f3c/events/edit">Redigera</ds-button>
  </ds-review-and-confirm>
</section>
```

If the `invoiceIsComplete` guard fails, the server leaves out the Send button, as it leaves out the action in JSON.

**Conventions**

- **Actions.** Each action becomes an element with `hx-post` to its URL. The response is the next step's fragment, swapped into `#journey`.
- **Forms.** Input components are form-associated custom elements, so htmx includes their values in the event request like native inputs.
- **History.** Each step carries the instance's address, so the address bar follows the stage, and reload and shared links land on the current step. A person's action that leads to another state adds a history entry, which keeps the action and its values. Going back or forward to an entry whose stage has an `enter` event the step offers sends that event; otherwise back sends the step's `back` event, and forward the entry's action again, each only when the state machine offers it on the step on screen. When none applies, the browser returns to the entry it left. A step reached by a timer or from another window replaces the entry instead. A page without JavaScript gets a redirect to the address instead.
- **Concurrency.** The step carries its `ETag` in `hx-headers`, so every event is sent with `If-Match`. A conflict returns the current step instead of applying the event.
- **Language.** The browser sends `Accept-Language` on every request, so no client code is needed for localization.
- **Focus and announcements.** After each swap, focus moves to the new step's heading so screen readers announce the change.
- **First paint.** Elements are styled as placeholders until they are defined, so the page is readable before Lit loads. On a Node runtime, Lit's server rendering can output declarative shadow DOM for a fully styled first paint.
- **Speed.** The htmx preload extension fetches the likely next step when a user hovers or focuses an action.

**Trade-offs**

- **Server round trip per step.** Every transition waits for the server. Preload hides most of it, but rich in-step interactions belong inside Lit components.
- **No offline use.** The web channel needs a connection.

### iOS and Android

The native apps read the JSON representation and render it with the design system's native components: SwiftUI on iOS, Jetpack Compose on Android. Each app has a generic journey shell that fetches a step, renders its `view` through a component registry and sends the chosen action.

| Layer | iOS | Android |
| --- | --- | --- |
| Design system components | Swift package of SwiftUI views, one per component schema | Android library of Compose composables, one per component schema |
| Models | `Codable` types generated from the component schemas | `kotlinx.serialization` classes generated from the component schemas |
| Journey shell | Fetches steps, renders the view, sends actions | Same, in Kotlin |
| Networking | `URLSession` | OkHttp or Ktor |
| Navigation | `NavigationStack`, one entry per step | Navigation Compose, one entry per step |
| Deep links | Universal Links on the instance's address | Android App Links on the instance's address |

**How the shell works**

1. Request the instance URL with `Accept: application/vnd.journey-atlas+json`, `Accept-Language` built from the user's preferred languages, and the list of component versions the app supports.
2. Decode the response and walk the `view` tree. Each node is looked up in the component registry; an unknown component renders a safe fallback and is logged.
3. When the user triggers an action, send a `POST` to its URL with the form values, then render the returned step.
4. Keep `ETag` and send `If-Match` with every event, as the web client does.

The component registry, simplified; both platforms map the same component names from the schemas:

```swift
@ViewBuilder
func render(_ node: ViewNode, actions: Actions) -> some View {
  switch node.component {
  case "ReviewAndConfirm@2": DSReviewAndConfirm(node: node, actions: actions)
  case "SummaryList": DSSummaryList(node: node)
  case "Button": DSButton(node: node, actions: actions)
  default: DSUnsupported(node: node)
  }
}
```

```kotlin
@Composable
fun Render(node: ViewNode, actions: Actions) {
  when (node.component) {
    "ReviewAndConfirm@2" -> DsReviewAndConfirm(node, actions)
    "SummaryList" -> DsSummaryList(node)
    "Button" -> DsButton(node, actions)
    else -> DsUnsupported(node)
  }
}
```

**Conventions**

- **Version negotiation.** Installed apps lag behind the server for months. The app sends the component versions it supports in a `Journey-Components` header. The server renders with versions the app knows, or returns a fallback such as an update prompt or a hand-off to the web at the instance's address. Built as described in [Component versions](Component%20versions.md).
- **System back.** The back gesture fires the step's `back` action if one exists. Otherwise the app asks whether to leave; the journey stays saved on the server either way.
- **Forms.** Field values live in the shell, keyed by each field's `bind` path, and are sent as the event body. Constraints in the props are checked on the device before sending; the server checks again.
- **Continuity.** The web renderer's addresses are registered as Universal Links and App Links. A link in an email or push notification opens the journey in the app at the step where the user left off, and the same link opens it in the browser where the app is not installed.
- **Accessibility.** After each step, focus moves to its heading so VoiceOver and TalkBack announce the change. Components support Dynamic Type and Android font scaling.
- **Speed.** The shell caches the last response per instance, shows a skeleton while loading and prefetches likely next steps.
- **Offline.** Without a connection the app shows the last cached step read-only and disables its actions until the connection returns.

**Trade-offs**

- **App store delay.** New components reach users only after an app update. Version negotiation and fallbacks keep older apps working, and pattern impact checks include the app versions still installed.
- **Platform idioms.** Components follow each platform's conventions, such as sheets on iOS and Material on Android, while the schema keeps behaviour and content identical.
- **Two native codebases.** The design system is built twice. Kotlin Multiplatform could share models and shell logic, while the components stay native; Compose Multiplatform could share the UI too, at some cost to iOS feel.

**Testing across channels.** Snapshot tests cover each component on each platform. Contract tests render every step specification on web, iOS and Android and check each result against the component schemas, which keeps the HTML and JSON renderers aligned.

## Tooling and integration

Journey Atlas links to existing systems rather than replacing them. The journey ID is the key that joins everything.

- **Journey registry.** One JSON file per journey in a repository, reviewed and versioned like code.
- **Schema registry.** Versioned component schemas; step specifications are validated against them in the editor and in CI.
- **Copy catalog.** Every copy key with its translations, a file in version one.
- **Design system.** Each step names the pattern it uses, and channel designs link back to the step. The design system lists which journeys use each pattern, so a pattern change shows its journey impact.
- **Backlog.** Epics and tickets carry the journey ID and step as a label or field, so impact is queryable.
- **Analytics.** Event names include the journey, state, transition and channel, so funnels can be built straight from the machine.
- **Tests.** Path tests are generated from the state machine so every transition is covered, and each golden and core journey has an end-to-end test named after its ID. A failing journey test shows on the health score.
- **Atlas view.** A dashboard of the portfolio by tier, health and trend, built from the registry and analytics.

Automation comes later: for example, a check that blocks a release when a golden journey's test fails, or a bot that flags records not reviewed in two sprints.
