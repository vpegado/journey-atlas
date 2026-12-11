#if canImport(SwiftUI)
  import SwiftUI
  import Testing
  import JourneyAtlasCore
  @testable import JourneyAtlasRenderer

  private struct LabelProps: Decodable { let label: String }
  private struct TitleProps: Decodable { let title: String }

  @MainActor
  @Suite struct RegistryTests {
    var registry: ComponentRegistry {
      var r = ComponentRegistry()
      r.register("Button", major: 1, props: LabelProps.self) { props, _ in Text(props.label) }
      r.register("Form", major: 2, props: TitleProps.self) { props, _ in Text(props.title) }
      r.register("Form", major: 3, props: TitleProps.self) { props, _ in Text(props.title) }
      return r
    }

    @Test func componentsForTheHeader() {
      #expect(registry.components == ["Button@1", "Form@2", "Form@3"])
    }

    @Test func majorVersions() {
      #expect(registry.supports(ViewNode(component: "Form@2", props: ["title": "T"])))
      #expect(registry.supports(ViewNode(component: "Form", props: ["title": "T"])))  // the newest
      #expect(!registry.supports(ViewNode(component: "Form@4", props: ["title": "T"])))
      #expect(!registry.supports(ViewNode(component: "Table", props: [:])))
    }

    @Test func propsThatDoNotDecodeAreUnsupported() {
      #expect(!registry.supports(ViewNode(component: "Button", props: ["text": "Send"])))
    }

    @Test func unsupportedNodesIncludeNestedComponents() {
      let view = ViewNode(
        component: "Form@3",
        props: ["title": "T", "submit": ["component": "Button", "props": ["label": "Save"]]],
        children: [ViewNode(component: "Chart")])
      #expect(registry.unsupported(in: view).map(\.name) == ["Chart"])
      let nested = ViewNode(component: "Form@3", props: ["title": "T", "submit": ["component": "Slider", "props": [:]]])
      #expect(registry.unsupported(in: nested).map(\.name) == ["Slider"])
    }

    @Test func contextHelpers() throws {
      let engine = URL(string: "https://atlas.example.com")!
      let model = JourneyModel(client: EngineClient(configuration: EngineConfiguration(engine: engine), transport: Noop()))
      let node = ViewNode(component: "Form@3", props: ["title": "T"], children: [
        ViewNode(component: "TextField", props: ["bind": "client.name"]),
        ViewNode(component: "TextField", props: ["bind": "client.email"]),
      ])
      let context = RenderContext(node: node, model: model, registry: registry)
      #expect(context.binds == ["client.name", "client.email"])
      context.binding("client.name").wrappedValue = "Acme AB"
      #expect(context.values == ["client.name": "Acme AB"])
    }
  }

  private struct Noop: HTTPTransport {
    func send(_ request: HTTPRequest) async throws -> HTTPResponse { HTTPResponse(status: 404) }
    func lines(_ request: HTTPRequest) -> AsyncThrowingStream<String, Error> { AsyncThrowingStream { $0.finish() } }
  }
#endif
