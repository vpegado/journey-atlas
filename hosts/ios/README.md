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

## Opening links

An address of the web renderer, such as `https://example.com/send-first-invoice/3f2a90c1d4e5b678/set-up`, opens its journey in the sheet, at its current step. It may be any journey, and it does not replace the invoice under way. If the instance is someone else's, or the person has not signed in on this phone, the app offers to sign in and then shows it.

iOS sends the app such links only when the site and the app name each other. That needs a domain over HTTPS and a paid Apple developer team:

1. Set `ATLAS_DOMAIN` in [`project.yml`](project.yml) to your domain, which goes into the Associated Domains entitlement as `applinks:<domain>`.
2. Set your team and turn on signing, since the entitlement only counts in a signed app: remove `CODE_SIGNING_ALLOWED`, and set `DEVELOPMENT_TEAM` and a bundle id of your own.
3. Set `IOS_APP_IDS` on the [web host](../web/README.md#opening-journeys-in-the-apps).

Without a domain, set `ATLAS_LINK` in the scheme to an address: the app follows it at launch as it would a link. Any domain will do, as only the path is used.

## Tests

The UI tests run in the simulator:

```sh
TEST_RUNNER_ATLAS_ENGINE=http://localhost:4001/ xcodebuild test -project JourneyAtlasSample.xcodeproj \
  -scheme JourneyAtlasSample -destination 'platform=iOS Simulator,name=iPhone 17'
```

- **End to end.** J-014 from start to sent through the app's screens, closing the sheet half-way and continuing the same invoice, with `performAccessibilityAudit()` on every step. Without an engine, it is skipped.
- **A link.** Someone signs in and starts an invoice elsewhere, and the app is launched with the link to it: it offers to sign in, goes through the simulated BankID, and shows the invoice. iOS choosing the app for the link is not covered, since that needs a domain. Without an engine, it is skipped.
- **Accessibility.** The audit on the home screen and on one state of each step in the gallery. Each test reports every issue the audit finds, with its element. Issues inside the system navigation bar are left out: it caps the size of its text and shows it in the Large Content Viewer, which the audit does not see.
