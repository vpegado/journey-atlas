#if canImport(SwiftUI)
  import SwiftUI
  import JourneyAtlasCore

  /// What a component's view is given to draw itself and act: its node, the step, the fields'
  /// values and a way to fire actions. Components never talk to the engine themselves.
  @MainActor
  public struct RenderContext {
    /// The node being drawn.
    public let node: ViewNode
    public let model: JourneyModel
    let registry: ComponentRegistry

    init(node: ViewNode, model: JourneyModel, registry: ComponentRegistry) {
      self.node = node
      self.model = model
      self.registry = registry
    }

    /// The step on screen.
    public var step: Step? { model.step }

    /// The step's language, for formatting values and for the component's own words.
    public var language: String { model.language }

    /// Draws another node, such as a child or a nested component, through the registry.
    public func render(_ node: ViewNode?) -> AnyView {
      guard let node else { return AnyView(EmptyView()) }
      let context = RenderContext(node: node, model: model, registry: registry)
      return registry.draw(node, context) ?? AnyView(EmptyView())
    }

    /// Draws a nested component from one of this node's props, such as a form's `submit` button.
    public func render(prop: String) -> AnyView { render(node.nested(prop)) }

    /// This node's children, drawn in order.
    public var children: some View {
      ForEach(Array(node.children.enumerated()), id: \.offset) { _, child in render(child) }
    }

    /// Whether an action can be fired now. A component leaves out or disables an action that cannot.
    public func offers(_ action: String) -> Bool { model.offers(action) }

    /// Fires an action: a person's tap, or with `auto` one the component fires on its own, such as a
    /// waiting step checking again. `values` are the fields the event sends, by `bind`.
    public func fire(_ action: String, values: [String: JSONValue] = [:], auto: Bool = false) {
      Task { await model.fire(action, values: values, auto: auto) }
    }

    /// A field's value as a binding: what was typed, or else what the context holds at `bind`.
    public func binding(_ bind: String) -> Binding<JSONValue?> {
      let model = model
      return Binding(get: { model.value(for: bind) }, set: { model.setValue($0, for: bind) })
    }

    /// The engine's error for a field, in the step's language, after a refused event.
    public func error(_ bind: String) -> String? { model.fieldErrors[bind] }

    /// Every field's `bind` under this node, such as a form's fields.
    public var binds: [String] { node.allNodes.compactMap { $0.props["bind"]?.string } }

    /// The values of the fields under this node, by `bind`, for an event's body.
    public var values: [String: JSONValue] { model.values(for: binds) }

    /// A value from the step's context, by its dotted path.
    public func value(at path: String) -> JSONValue? { step?.context.value(at: path) }

    /// A value from the context, formatted for the step's language, as a summary shows it.
    public func formatted(_ path: String, as format: ValueFormat = .text, currency: String? = nil) -> String {
      format.format(value(at: path), language: language, currency: currency)
    }
  }
#endif
