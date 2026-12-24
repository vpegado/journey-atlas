# iOS renderer

`JourneyAtlasRenderer`: serves journeys in iOS apps, as a Swift package. It reads an engine's JSON API and draws each step with the host app's SwiftUI components, so an app can run any journey without code written for it. Like the [web renderer](../node/README.md), it holds no journey logic and no design system of its own. The plan it follows is [Native renderers](../../docs/design/Native%20renderers.md).

The package's `Package.swift` is at the root of the repository, since SwiftPM looks for one only there.

| Target | What it is |
| --- | --- |
| `JourneyAtlasCore` | The engine client, steps, and the journey's model: Foundation only, so it builds and is tested on Linux too |
| `JourneyAtlasRenderer` | The SwiftUI views: `JourneyView`, `ComponentRegistry`, `RenderContext`, notices and the fallback |

It needs iOS 17 or macOS 14.

## Using it in an app

Add the repository as a package dependency, at a release tag such as `0.9.0`, and the `JourneyAtlasRenderer` product. Register a view for each component your design system has, then show a journey:

```swift
import JourneyAtlasRenderer

var registry = ComponentRegistry()
registry.register("Button", major: 1, props: ButtonProps.self) { props, context in
  Button(props.label) { context.fire(props.action) }.disabled(!context.offers(props.action))
}
registry.register("Form", major: 3, props: FormProps.self) { props, context in
  VStack(alignment: .leading) {
    Text(props.title).font(.title).accessibilityAddTraits(.isHeader)
    context.children
    Button(props.submit.props.label) { context.fire(props.submit.props.action, values: context.values) }
  }
}

let renderer = JourneyRenderer(
  engine: URL(string: "https://atlas.example.com/atlas")!,
  registry: registry,
  webBase: URL(string: "https://example.com"),  // the web renderer: its addresses, and "Continue in the browser"
  headers: { ["Authorization": "Bearer \(await session.token())"] }
)

JourneyView(renderer: renderer, start: "J-014")
JourneyView(renderer: renderer, instance: url.absoluteString)  // from a Universal Link
```

A Universal Link or App Link is an address of the web renderer, `/{journey path}/{instance}/{stage}` under `webBase`, such as `https://example.com/identify-with-bankid/3f2a/approve`. Pass the link in as it is: the renderer opens the instance it names on the engine, which finds a journey by its path, and shows its current step whatever the stage in the link says. An engine URL, as `onInstance` gives it, opens too. Each step's `address` is where it is on the web.

### In a sheet or part of a screen

By default a journey fills the space it is given and scrolls itself, which suits a screen of its own. A journey can also sit in the app's own screens, such as in a sheet over a tab:

```swift
JourneyView(renderer: renderer, start: "J-014")
  .onInstance { saved = $0 }          // the instance's path, to open it again with instance:
  .onFinish { outcome in done = true } // once it has ended, such as "sent"
  .scrolls(false)                      // inside a screen that scrolls, sized to its step
```

- **Closing half-way.** The instance stays saved on the engine. Keep the path `onInstance` gives and open it again with `JourneyView(renderer:instance:)`; the renderer's cache shows its last step at once. Fix the path when the sheet opens rather than reading it while it is open, so learning the path does not start the journey again.
- **Back.** Back belongs to the host, as in a screen of its own: `journey.back()` fires the step's `back` action, or returns false so the sheet can close.
- **Leaving.** The host decides whether to ask before a sheet closes, for example with `interactiveDismissDisabled` until `onFinish`. The renderer does not ask, since an instance left half-way can be continued.

`ButtonProps` and `FormProps` here are this repository's generated props, in [`AtlasDesignSystem`](../../design-system/README.md#generated-code-for-ios-and-android); any `Decodable` type works.

### Sessions

When the engine's host issues [tokens](../../engines/README.md#tokens), give the renderer somewhere to keep the app's, and the journey that signs a person in:

```swift
let renderer = JourneyRenderer(engine: engine, registry: registry, sessions: KeychainSessionStore(), signIn: "J-015")
```

- **The token.** The first journey the app starts gets an anonymous session, and every request then carries its token. `KeychainSessionStore` keeps it in the Keychain, on this device only. Implement `SessionStore` to keep it elsewhere.
- **Signing in.** When a journey's step signs the person in, the engine answers with a new token, which replaces the one before.
- **When the engine does not let the person in**, because their session has ended or the journey may be someone else's, the view says so in place of the step, with a **Sign in** button. It runs the `signIn` journey in the same view, and once the person has signed in, shows the instance they asked for. `onInstance` and `onFinish` say nothing about the sign-in journey. Without `signIn`, the view only says that the session has ended.
- **Signing out.** `renderer.signOut()` ends the session, and forgets the token and the steps kept in memory. Close the journeys on screen first.

An app that signs people in on its own passes its own `headers` instead, and leaves `sessions` out. Neither the headers nor the token are sent anywhere but to the engine, whatever site a link names.

### What a component gets

Each registered view gets its decoded props and a `RenderContext`:

| Member | Meaning |
| --- | --- |
| `render(_:)`, `render(prop:)`, `children` | Draw another node, a nested component such as a form's `submit`, or the node's children, through the registry |
| `offers(_:)` | Whether an action can be fired now. Leave out or disable an action that cannot |
| `fire(_:values:auto:)` | Fire an action. `values` are fields by `bind`; `auto` marks one no person fired, such as a waiting step's check |
| `binding(_:)`, `error(_:)` | A field's value as a binding, starting from the context, and the engine's error for it |
| `binds`, `values` | The fields under this node and their values, for a form's submit |
| `value(at:)`, `formatted(_:as:currency:)` | A context value, raw or formatted for the step's language |

The engine sends a [fallback step](../../engines/README.md#fallback-steps) when the app lacks a component the step needs, even after stepping down to older versions. The renderer then says the step needs a newer version of the app, and offers **Update the app**, at the app's App Store page, and **Continue in the browser**, at the instance's address on the web when `webBase` is set. The step has no actions, and the change stream moves the app on if the step is finished in the browser. The renderer finds the App Store page itself, from the app's bundle ID with Apple's lookup service, the first time a fallback is shown, and keeps it; a build that is not in the App Store has none, and the button is left out. The app makes the same check itself, as a safety net: a node whose component or major version the registry has no view for, or whose props do not decode, shows the same fallback.

## How it works

`JourneyView` holds a `JourneyModel`, which does what the web renderer's server and `journey.js` do together:

- **Requests** carry `Accept: application/vnd.journey-atlas+json; version=1`, `Accept-Language` from the user's languages, `Journey-Channel: ios`, `Journey-Components` from the registry, `Journey-Client` with the app's bundle ID and version (or the renderer's `client`), and the host's headers. Events send field values as JSON with the step's `ETag` in `If-Match`.
- **One step on screen.** A new state replaces the step; the same state again, such as a waiting step with a new status, is updated in place. Values typed into fields last until the step changes.
- **A tap during a request** is sent once the step is updated, if the action is still offered; an automatic action is dropped.
- **Other devices and windows.** While the journey is on screen and the app is active, the view follows the instance's [change stream](../../engines/README.md#changes), and fetches the step when the stream is ahead. A fetch that finds the version on screen changes nothing.
- **Other journeys.** An instance that [went on to another journey](../../engines/README.md#going-on-to-another-journey), [called one](../../engines/README.md#calling-another-journey), or was called and has ended has no step to show, so the renderer follows its links to the instance that has, and then follows that one's changes. The host is told the new instance's path, and that a journey has finished only when it leads nowhere else.
- **Waiting steps** fire their own check at their interval, through the design system's Waiting component. An answer with the same state updates the step in place, so focus stays and the new message is announced. A check is dropped while a request is in flight or while the engine is unreachable.
- **Offline.** When a request finds the engine unreachable, a notice says so and the step's actions are disabled. When the device's network comes back, which the view follows with `NWPathMonitor`, it fetches the step at once; any answer from the engine re-enables the actions and takes the notice away.
- **Coming back to an instance.** The renderer keeps the last step of each instance it showed, in memory, in `JourneyRenderer.cache`. A view that opens the instance again shows that step at once, then fetches the current one.
- **Focus.** A new step posts a screen-changed notification, so VoiceOver starts from its top, and a notice is announced.
- **Back.** `JourneyModel.back()` fires the step's `back` action, or returns false so the host can let the person leave. The instance stays saved either way.
- **When an event fails**, the user sees what the web renderer's table says, in English or Swedish; `Messages` adds languages or changes text:

| Engine answer | The user sees |
| --- | --- |
| `412` | The current step: "This step changed on another device or in another window." |
| `422 invalid-input` | The same step, with each field's error and everything they typed |
| `422 guard-failed` | The same step and values: "Some details are missing or not valid." |
| `409 event-not-allowed`, `409 journey-finished` | The current step, with a notice |
| `401`, with `sessions` | In place of the step: "You need to sign in to continue." and **Sign in** |
| `502 invoke-failed` | The current step: "The service isn't responding." |
| Engine unreachable | The last step with a notice, and its actions disabled until a request gets through |

## Developing it

From the repository root:

```sh
swift test      # the core's tests, against a fake engine and the renderer fixtures; on macOS also the SwiftUI views'
xcodebuild build -scheme JourneyAtlas-Package -destination 'generic/platform=iOS Simulator'
```

The tests read [`conformance/renderer-fixtures/`](../../conformance/README.md#renderer-fixtures): every state of J-014 to J-017 and J-019 as the engines draw it. On Linux, the SwiftUI target builds empty and the core is tested alone; CI runs everything on macOS.
