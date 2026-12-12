#if canImport(SwiftUI)
  import SwiftUI
  import JourneyAtlasCore

  /// The host's components: for each component name and major version, the view that draws it.
  /// The renderer holds no design system of its own.
  ///
  /// ```swift
  /// var registry = ComponentRegistry()
  /// registry.register("Button", major: 1, props: ButtonProps.self) { props, context in
  ///   AcmeButton(props.label) { context.fire(props.action) }.disabled(!context.offers(props.action))
  /// }
  /// ```
  public struct ComponentRegistry: Sendable {
    struct Entry: Sendable {
      /// Whether a node's props decode into the entry's props type.
      let decodes: @Sendable (ViewNode) -> Bool
      let draw: @MainActor @Sendable (ViewNode, RenderContext) -> AnyView?
    }

    private var entries: [String: [Int: Entry]] = [:]

    public init() {}

    /// Registers the view for a component's major version. Its props are decoded into `props`, such
    /// as a generated `ButtonProps`; a node whose props do not decode counts as unsupported.
    public mutating func register<P: Decodable, V: View>(
      _ name: String, major: Int, props: P.Type, view: @escaping @MainActor @Sendable (P, RenderContext) -> V
    ) {
      entries[name, default: [:]][major] = Entry(
        decodes: { node in (try? node.decodeProps(P.self)) != nil },
        draw: { node, context in (try? node.decodeProps(P.self)).map { AnyView(view($0, context)) } }
      )
    }

    /// Every component and major version registered, such as `Button@1`, for `Journey-Components`.
    public var components: [String] {
      entries.flatMap { name, majors in majors.keys.map { "\(name)@\($0)" } }.sorted()
    }

    /// The entry for a node: the major version it names, or the newest registered when it names none.
    private func entry(for node: ViewNode) -> Entry? {
      guard let majors = entries[node.name] else { return nil }
      if let major = node.major { return majors[major] }
      return majors.keys.max().flatMap { majors[$0] }
    }

    /// Whether the registry can draw a node: it has an entry for the component and major version,
    /// and the node's props decode.
    public func supports(_ node: ViewNode) -> Bool {
      entry(for: node)?.decodes(node) ?? false
    }

    /// The nodes in a view, its nested components included, that the registry cannot draw.
    public func unsupported(in view: ViewNode) -> [ViewNode] {
      view.allNodes.filter { !supports($0) }
    }

    @MainActor
    func draw(_ node: ViewNode, _ context: RenderContext) -> AnyView? {
      entry(for: node)?.draw(node, context)
    }
  }
#endif
