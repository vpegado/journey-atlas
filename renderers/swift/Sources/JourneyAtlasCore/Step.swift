import Foundation

/// A step the app cannot draw: the engine sends this in place of its view, with the components the
/// app lacks, such as `Form@4`, and offers no actions.
public struct Fallback: Sendable, Equatable, Decodable {
  /// Why: `update`, a newer version of the app can draw it.
  public let reason: String
  public let components: [String]

  public init(reason: String = "update", components: [String]) {
    self.reason = reason
    self.components = components
  }
}

/// An instance's current step: the engine's representation, with its `ETag` and language.
public struct Step: Sendable, Equatable {
  public let journey: String
  /// The journey version the instance runs on.
  public let version: Int
  public let instance: String
  public let state: String
  /// Only in a final state: how the journey ended.
  public let outcome: String?
  /// The state's view, with its copy already in `language`, or nil when the state has none.
  public let view: ViewNode?
  /// In place of the view, when the app lacks a component the step needs.
  public let fallback: Fallback?
  public let context: JSONValue
  /// The actions the engine offers now, by name, each with the URL its event is posted to.
  public let actions: [String: String]
  /// `self`, `journey` and `history`, as URLs.
  public let links: [String: String]
  /// `"v<n>"`, where n grows by one with each transition.
  public let etag: String?
  /// The language the engine chose, from `Content-Language`.
  public let language: String
  /// Where addresses find the journey: its path, or its id. Nil from engines that do not send it.
  public let path: String?
  /// The stage the current state is in, or nil.
  public let stage: String?

  public init(
    journey: String, version: Int, instance: String, state: String, outcome: String? = nil, view: ViewNode?,
    fallback: Fallback? = nil, context: JSONValue = [:], actions: [String: String] = [:], links: [String: String] = [:], etag: String? = nil,
    language: String = "en", path: String? = nil, stage: String? = nil
  ) {
    self.journey = journey
    self.version = version
    self.instance = instance
    self.state = state
    self.outcome = outcome
    self.view = view
    self.fallback = fallback
    self.context = context
    self.actions = actions
    self.links = links
    self.etag = etag
    self.language = language
    self.path = path
    self.stage = stage
  }

  /// Decodes a representation, as the engine sends it as `application/vnd.journey-atlas+json`.
  public init(representation data: Data, etag: String?, language: String?) throws {
    struct Href: Decodable { let href: String }
    struct Representation: Decodable {
      let journey: String
      let version: Int
      let instance: String
      let state: String
      let path: String?
      let stage: String?
      let outcome: String?
      let view: ViewNode?
      let fallback: Fallback?
      let context: JSONValue?
      let actions: [String: Href]?
      let links: [String: Href]?
    }
    let r = try JSONDecoder().decode(Representation.self, from: data)
    self.init(
      journey: r.journey, version: r.version, instance: r.instance, state: r.state, outcome: r.outcome, view: r.view,
      fallback: r.fallback, context: r.context ?? [:], actions: (r.actions ?? [:]).mapValues(\.href), links: (r.links ?? [:]).mapValues(\.href),
      etag: etag, language: language ?? "en", path: r.path, stage: r.stage
    )
  }

  /// The instance's URL.
  public var href: String { links["self"] ?? "" }

  /// The instance to show in place of this one: the journey it went on to, the one it called and
  /// waits for, or, once it has ended, the one that called it. Nil when this one has the step to show.
  public var leadsTo: String? { links["next"] ?? links["call"] ?? links["return"] }

  /// The instance's address in the web renderer, under its base path: `/{journey path}/{instance}`,
  /// then its stage when it has one, such as `/identify-with-bankid/3f2a/approve`.
  public var address: String { "/\(path ?? journey)/\(instance)" + (stage.map { "/\($0)" } ?? "") }

  /// Whether the journey has ended.
  public var finished: Bool { outcome != nil }

  /// The number in the `ETag`, which grows with each transition, or 0 without one.
  public var revision: Int { Step.revision(of: etag) }

  /// Whether the engine offers an action now.
  public func offers(_ action: String) -> Bool { actions[action] != nil }

  static func revision(of etag: String?) -> Int {
    guard let etag, let v = etag.firstIndex(of: "v") else { return 0 }
    return Int(etag[etag.index(after: v)...].prefix(while: \.isNumber)) ?? 0
  }
}

/// An error the engine answers with, as `application/problem+json`.
public struct Problem: Sendable, Equatable, Error {
  public struct FieldError: Sendable, Equatable, Decodable {
    /// The field's `bind` path.
    public let field: String
    /// The engine's message, in English for developers, such as `is required`.
    public let message: String
  }

  public let status: Int
  /// The last part of the problem's `type`, such as `invalid-input` or `guard-failed`.
  public let slug: String
  public let title: String
  public let detail: String?
  public let errors: [FieldError]

  public init(status: Int, slug: String, title: String = "", detail: String? = nil, errors: [FieldError] = []) {
    self.status = status
    self.slug = slug
    self.title = title
    self.detail = detail
    self.errors = errors
  }

  init(data: Data, status: Int) {
    struct Body: Decodable {
      let type: String?
      let title: String?
      let detail: String?
      let errors: [FieldError]?
    }
    let body = try? JSONDecoder().decode(Body.self, from: data)
    let slug = body?.type.flatMap { $0.split(separator: "/").last.map(String.init) } ?? "status-\(status)"
    self.init(status: status, slug: slug, title: body?.title ?? "", detail: body?.detail, errors: body?.errors ?? [])
  }
}
