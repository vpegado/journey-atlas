# Component versions

[← Overview](Overview.md)

A feature plan, delivered in v0.15.0 to v0.20.0: keep apps that lag behind the design system working, by letting engines draw each step with component versions the app knows. Installed apps update weeks or months after a release, and some never do, while journeys and the design system change on the server every day. Version negotiation, under [iOS and Android](Architecture.md#ios-and-android) in Architecture, names the idea; the [native renderers plan](Native%20renderers.md#later) left it for later. This plan says how to build it from what exists today.

## Goals

- **Old apps keep working.** An app draws every step it can, with the component versions it has, for as long as those versions are supported.
- **Journeys are written once,** against the latest components. Nobody writes a second view for old apps.
- **No dead ends.** A step an app cannot draw says why and offers a way on: update the app, or continue in the browser on the same instance.
- **Known reach.** Before a version is retired, the data says how many people still use it.
- **Checked before release,** in CI, rather than found in the field.

## Not in scope

- **One version for the whole journey.** Journeys change daily in copy, flow and guards, and all of that is drawn on the server and reaches old apps with no update. Only components need an app update, so components are what is negotiated. The journey's own `version` keeps its meaning for instances and history.
- **A minimum app version.** The components an app sends say what it can draw, which is what matters. An app too old for any step still gets the fallback below.
- **Separate views per state for old apps,** written by hand. See [Later](#later).
- **Versioning the representation itself.** The media type and its `version` parameter, from Architecture, cover a change to the JSON around the view. Nothing here needs one.

## What exists today

- **Views name a component with its major version,** such as `Form@3`; a nested component may leave it out, such as `Button`. Component schemas in `schemas/components/` carry a semantic version, such as `3.3.0`.
- **Engines keep one version of each component.** Each schema file is the current version, and a view that names any other major is refused when its journey loads: `Form@2 is not available`. So a new major version moves every journey to it at once, and the previous version's schema is gone.
- **Apps send what they can draw.** Both native renderers send `Journey-Components: Button@1, Confirmation@1, DateField@2, …`, from the design system's generated `atlasComponents`. Engines ignore the header. The web renderer sends none: it is deployed with the host and its design system, so it is never behind.
- **Apps fall back on their own.** A step with a component or major version the app's registry lacks shows "This step can't be shown in the app" and offers to continue in the browser, which opens the same instance.
- **Unknown props are ignored** by the generated props on both platforms, so a new optional prop does not break an old app.
- **Unknown enum values are not.** The generated enums, such as a button's `variant`, fail to decode a value they do not know. A new variant breaks every step that uses it, in every app released before it.
- **Analytics records the channel,** from `Journey-Channel`, but not which app or which components.
- **No app is in a store yet.** What old apps must understand can still be built into the first release, which is the reason to start now.

## How a step is drawn

For each request with `Journey-Components`, the engine draws the step as today, with copy resolved, then fits its view to the app:

1. **Each node the app knows** stays as it is.
2. **A node at a major version the app lacks** is downgraded, one major at a time, with the downgrades its schemas declare, until it reaches a version the app has. The result is checked against the older schema, as a view is checked when its journey loads.
3. **A node that cannot be downgraded,** because the app has no version it can reach, or the component is new, makes the whole step a fallback step. Part of a step is never left out: a missing field or button would change what the person agrees to.

A request without the header gets the latest versions, as today, so the web renderer, `curl` and every existing test see no change. Answers to a request with the header carry `Vary: Journey-Components`. The `ETag` stays the instance's version: two apps that see the same version differently still send events against the same state.

### Downgrades

A new major version of a component declares in its schema how to turn its props into the version before, as data, so all three engines apply the same rules:

```json
{
  "component": "Form",
  "version": "4.0.0",
  "downgrade": {
    "to": 3,
    "rename": { "heading": "title" },
    "drop": ["layout"],
    "values": { "density": { "compact": "regular" } }
  }
}
```

- **`rename`** moves a prop to its old name. **`drop`** leaves out a prop the old version does not have, only one that changes how the step looks: a downgrade that would drop an action, a `bind` or required text is refused when the schema loads. **`values`** maps an enum value the old version does not have to one it does. Children need no rules of their own: a child the old version does not allow fails the check against the older schema, which makes the step a fallback.
- **A major version that cannot be expressed** this way declares `"downgrade": { "none": "<why>" }`. A step that uses it reaches older apps only as a fallback.
- **Previous majors are kept,** each in its own file, `schemas/components/Form@3.json` beside the current `Form.json`, until they are retired. Engines load them all, so a view may name any kept major, and a downgrade always has a schema to check against.

### The fallback step

A fallback step is part of the representation, not a component, so every app version understands it:

```json
{
  "state": "create-invoice",
  "view": null,
  "fallback": { "reason": "update", "components": ["Form@4"] },
  "actions": {},
  "links": { "self": { "href": "/journeys/J-014/instances/7f3a" } }
}
```

- **The renderers** draw it with their own messages, in English and Swedish: "This step needs a newer version of the app", with **Update the app**, to the app's page in its store, and **Continue in the browser**, at the same instance on the web, as the client-side fallback does today. Neither button sends an event.
- **No actions are offered,** so nothing can be sent from a step the person cannot see. The instance waits, and its change stream still runs: if the person finishes the step in the browser, the app moves on to the next one.
- **Store links are the renderer's.** The Android renderer opens the app's Google Play page from its own package name. The iOS renderer finds the app's App Store page from its bundle ID with Apple's lookup service, when a fallback is first shown, and keeps it for the session. Hosts set nothing. Where no page is found, such as a build that is not in a store, the button is left out and the browser remains.
- **The timeout pauses.** While a step is a fallback, the journey's timeout stops running, so updating the app does not abandon the journey. See [Pausing the timeout](#pausing-the-timeout).
- **The app's own check stays,** as a safety net for a step drawn with a header that did not match what the app has, such as from a cache.

### Pausing the timeout

A journey's timeout, its `anyState` timer such as J-014's 30 days, runs from the last transition. A fallback step pauses it:

- **Pause.** When the engine answers with a fallback step, it stops the instance's timer and keeps the time left. This is a write on a read, but only of the timer: the instance's version, `ETag`, context and history do not change, and a repeated fallback changes nothing more.
- **Resume.** The timer runs again, with the time it had left, as soon as the instance is drawn without a fallback in any channel, such as in the browser or in the updated app, since the person can then go on. An event resets it as it does today.
- **A limit.** A pause lasts at most `FALLBACK_PAUSE_MAX_MS`, by default 30 days, after which the timer runs again with the time it had left. An instance whose person never updates still ends.
- **Per timer.** A timer that stands for a deadline outside the journey sets `"pausesOnFallback": false`. J-015's 10 minutes follow the BankID order's own expiry, which no pause can extend, so J-015 sets it.
- **In health,** paused time is left out of a step's duration, and an abandonment after a fallback is reported apart from the journey's own.

## Minor versions stay safe

Negotiation only covers major versions, so a minor version must not break any app that has the major:

- **Enum values.** Every enum prop in a component schema names a `fallback` value, such as a button's `variant` falling back to `secondary`. The generated decoders on iOS and Android read an unknown value as that one, so adding a value is a minor change. An enum with no fallback is checked like any other: adding a value to it is a major change.
- **A schema change check** in the design system's tests compares each changed schema with the one on `main`, and refuses a minor or patch bump for a change old apps cannot read: a removed or renamed prop, a new required prop, a changed type, a narrowed list of children, a removed enum value, or a new value in an enum with no `fallback`. A major bump must declare a `downgrade`, or `"downgrade": { "none": "<why>" }`.

## Knowing who is behind

- **The app says who it is.** The renderers send `Journey-Client: <app>/<version>`, such as `com.example.atlas/1.4.0`: on iOS the app's bundle ID and version by default, on Android what the host passes, with `appClient(context)` giving the package name and version name. Engines record it with the channel on history entries and analytics events, as `client`.
- **Fallbacks are recorded** as analytics events with `event: "fallback"`, the state, the client and the components that caused it, once per pause rather than on every read. Health leaves an instance that ended without success after a fallback out of the journey's effectiveness, and the time a step was a fallback out of its efficiency, and reports per journey how many instances were shown one and how many of those were left behind, so a journey whose new step strands old apps shows up.
- **Retiring a version is a decision people make,** not a rule the system applies: see [Decisions](#decisions). The share of requests that still need a kept major, from `client` and the fallback events, informs it. Retiring deletes the major's schema file and its downgrade in a pull request, and apps that still need it get the fallback. The apps keep the old views registered until then, as the design system's rules already say.

## Checked in CI

- **The oldest supported app.** `design-system/supported.json` lists, per platform, the components of the oldest app version still supported. The renderer fixtures gain a second set, drawn with that list as `Journey-Components`, kept under `oldest/` only where it differs from the first. The design system's tests on each platform check that every step of a journey offered there names only those components, or is an accepted fallback.
- **Release order.** A journey that uses a major version the oldest supported app cannot reach, by a downgrade, fails the host's validation (`npm run validate`, `mix atlas.validate`, `--validate`) in CI, with the steps it affects. The journey can wait for the apps, or `supported.json` can accept the fallback for that step, with why. Only journeys that list the platform in `channels` are checked. The engines give hosts the steps an app cannot reach, as `unreachable` in their libraries.
- **Conformance.** A test component with three kept majors and their downgrades, in `conformance/`, covers each rule above on all three engines.

## Delivery

Each step is one pull request that passes on its own. Steps 1 and 4 matter most before the first store release, since they change what old apps understand. All are merged.

| # | Change | Scope | Areas |
| --- | --- | --- | --- |
| 1 | Enum `fallback` values in the component schemas, the generated iOS and Android decoders that use them, and the schema change check | `feat(design-system)` | `schemas/`, `design-system/`, `.github/` |
| 2 | Previous majors kept as `<Name>@<major>.json` and loaded by every engine; views may name any kept major | `feat(engines)` | `engines/`, `conformance/`, `schemas/` |
| 3 | `Journey-Components` read by every engine, downgrades declared in schemas and applied per node, `Vary: Journey-Components` | `feat(engines)` | `engines/`, `conformance/`, `schemas/component.schema.json` |
| 4 | The fallback step: `fallback` in the representation, the paused timeout with `FALLBACK_PAUSE_MAX_MS` and `pausesOnFallback`, and both native renderers drawing it with their store links; the web renderer ignores it, since it never sends the header | `feat` | `engines/`, `conformance/`, `journeys/J-015.json`, `renderers/swift/`, `renderers/kotlin/` |
| 5 | `Journey-Client`, the `client` field, fallback events, and fallbacks in health | `feat(engines)` | `engines/`, `conformance/`, both native renderers |
| 6 | `supported.json`, the second fixture set, the contract tests against it, and the release-order check in host validation, with `unreachable` in the engines' libraries | `feat` | `design-system/`, `conformance/`, `hosts/` |

The steps were merged as #31, #33, #35, #37, #40 and #44, each released on its own, as v0.15.0 to v0.20.0.

None of these is breaking. A request without `Journey-Components` is drawn as today; `fallback` and `client` are new fields; a journey file that is valid today stays valid.

## Later

- **Views per state for old apps,** written by hand for a redesign too large for a downgrade, chosen by the same negotiation.
- **Downgrades in code,** in the host's design system, if data cannot express a common change.
- **Design tokens over the API,** so a new colour or size reaches old apps. Tokens are compiled into the apps today, which suits a brand that changes rarely.
- **Showing reach in the inspector:** which kept majors each journey still depends on, and the share of requests on each.

## Decisions

- **Retiring a version is managed by hand.** There is no automatic support window: whoever owns the design system decides when a kept major goes, from the data above, and removes it in a pull request. `supported.json`, the oldest supported app, is changed the same way.
- **A fallback step pauses the journey's timeout,** within a limit, and a timer can opt out: see [Pausing the timeout](#pausing-the-timeout).
- **Store links are handled by the renderers,** with no setting in the host: see [The fallback step](#the-fallback-step).
