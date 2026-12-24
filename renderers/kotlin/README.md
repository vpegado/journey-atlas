# Android renderer

`journey-atlas-renderer`: serves journeys in Android apps, as a Kotlin library. It reads an engine's JSON API and draws each step with the host app's Compose components, so an app can run any journey without code written for it. Like the [web renderer](../node/README.md), it holds no journey logic and no design system of its own. The plan it follows is [Native renderers](../../docs/design/Native%20renderers.md); the [iOS renderer](../swift/README.md) works the same way.

| Module | What it is |
| --- | --- |
| `core` | The engine client, steps and the journey's model, in package `journeyatlas.renderer`: plain Kotlin on the JVM, on OkHttp, coroutines and kotlinx.serialization |
| `compose` | The Compose views, in `journeyatlas.renderer.ui`: `Journey`, `ComponentRegistry`, `RenderScope`, notices and the fallback |

It needs Android 8.0 (API 26) or later, and compiles against API 37.2, which the Compose libraries it uses require.

## Using it in an app

Each [release](https://github.com/vpegado/journey-atlas/releases) attaches `journey-atlas-android-<version>.zip`, a Maven repository with three libraries, each with its POM and sources: `journeyatlas:core`, the engine client and model; `journeyatlas:compose`, the Compose views; and `journeyatlas:design-system`, this repository's components. Unzip it into your project and add it as a repository:

```kotlin
// settings.gradle.kts
dependencyResolutionManagement {
    repositories { maven { url = uri("journey-atlas") } }
}
// app/build.gradle.kts
dependencies { implementation("journeyatlas:compose:0.12.0") }
```

Register a composable for each component your design system has, then show a journey:

```kotlin
val registry = ComponentRegistry().apply {
    register("Button", major = 1, ButtonProps.serializer()) { props, scope ->
        Button(onClick = { scope.fire(props.action) }, enabled = scope.offers(props.action)) { Text(props.label) }
    }
    register("Form", major = 3, FormProps.serializer()) { props, scope ->
        Column {
            Text(props.title, style = MaterialTheme.typography.headlineSmall, modifier = scope.headingModifier)
            scope.Children()
            Button(onClick = { scope.fire(props.submit.props.action, scope.values) }) { Text(props.submit.props.label) }
        }
    }
}

val renderer = JourneyRenderer(
    engine = "https://atlas.example.com/atlas",
    registry = registry,
    webBase = "https://example.com",  // the web renderer: its addresses, and "Continue in the browser"
    headers = { mapOf("Authorization" to "Bearer ${session.token()}") },
)

Journey(renderer, start = "J-014")
Journey(renderer, instance = uri.toString())  // from an App Link
```

A Universal Link or App Link is an address of the web renderer, `/{journey path}/{instance}/{stage}` under `webBase`, such as `https://example.com/identify-with-bankid/3f2a/approve`. Pass the link in as it is: the renderer opens the instance it names on the engine, which finds a journey by its path, and shows its current step whatever the stage in the link says. An engine URL, as `onInstance` gives it, opens too. Each step's `address` is where it is on the web.

### In a sheet or part of a screen

By default a journey fills the space it is given, scrolls itself, and takes the system back when its step has a `back` action, which suits a screen of its own. A journey can also sit in the app's own screens, such as in a bottom sheet over a tab, with `JourneyOptions`:

```kotlin
Journey(
    renderer,
    start = "J-014",
    options = JourneyOptions(
        onInstance = { saved = it },  // the instance's path, to open it again with instance =
        onFinish = { done = true },    // once it has ended, with its outcome, such as "sent"
        scrolls = false,               // inside a screen that scrolls, sized to its step
        handlesBack = true,            // false: back leaves at once; fire model.back() yourself
    ),
)
```

- **Closing half-way.** The instance stays saved on the engine. Keep the path `onInstance` gives and open it again with `Journey(renderer, instance = ...)`; the renderer's cache shows its last step at once. Fix the path when the sheet opens rather than reading it while it is open, so learning the path does not start the journey again.
- **Back.** In a `ModalBottomSheet`, the system back fires the step's `back` action first, and otherwise closes the sheet.
- **Leaving.** The host decides whether to ask before a sheet closes. The renderer does not ask, since an instance left half-way can be continued.

`ButtonProps` and `FormProps` here are this repository's [generated props](../../design-system/README.md#generated-code-for-ios-and-android); any `@Serializable` class works.

### Sessions

When the engine's host issues [tokens](../../engines/README.md#tokens), give the renderer somewhere to keep the app's, and the journey that signs a person in:

```kotlin
val renderer = JourneyRenderer(engine, registry, sessions = KeystoreSessionStore(context), signIn = "J-015")
```

- **The token.** The first journey the app starts gets an anonymous session, and every request then carries its token. `KeystoreSessionStore` keeps it in the app's own files, encrypted with a key in the Android Keystore, and out of backups. Implement `SessionStore` to keep it elsewhere.
- **Signing in.** When a journey's step signs the person in, the engine answers with a new token, which replaces the one before.
- **When the engine does not let the person in**, because their session has ended or the journey may be someone else's, the view says so in place of the step, with a **Sign in** button. It runs the `signIn` journey in the same view, and once the person has signed in, shows the instance they asked for. `onInstance` and `onFinish` say nothing about the sign-in journey. Without `signIn`, the view only says that the session has ended.
- **Signing out.** `renderer.signOut()` ends the session, and forgets the token and the steps kept in memory. Close the journeys on screen first.

An app that signs people in on its own passes its own `headers` instead, and leaves `sessions` out. Neither the headers nor the token are sent anywhere but to the engine, whatever site a link names.

### What a component gets

Each registered composable gets its decoded props and a `RenderScope`:

| Member | Meaning |
| --- | --- |
| `Render(node)`, `RenderProp(prop)`, `Children()` | Draw another node, a nested component such as a form's `submit`, or the node's children, through the registry |
| `offers(action)` | Whether an action can be fired now. Leave out or disable an action that cannot |
| `fire(action, values, auto)` | Fire an action. `values` are fields by `bind`; `auto` marks one no person fired, such as a waiting step's check |
| `value(bind)`, `setValue(bind, value)`, `error(bind)` | A field's value, starting from the context, what was typed, and the engine's error for it |
| `binds`, `values` | The fields under this node and their values, for a form's submit |
| `valueAt(path)`, `formatted(path, format, currency)` | A context value, raw or formatted for the step's language |
| `headingModifier` | For the step's heading: marks it as one, and takes focus when a new step appears, so TalkBack announces it |

The engine sends a [fallback step](../../engines/README.md#fallback-steps) when the app lacks a component the step needs, even after stepping down to older versions. The renderer then says the step needs a newer version of the app, and offers **Update the app**, at the app's Google Play page, and **Continue in the browser**, at the instance's address on the web when `webBase` is set. The step has no actions, and the change stream moves the app on if the step is finished in the browser. The Google Play page comes from the app's package name, and is offered only when Google Play installed the app; a debug build or one from elsewhere has none, and the button is left out. The app makes the same check itself, as a safety net: a node whose component or major version the registry has no composable for, or whose props do not decode, shows the same fallback.

## How it works

`Journey` holds a `JourneyModel`, which exposes everything it shows as one `StateFlow<JourneyState>` and does what the web renderer's server and `journey.js` do together:

- **Requests** carry `Accept: application/vnd.journey-atlas+json; version=1`, `Accept-Language` from the device's locales, `Journey-Channel: android`, `Journey-Components` from the registry, `Journey-Client` when the renderer is given a `client` (`appClient(context)` gives the package name and version name), and the host's headers. Events send field values as JSON with the step's `ETag` in `If-Match`.
- **One step on screen.** A new state replaces the step; the same state again, such as a waiting step with a new status, is updated in place. Values typed into fields last until the step changes.
- **A tap during a request** is sent once the step is updated, if the action is still offered; an automatic action is dropped.
- **Other devices and windows.** While the journey is on screen and the app is started, `Journey` follows the instance's [change stream](../../engines/README.md#changes), and fetches the step when the stream is ahead. A fetch that finds the version on screen changes nothing.
- **Other journeys.** An instance that [went on to another journey](../../engines/README.md#going-on-to-another-journey), [called one](../../engines/README.md#calling-another-journey), or was called and has ended has no step to show, so the renderer follows its links to the instance that has, and then follows that one's changes. The host is told the new instance's path, and that a journey has finished only when it leads nowhere else.
- **Waiting steps** fire their own check at their interval, through the design system's Waiting component. An answer with the same state updates the step in place, so focus stays and TalkBack reads the new message. A check is dropped while a request is in flight or while the engine is unreachable.
- **Offline.** When a request finds the engine unreachable, a notice says so and the step's actions are disabled. When the device's network comes back, which `Journey` follows with `ConnectivityManager`, it fetches the step at once; any answer from the engine re-enables the actions and takes the notice away. The library declares `ACCESS_NETWORK_STATE` for this, which apps get merged into their manifest.
- **Coming back to an instance.** The renderer keeps the last step of each instance it showed, in memory, in `JourneyRenderer.cache`. A view that opens the instance again shows that step at once, then fetches the current one.
- **Back.** The system back fires the step's `back` action when the engine offers one; otherwise it goes to the host, as usual. The instance stays saved either way.
- **Notices** are live regions, so TalkBack reads them at once.
- **When an event fails**, the user sees the same as on iOS and the web; see the [iOS renderer](../swift/README.md#how-it-works) for the table. `Messages` adds languages or changes text.

Summaries are formatted with `java.text` and `java.time`, which on Android are backed by ICU, so they match the web's `Intl` output.

## Developing it

```sh
cd renderers/kotlin
./gradlew build     # the core's and the views' tests, lint, and the library's jar and AAR
```

It needs a JDK and the Android SDK, with `ANDROID_HOME` set; the wrapper fetches Gradle. The tests run on the JVM, with no emulator: the core's against OkHttp's `MockWebServer` and the [renderer fixtures](../../conformance/README.md#renderer-fixtures), every state of J-014 to J-017 as the engines draw it.
