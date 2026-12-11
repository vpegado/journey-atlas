import Foundation

/// One node of a step's view: a component, its props and its children. Views are decoded without
/// knowing which components exist, so a host's design system needs no change in the library.
public struct ViewNode: Sendable, Equatable, Hashable, Decodable {
  /// As the view names it, with or without a major version, such as `Form@3` or `Button`.
  public let component: String
  public let props: [String: JSONValue]
  public let children: [ViewNode]

  public init(component: String, props: [String: JSONValue] = [:], children: [ViewNode] = []) {
    self.component = component
    self.props = props
    self.children = children
  }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    component = try c.decode(String.self, forKey: .component)
    props = try c.decodeIfPresent([String: JSONValue].self, forKey: .props) ?? [:]
    children = try c.decodeIfPresent([ViewNode].self, forKey: .children) ?? []
  }

  private enum CodingKeys: String, CodingKey { case component, props, children }

  /// The component's name without its major version.
  public var name: String { String(component.split(separator: "@", maxSplits: 1)[0]) }

  /// The major version the view names, or nil when it names none.
  public var major: Int? {
    let parts = component.split(separator: "@", maxSplits: 1)
    return parts.count == 2 ? Int(parts[1]) : nil
  }

  /// The props decoded as a design system's type, such as a generated `ButtonProps`.
  public func decodeProps<P: Decodable>(_ type: P.Type) throws -> P {
    try JSONValue.object(props).decode(P.self)
  }

  /// A nested component in a prop, such as a form's `submit` button, as a node of its own.
  public func nested(_ prop: String) -> ViewNode? {
    guard let value = props[prop], value.object?["component"] != nil else { return nil }
    return try? value.decode(ViewNode.self)
  }

  /// This node and every node under it, children and nested components alike, depth first.
  public var allNodes: [ViewNode] {
    var out = [self]
    for key in props.keys.sorted() { if let n = nested(key) { out += n.allNodes } }
    for child in children { out += child.allNodes }
    return out
  }
}
