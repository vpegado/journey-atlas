# Journey Atlas

[![Build](https://github.com/vpegado/journey-atlas/actions/workflows/build.yml/badge.svg?branch=main)](https://github.com/vpegado/journey-atlas/actions/workflows/build.yml?query=branch%3Amain)

Journey Atlas is a framework for journey portfolio management: it treats the product as a managed collection of user journeys, each owned, versioned and measured over its whole life.

- [Design Document](docs/design/Overview.md)
- [Runtime engines](engines/README.md): the journey runtime in Node, Elixir and Java, with a shared [conformance suite](conformance/README.md) and a [benchmark](bench/README.md). Each engine is a library other projects install with their own design system, side effects and data providers; [`hosts/`](hosts/) runs this repository's journeys on each of them
- [Design system](design-system/README.md): tokens, component schemas and the web components journeys are built from
- [Web renderer](web-renderer/README.md): serves journeys to browsers as HTML, in front of any engine. A library other projects install with their own design system; [`hosts/web`](hosts/web/) runs it with this repository's design system. Its [journey inspector](web-renderer/README.md#journey-inspector) shows every journey's states, previews and flow chart
- [Journey health](engines/README.md#health-dashboard): `GET /health` on any engine rates each journey from its instances and its test coverage, against its thresholds
- [Contributing](CONTRIBUTING.md): commits, pull requests, versions and releases
