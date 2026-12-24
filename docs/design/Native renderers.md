# Native renderers

[← Overview](Overview.md)

A feature plan, delivered in v0.13.0: renderer libraries for iOS, in Swift, and Android, in Kotlin, that do for apps what the [web renderer](../../renderers/node/README.md) does for browsers. Each reads an engine's JSON API and draws every step with the host app's own design system, so an app can run any journey without code written for that journey. The plan also covers this repository's own native design system and a sample app on each platform, which the libraries need to be shown working. [Channel renderers](Architecture.md#ios-and-android) in Architecture describes the target; this plan says how to get there from what exists today, and where it differs.

## Goals

- **Same behaviour as the web renderer.** Actions, field values, `ETag` and `If-Match`, waiting steps, change streams, error notices and focus all work the way they do on the web, so a journey behaves the same in every channel.
- **Libraries, not apps.** Like the web renderer, each library holds no journey logic, no journey-specific code and no design system of its own. The host app gives it a component registry, and adds its own authentication, deep links and navigation around it.
- **Native feel.** Components are SwiftUI views and Compose composables that follow each platform's conventions, built from the same [tokens](../../design-system/tokens/tokens.json) and [component schemas](../../schemas/components/) as the web components.
- **Accessible.** VoiceOver and TalkBack announce each new step, every field has a label, and text scales with Dynamic Type and Android font scaling, to the same WCAG 2.2 AA bar as the web.
- **Tested like the rest.** Each library is tested against a fake engine, each design system against every state of J-014 and J-015, and each sample app end to end against the Node engine.

## Not in scope

- **Kotlin Multiplatform or Compose Multiplatform.** See [Shared code or not](#shared-code-or-not).
- **Offline journeys.** Apps show the last step read-only when offline, as Architecture says, but nothing is queued to send later.
- **Push notifications.** A notification can carry an instance's address, which opens through deep links; sending them belongs to the host.
- **Version negotiation in the engines.** The `Journey-Components` header from Architecture needs a contract change in all three engines. The libraries send it from the start, so the engines can use it later; see [Later](#later). It has since been built: see [Component versions](Component%20versions.md).
- **Opening the BankID app from J-015.** Identifying on the same device needs a component that opens another app with a start token. J-015 stays on the web for now; the pilot journey for both apps is J-014.

## What exists today

- **The engine's API is enough.** The [representation](../../engines/README.md#representation) holds the state, the view with every copy key resolved, the context, the available actions with their URLs, and links. The `Journey-Channel` header already selects copy variants and records the channel, so `ios` and `android` need no change in the engines. [Changes](../../engines/README.md#changes) streams versions as server-sent events.
- **The component schemas** in `schemas/components/` are the contract, with a version per component. Views name a component with its major version, such as `ReviewAndConfirm@2`.
- **The design system** has tokens and a web package. Its open items already list SwiftUI and Compose libraries.
- **Journeys.** J-014 lists `web`, `ios` and `email` as channels, J-015 only `web`. Engines record the channel but do not enforce the list.

## Layout in the repository

The new folders follow the web's:

| Folder | What it is | Web counterpart |
| --- | --- | --- |
| `renderers/swift/` | Swift package `JourneyAtlasRenderer`: the `JourneyAtlasCore` target with the engine client and the journey's model, Foundation only, and the SwiftUI views on it | `renderers/node/` |
| `renderers/kotlin/` | Android library `journey-atlas-renderer`: the same in Kotlin, as a `core` JVM module and a `compose` module | `renderers/node/` |
| `design-system/ios/` | Swift package `AtlasDesignSystem`: the tokens as Swift, one SwiftUI view per component, its registry, and a gallery | `design-system/web/` |
| `design-system/android/` | Android library `atlas-design-system`: the same in Compose | `design-system/web/` |
| `hosts/ios/` | Sample app on both packages, for J-014 against a local engine | `hosts/web/` |
| `hosts/android/` | The same app for Android | `hosts/web/` |

Swift Package Manager only finds a package whose `Package.swift` is at the root of a repository. So `Package.swift` sits at the root, with targets whose sources are in `renderers/swift/` and `design-system/ios/`. Apps then depend on the repository URL, and SwiftPM reads the release tags `vX.Y.Z` as versions, with no other publishing step. Android has a Gradle build in each of its folders, and `hosts/android` includes the two libraries as builds of its own.

## The libraries

Both libraries have the same parts, named alike, so a reader of one can find their way in the other.

### Engine client

| | iOS | Android |
| --- | --- | --- |
| HTTP | `URLSession` with `async`/`await` | OkHttp, with coroutines |
| JSON | `Codable` | `kotlinx.serialization` |
| Change stream | `URLSession.bytes(for:)`, read line by line | `okhttp-sse` |

Every request sends:

- `Accept: application/vnd.journey-atlas+json; version=1`
- `Accept-Language` built from the user's preferred languages, in order, with weights
- `Journey-Channel: ios` or `android`
- `Journey-Components`, every component and major version in the host's registry, such as `Button@1, ReviewAndConfirm@2`. Engines draw each step in versions the app has, as [Component versions](Component%20versions.md) describes.
- `Journey-Client`, the app and its version, such as `com.example.atlas/1.4.0`, so the engines record which apps fall behind; added with [Component versions](Component%20versions.md).

The host can add headers to every request, such as its own `Authorization`, through a function it passes in. When the engine's host issues [tokens](../../engines/README.md#tokens), the library carries them instead: the app gives it a `SessionStore`, with the Keychain or the Android Keystore behind it. The client starts an anonymous session with the first journey, sends its token, and replaces it with the one the engine answers with when a step signs the person in. Headers and token go only to the engine's own site, whatever a link names.

Links in representations are paths, so the client resolves them against the engine's URL, as the web renderer does with `basePath`.

### Views as data

The view tree is decoded generically, not into one type per component: a node is `component`, `props` as JSON, and `children`. The library does not know which components exist, so a host with its own design system needs no change in it.

The host's registry maps a component name and major version, such as `SummaryList@2`, to a view. A node that names no major version, such as `Button`, means whatever the schema's version is now, as the engines read it; the registry draws it with the newest major it has for that name, and `Journey-Components` tells the engine which that is. The design system's components decode their own props into typed models.

**Typed props from the schemas.** A script reads `schemas/components/` and writes one `Decodable` struct per component for Swift and one `@Serializable` class for Kotlin, into each design system, with a nested component as `Nested<ButtonProps>` and a list of every component and major version for `Journey-Components`. It runs in the design system's Node tooling, next to the script that writes `components.md`, and its tests fail when the generated files are out of date, as the docs' do. Copy props arrive already resolved, so a `text` prop is a `String`; a context path stays a `String` the component reads from the context.

**Unknown components.** A node the registry has no view for is drawn with a fallback the host can replace, and logged. The default fallback says the step needs a newer version of the app and offers to continue in the browser, at the instance's web URL, when the host gives the base URL of its web renderer. The step's actions are left out, so no one sends an event from a step they cannot see.

### The journey view

One view, `JourneyView` in SwiftUI and `Journey()` in Compose, takes an instance's address or URL, or a journey to start with an optional initial context, and shows its current step.

- **In the host's screens.** The view fills its space and scrolls by default, as a screen of its own. It can also sit in a sheet or part of a screen, with `onInstance`, `onFinish` and `scrolls`, as under [Decisions](#decisions).
- **One step on screen.** The view shows the current step only, and replaces it with the next. It does not push a screen per step: a step left behind is out of date, and the engine owns where back leads. This differs from Architecture's "one navigation entry per step"; the host can still put the whole journey on its own navigation stack.
- **Back.** On Android, the system back fires the step's `back` action if it has one, and otherwise goes to the host as usual. On iOS, back belongs to the host's navigation, so the host calls the model's `back()`, which fires the action or answers that there is none, and the host decides whether to leave. The instance stays saved on the engine either way.
- **Actions.** Each component fires actions through one callback, `ActionHandler`, with the action's name, a form's values and whether a person fired it. That is the design system's `ds-action` on the web. The view posts the event with `If-Match` and the values as JSON, keyed by each field's `bind`, and shows the answer.
- **Actions not offered.** A button whose action is not in the representation's `actions`, because its guard fails, is left out, as on the web.
- **Fields** start from the values in the context, so going back to edit shows what was entered. Their values live in the view's form state, keyed by `bind`, until the step changes. Required fields and input types are checked on the device before sending; the engine checks again.
- **Summaries** read a context path and format it for the step's locale, `Content-Language`: `number`, `currency` and `date`, with `FormatStyle` on iOS and `java.text` and `java.time` on Android, which Android backs with ICU, so they match the web's `Intl` output. The Android core uses them so it runs on a plain JVM.
- **Waiting steps.** A waiting component fires its action on its own at its interval, while the view is on screen and the app is in the foreground. When the answer is the same step again, the view updates it in place: the status message is announced, focus stays, and the QR code changes without a flash. A new step replaces the old one, so no field carries over.
- **Clicks during a request.** An automatic check can be dropped while a request is in flight; a tap, such as Cancel during a check, is kept and sent once the step is updated, if the action is still offered.
- **Other windows and devices.** While the view is on screen and the app in the foreground, it listens to the instance's change stream, and fetches the step when the stream is ahead of the `ETag` it shows. A fetch that finds the version already shown changes nothing, so a notice or what the person was typing stays. In the background the stream is closed; it opens again when the app returns, and its first event catches the view up. A finished journey needs no stream. iPad and Android windows that show the same instance follow each other this way.
- **Offline.** When the engine cannot be reached, a notice says so above the step, and the step's actions are disabled until a request gets through. The view also follows the device's network, with `NWPathMonitor` on iOS and `ConnectivityManager` on Android, and fetches the step as soon as the network comes back, so the actions return without waiting for the change stream to reconnect. The last representation is kept in memory per instance, in the renderer, so opening the instance again shows it at once and then checks for a newer version.
- **Loading.** The first fetch shows the host's placeholder, by default a progress indicator, after a short delay so a fast answer shows no flash.

### When an event fails

The same table as the [web renderer's](../../renderers/node/README.md#when-an-event-fails), with the renderer's own messages in English and Swedish, worded for an app where the web's speak of tabs, which the host can add to or change:

| Engine answer | The user sees |
| --- | --- |
| `412`, another device or window moved on | The current step: "This step changed on another device or in another window." |
| `422 invalid-input` | The same step, with each field's error in their language and everything they typed |
| `422 guard-failed` | The same step and values: "Some details are missing or not valid." |
| `409 event-not-allowed`, `409 journey-finished` | The current step, with a notice |
| `401`, with sessions | In place of the step: "You need to sign in to continue.", with a button that runs the host's sign-in journey in the same view and then shows the instance asked for |
| `502 invoke-failed` | The current step: "The service isn't responding." |
| Engine unreachable | The last step, read-only, with a notice |

### Focus and announcements

- **iOS.** After a new step appears, the view posts `UIAccessibility.Notification.screenChanged` with the step's heading, which components mark with `.accessibilityAddTraits(.isHeader)` and a focus binding through `@AccessibilityFocusState`. A notice is announced with `.announcement`.
- **Android.** The step's heading gets `semantics { heading() }` and is focused with a `FocusRequester` after each new step. A waiting step's message is a polite `liveRegion`, and notices are assertive.
- In both, an in-place update of the same step does not move focus.

### The host's side

What a host app writes to run journeys, in each platform's form:

```swift
let renderer = JourneyRenderer(
  engine: URL(string: "https://atlas.example.com/atlas")!,
  registry: AtlasDesignSystem.registry,
  webBase: URL(string: "https://example.com/atlas"),   // the web renderer, for addresses and "continue in the browser"
  headers: { ["Authorization": "Bearer \(await session.token())"] }
)

JourneyView(renderer: renderer, start: "J-014")
JourneyView(renderer: renderer, instance: url)           // from a Universal Link
```

```kotlin
val renderer = JourneyRenderer(
  engine = "https://atlas.example.com/atlas",
  registry = AtlasDesignSystem.registry,
  webBase = "https://example.com/atlas",
  headers = { mapOf("Authorization" to "Bearer ${session.token()}") },
)

Journey(renderer, start = "J-014")
Journey(renderer, instance = uri)                         // from an App Link
```

Deep links are the host's: it registers Universal Links and App Links on the web renderer's addresses, as [Architecture](Architecture.md#channel-renderers) says, and passes the URL in. A link is an address, `/{journey path}/{instance}/{stage}` under `webBase`, such as `https://example.com/atlas/identify-with-bankid/3f2a/approve`. The library turns it into the instance's URL on the engine, `/journeys/identify-with-bankid/instances/3f2a`, since the engine finds a journey by its path as by its id. The stage in the address only says where the instance was: the view shows the current step. The engine's own instance URLs, as `onInstance` gives them, open as before.

Each `Step` has its `address`, which "Continue in the browser" opens under `webBase`. A host that drives `JourneyModel` itself can read the address from its step for more, such as `NSUserActivity.webpageURL` for Handoff, or a share sheet; the views do not hand it out yet.

## The design systems

`design-system/ios` and `design-system/android` implement every component in `schemas/components/`, 13 today.

- **Tokens.** A script turns `tokens.json` into Swift and Kotlin: colours for the light and dark themes, which follow the system, and type, space, radius and motion. They are plain values with no SwiftUI or Compose types, so they build anywhere, and the components turn them into colours and fonts. Type sizes become text styles that scale with the user's setting, not fixed points. The web build's contrast test reads the same file, so no pairing below AA reaches an app.
- **Platform idioms.** Components keep each schema's content and behaviour, in the platform's form: Material 3 on Android, the system's controls on iOS. `DateField` uses the system date picker; `ReviewAndConfirm` and `Confirmation` are full screens; a `Notice` with an action stays inline.
- **QR codes.** iOS draws them with Core Image's `CIQRCodeGenerator`. Android has no QR encoder of its own, so it uses ZXing's `core` module, pinned to an exact version.
- **Gallery.** Each design system has a gallery view, `AtlasGallery`, with every step it is given drawn in the design system and the action each one fires. The sample apps show it with the renderer fixtures, every state of J-014 and J-015; the snapshot tests draw the same steps in both themes and at the largest text size. It is a view rather than an app target because SwiftPM cannot make an iOS app, so the sample apps host it.
- **The mapping reference.** `components.md` says how iOS and Android draw each component, from `native-mapping.json`, one line per platform under each component rather than more columns, so its tables stay readable. Each platform's tests check that its registry has exactly the components the file lists.

## Shared code or not

Kotlin Multiplatform could share the engine client, form state and error handling between the two libraries, and Architecture names it as an option. This plan builds each library natively instead:

- **The shared part is small.** HTTP with headers, `ETag`, a change stream, form values by `bind`, and a table of errors: a few hundred lines on each platform, with most of the size in views, which stay native either way.
- **Swift developers get a Swift API.** A Kotlin framework's `suspend` functions and flows reach Swift through generated wrappers, and an iOS host would need the Kotlin toolchain to build.
- **One behaviour is kept by tests, not by shared code.** Both libraries run the same scenarios against the same fixtures; see [Tests](#tests). If the two drift in ways the tests miss, moving the client to Kotlin Multiplatform later changes nothing a host sees.

## Tests

- **Fixtures from the engine.** A script calls the [preview endpoint](../../engines/README.md#inspector) for every state of J-014 and J-015, with each example and in each locale, and writes the representations to [`conformance/renderer-fixtures/`](../../conformance/README.md#renderer-fixtures), one per channel. Both libraries and both design systems read these. When a journey changes, running the script again updates them. The conformance runner checks them on every engine, so CI fails if they are out of date, and they also show that the three engines draw every state alike.
- **Library tests** against a fake engine: `URLProtocol` stubs on iOS, OkHttp's `MockWebServer` on Android. They cover the request headers, actions with values and `If-Match`, each row of the error table, waiting steps updating in place, a tap kept during a check, the change stream, offline, and unknown components.
- **Design system tests.** Every fixture renders with no fallback and with every offered action present, which is Architecture's contract test across channels. Snapshot tests of one step per state of J-014 and J-015, which together use every component, in both themes and at the largest text size: [swift-snapshot-testing](https://github.com/pointfreeco/swift-snapshot-testing) on an iPhone simulator, [Paparazzi](https://github.com/cashapp/paparazzi) on Android, which runs on the JVM with no emulator. Paparazzi is at a 2.0 alpha, the first release that supports AGP 9.
- **Accessibility.** `performAccessibilityAudit()` in XCUITest on iOS, on every step of the end-to-end run and on one state of each step in the gallery. On Android, Compose UI tests under Robolectric walk the semantics tree of every state in the gallery: each control has a name, is drawn at least 24dp each way, WCAG 2.2's AA minimum, and has a 48dp tap area, and a step's title is a heading. The Accessibility Test Framework's own checks found nothing under Robolectric, even on a screen broken on purpose, so the tests check the tree themselves; contrast comes from the tokens and shows in the snapshots.
- **End to end.** Each sample app runs J-014 from start to `invoice-sent` against the Node engine, as `hosts/web`'s test does: on iOS in the simulator on a macOS runner, with Postgres from Homebrew; on Android under Robolectric on the JVM, which needs no emulator and runs the same Compose UI test on a developer's machine and in CI.

## Build, CI and releases

- **Toolchains.** iOS needs Xcode, so it builds only on macOS: in CI on GitHub's macOS runners, locally on a Mac. Android builds anywhere with a JDK and the Android SDK, including on Linux. Gradle and the Android Gradle Plugin use a Gradle wrapper and a JDK toolchain, so `mise.toml` gains no Android-specific tool.
- **Minimum versions.** iOS 17, for `@Observable` and the accessibility audit. Android API 26, for `java.time` without desugaring, which covers almost every device in use. The Android library compiles against API 37.2, which the current Compose libraries require.
- **Dependencies** are pinned to exact versions, as the web renderer pins dagre. The iOS library uses no third-party package; the Android library uses OkHttp, `kotlinx.serialization`, coroutines and the Compose libraries through one BOM.
- **CI.** The Build workflow gains `iOS` on `macos-15` and `Android` on `ubuntu-24.04`. Each builds its renderer, design system and sample app, and runs their tests. The end-to-end tests run in the same jobs, after the unit tests.
- **Versions.** The Android libraries' version is in `renderers/kotlin/gradle.properties` and `design-system/android/gradle.properties`, added to release-please's `extra-files`. Swift packages take their version from the tag, so nothing is bumped for iOS.
- **Releases.** The Release workflow attaches the Android libraries to each release as `journey-atlas-android-<version>.zip`, a Maven repository with the core's jar, the Compose views' and the design system's AARs, and their POMs and sources. iOS needs no asset: the tag is the release. Publishing to Maven Central is an [open question](#open-questions).
- **Commit scopes.** `ios` and `android` join the allowed scopes in `AGENTS.md`, `CONTRIBUTING.md` and the PR title workflow.

## Delivery

Each step is one pull request that passes on its own. The two platforms can be built side by side once step 1 is merged; steps 2–6 are listed for iOS and Android together, but each platform's part can land as its own pull request.

| # | Change | Scope | Areas |
| --- | --- | --- | --- |
| 1 | Commit scopes; renderer fixtures from the preview endpoint, with the script and its check on every engine. The folders and CI jobs come with the first code on each platform | `build` | `AGENTS.md`, `CONTRIBUTING.md`, `.github/`, `conformance/` |
| 2 | Tokens as Swift and Kotlin, and props models generated from the schemas, with their freshness checks | `feat(design-system)` | `design-system/` |
| 3 | The libraries: engine client, view decoding, registry, journey view, actions, form state, error notices, focus; tests against a fake engine | `feat(ios)`, `feat(android)` | `Package.swift`, `renderers/swift/`, `renderers/kotlin/` |
| 4 | Every component in SwiftUI and Compose, the galleries, the contract and snapshot tests, and the mapping columns in `components.md` | `feat(design-system)` | `design-system/ios`, `design-system/android` |
| 5 | Waiting steps, change streams and offline | `feat(ios)`, `feat(android)` | `renderers/swift/`, `renderers/kotlin/` |
| 6 | Sample apps with J-014 end to end and the accessibility checks; `android` added to J-014's channels; releases attach the Android libraries. The iOS app is an XcodeGen project, so no Xcode project is committed | `feat(hosts)` | `hosts/ios`, `hosts/android`, `journeys/`, `.github/`, `release-please-config.json` |

The steps were merged as #18, #19, #21, #23, #25 and #27. Journeys in a sheet or part of a screen followed from the decisions below (#29).

No step changes the engines' contract, so none is breaking. Steps 3 and 4 can each be built against the fixtures from step 1 without the other: the library with a small test registry, like the web renderer's `acme-*` fixture, and the design system with a renderer stub.

## Later

- **Version negotiation.** Engines read `Journey-Components` and draw a step with component versions the app knows, or answer with a fallback step, as Architecture describes. Built as [Component versions](Component%20versions.md), in v0.15.0 to v0.20.0.
- **J-015 on native.** A component that opens the BankID app with the order's start token and returns to the journey, and `ios` and `android` in J-015's channels.
- **Previews in the apps.** The galleries render any journey's states from the preview endpoint with its examples, which is the inspector's "Other channels" item in [Journey inspector](Journey%20inspector.md#later).
- **Prefetching** likely next steps, as Architecture's "Speed" convention suggests, once there is data on where steps are slow.
- **Kotlin Multiplatform** for the client, if the two libraries drift.

## Decisions

- **Android libraries are attached to each release,** as `journey-atlas-android-<version>.zip`, and not published to Maven Central or GitHub Packages for now.
- **A journey can sit inside the app's own screens,** such as a sheet over a tab, as well as on a screen of its own. Both views take the same options: `onInstance` gives the instance's path, so a journey closed half-way can be opened again; `onFinish` gives the outcome once it has ended; and `scrolls` turns off the view's own scrolling, to place it inside a screen that scrolls. On Android, `handlesBack` leaves the system back to the host. Back on iOS and the prompt before leaving stay the host's, as on a screen of its own. The sample apps show J-014 in a sheet.

## Open questions

1. **Which journey after J-014?** J-015 needs the BankID component above; a new journey made for native could show something the web cannot.
