# iOS sample app

An app that runs [J-014](../../journeys/J-014.md), sending an invoice, against an engine, drawn with this repository's [design system](../../design-system/README.md#using-the-ios-and-android-components), and shows the design system's gallery with every state of J-014 and J-015. The invoice opens in a sheet over the app's own screen: closed half-way, it can be continued where it was, and once sent, the next one starts afresh. It is also what a host app writes to run journeys: one `JourneyRenderer` and one `JourneyView`, in [`SampleApp.swift`](Sources/SampleApp.swift).

It uses the renderer and the design system from this repository's Swift package, at the root. It builds only on macOS, with Xcode.

## Running it

The Xcode project is made from [`project.yml`](project.yml) with [XcodeGen](https://github.com/yonaskolb/XcodeGen), and is not committed. Start Postgres and the Node host from the repository root, then make the project and open it:

```sh
engines/postgres.sh start
(cd hosts/node && npm run dev)
cd hosts/ios && xcodegen && open JourneyAtlasSample.xcodeproj
```

The app talks to `http://localhost:4001/`, which the simulator reaches on the Mac; set `ATLAS_ENGINE` in the scheme for another engine. `NSAllowsLocalNetworking` lets it use plain HTTP there.

The app keeps its [session's token](../../engines/README.md#tokens) in the Keychain, so an invoice is only this app's until you sign in. With an engine host that has `SESSIONS=open`, it works without.

## Tests

The UI tests run in the simulator:

```sh
TEST_RUNNER_ATLAS_ENGINE=http://localhost:4001/ xcodebuild test -project JourneyAtlasSample.xcodeproj \
  -scheme JourneyAtlasSample -destination 'platform=iOS Simulator,name=iPhone 17'
```

- **End to end.** J-014 from start to sent through the app's screens, closing the sheet half-way and continuing the same invoice, with `performAccessibilityAudit()` on every step. Without an engine, it is skipped.
- **Accessibility.** The audit on the home screen and on one state of each step in the gallery. Each test reports every issue the audit finds, with its element. Issues inside the system navigation bar are left out: it caps the size of its text and shows it in the Large Content Viewer, which the audit does not see.
