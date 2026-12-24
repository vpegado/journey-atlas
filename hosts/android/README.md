# Android sample app

An app that runs [J-014](../../journeys/J-014.md), sending an invoice, against an engine, drawn with this repository's [design system](../../design-system/README.md#using-the-ios-and-android-components), and shows the design system's gallery with every state of J-014 to J-017. The invoice opens in a sheet over the app's own screen: closed half-way, it can be continued where it was, and once sent, the next one starts afresh. It is also what a host app writes to run journeys: one `JourneyRenderer` and one `Journey` call, in [`SampleApp.kt`](app/src/main/kotlin/journeyatlas/sample/SampleApp.kt).

It builds the [Android renderer](../../renderers/kotlin/README.md) and the design system from this repository, as an included build, and shares their version catalog.

## Running it

Start Postgres and the Node host from the repository root, then install the app on an emulator, which reaches the computer it runs on at `10.0.2.2`:

```sh
engines/postgres.sh start
(cd hosts/node && npm run dev)
cd hosts/android && ./gradlew installDebug
```

The app talks to `http://10.0.2.2:4001/`; build with `-Patlas.engine=<url>` for another engine. Plain HTTP is allowed to `10.0.2.2` and `localhost` only.

The app keeps its [session's token](../../engines/README.md#tokens) in the app's files, encrypted with the Android Keystore, so an invoice is only this app's until you sign in. With an engine host that has `SESSIONS=open`, it works without.

## Tests

`./gradlew build` builds the app and runs its tests on the JVM, with Robolectric:

- **Accessibility.** Every state of J-014 to J-017, in English and Swedish, as the gallery draws it, and the home screen: whatever can be tapped or typed into has a name, is drawn at least 24dp each way (WCAG 2.2's AA minimum) and has a tap area of at least 48dp, and a step's title is a heading. Contrast comes from the design system's tokens and shows in its snapshots.
- **Embedding.** A journey with `scrolls = false` sits inside a screen that scrolls, between that screen's own content.
- **End to end.** J-014 from start to sent through the app's screens, closing the sheet half-way and continuing the same invoice, against a real engine: add `-Patlas.test-engine=http://localhost:4001/` with the Node host running, as CI does. Without it, the test is skipped.
