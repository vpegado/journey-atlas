# Journey Atlas

[![Build](https://github.com/vpegado/journey-atlas/actions/workflows/build.yml/badge.svg?branch=main)](https://github.com/vpegado/journey-atlas/actions/workflows/build.yml?query=branch%3Amain)

Journey Atlas is a framework for journey portfolio management: it treats the product as a managed collection of user journeys, each owned, versioned and measured over its whole life.

Most products are built feature by feature. Product watches roadmaps, design keeps journey maps that go out of date, and engineering works through tickets. Nobody can say for sure whether onboarding is getting better, or who owns checkout from start to finish. Journey Atlas makes the user journey the thing you build and manage. Each journey is a single versioned file that holds its owner, its state machine and its screens. The screens are made only from your design system's components. An engine runs the journey on whichever stack you use. The web, iOS and Android render it with your own components and no journey-specific code, and every journey has a health score you can track over time. Product, UX and engineering all work from the same journeys. Changes to flow or copy ship from the server with no app release, and apps that haven't updated keep working.

![Identifying with BankID, which goes on to a mailbox, where a message is read and a reply sent](docs/demo/demo.gif)

*Two journeys in the web renderer: identifying with [BankID](journeys/J-015.md), which [goes on to](engines/README.md#going-on-to-another-journey) a [mailbox](journeys/J-018.md) headed with the identified person's name, where a message is read and a reply is sent. Both run against simulated services. Recorded with [`docs/demo/record.mjs`](docs/demo/record.mjs), which records it again with the Node engine and web host running.*

## What sets it apart

1. **Consistency is built in.** Screens can only use components that pass the design system's checks. Missing fields, unknown components, unreachable states and dead ends fail in CI before any channel builds them.
2. **Error paths are designed.** Failures, retries, timeouts and exits are explicit states in the journey. You can see them on the flow chart and preview them before users ever hit them.
3. **It isn't tied to one stack.** One [shared contract](engines/README.md) is implemented in Node, Elixir and Java, and a [conformance suite](conformance/README.md) proves they behave the same. Teams install it as a library alongside their own design system, side effects and data sources.
4. **Clients stay generic.** One renderer per channel, for the [web](renderers/node/README.md), [iOS](renderers/swift/README.md) and [Android](renderers/kotlin/README.md), follows the server's actions, so a new journey or a change to one needs no client code.
5. **Health is measured, not guessed.** Each engine [scores every journey](engines/README.md#health-dashboard) on effectiveness, efficiency and test coverage against its own thresholds, and every transition is an analytics event.
6. **Copy is managed separately from layout.** Text lives in a catalog by key with translations, so it can be reviewed, translated and checked apart from the screens. The journey inspector shows every language side by side and marks missing translations.
7. **You can see every state without running the journey.** The [journey inspector](renderers/node/README.md#journey-inspector) shows every state, including rare failure states, with sample data in each language, alongside a flow chart. Each view has its own link, so a review comment can point straight to it.
8. **Old apps keep working.** Apps say which [component versions](docs/design/Component%20versions.md) they have, and engines draw each screen in versions the app knows. When that isn't possible, the app offers an update or the web, and the journey's timeout waits. CI stops a journey the oldest supported app can't draw, and analytics shows which app versions fall behind.
9. **It's managed as a portfolio.** Journeys have tiers, owners, versions and a history, so investment decisions can be made across the portfolio: which journeys to grow, fix, hold or retire.

**Where it fits.** It suits products with several channels and languages, many journeys built from similar patterns, or frequent changes to flow and copy. It also suits regulated flows that need consistency and an audit trail, such as identifying with [BankID](journeys/J-015.md), [know-your-customer checks](journeys/J-016.md) and [anti-money-laundering follow-ups](journeys/J-017.md), and screens beyond forms, such as a [mailbox](journeys/J-018.md) with folders, a message list and one message at a time. It's a poor fit for small single-channel products, or ones whose value is new, highly interactive UI. Today it's a working pilot, with renderers for the web, iOS and Android; the visual journey composer is [planned for later](docs/design/Overview.md#version-one-scope).

## Contents

- [Design Document](docs/design/Overview.md)
- [Runtime engines](engines/README.md): the journey runtime in Node, Elixir and Java, with a shared [conformance suite](conformance/README.md) and a [benchmark](bench/README.md). Each engine is a library other projects install with their own design system, side effects and data providers; [`hosts/`](hosts/) runs this repository's journeys on each of them
- [Design system](design-system/README.md): tokens, component schemas and the web components journeys are built from
- [Web renderer](renderers/node/README.md): serves journeys to browsers as HTML, in front of any engine. A library other projects install with their own design system; [`hosts/web`](hosts/web/) runs it with this repository's design system. Its [journey inspector](renderers/node/README.md#journey-inspector) shows every journey's states, previews and flow chart
- [iOS renderer](renderers/swift/README.md) and [Android renderer](renderers/kotlin/README.md): run journeys in apps, with the app's own SwiftUI or Compose components. Libraries like the web renderer, following the plan in [Native renderers](docs/design/Native%20renderers.md). The sample apps in [`hosts/ios`](hosts/ios/) and [`hosts/android`](hosts/android/) run J-014 with this repository's design system
- [Journey health](engines/README.md#health-dashboard): `GET /health` on any engine rates each journey from its instances and its test coverage, against its thresholds
- [Contributing](CONTRIBUTING.md): commits, pull requests, versions and releases
