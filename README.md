# Journey Atlas

Journey Atlas is a framework for journey portfolio management: it treats the product as a managed collection of user journeys, each owned, versioned and measured over its whole life.

- [Design Document](docs/design/Overview.md)
- [Runtime engines](engines/README.md): the journey runtime in Node, Elixir and Java, with a shared [conformance suite](conformance/README.md)
- [Design system](design-system/README.md): tokens, component schemas and the web components journeys are built from
- [Web renderer](web-renderer/README.md): serves journeys to browsers as HTML, in front of any engine
- [Journey health](health/README.md): rates each journey from its analytics and its test coverage, against its thresholds
