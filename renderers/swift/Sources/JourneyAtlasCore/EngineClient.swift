import Foundation

/// Where the engine is and what every request to it carries.
public struct EngineConfiguration: Sendable {
  /// The engine's URL with its base path, such as `https://atlas.example.com/atlas`.
  public var engine: URL
  /// Sent as `Journey-Channel`, so the engine picks copy variants for it and records it.
  public var channel: String
  /// The user's languages, most preferred first, sent as `Accept-Language`.
  public var languages: @Sendable () -> [String]
  /// Every component and major version the app can draw, such as `Button@1`, sent as
  /// `Journey-Components`, so the engine draws each step in versions the app has.
  public var components: [String]
  /// The app and its version, such as `com.example.atlas/1.4.0`, sent as `Journey-Client`, so the
  /// engine records which apps fall behind. By default the app's bundle ID and version.
  public var client: String?
  /// Headers added to every request, such as the host's own `Authorization`.
  public var headers: @Sendable () async -> [String: String]
  /// The web renderer's URL with its base path, such as `https://example.com`, so an address of
  /// its, such as one from a Universal Link, opens here too. Nil when the host has none.
  public var web: URL?

  public init(
    engine: URL,
    channel: String = "ios",
    languages: @escaping @Sendable () -> [String] = { Locale.preferredLanguages },
    components: [String] = [],
    client: String? = EngineConfiguration.appClient,
    headers: @escaping @Sendable () async -> [String: String] = { [:] },
    web: URL? = nil
  ) {
    self.engine = engine
    self.web = web
    self.channel = channel
    self.languages = languages
    self.components = components
    self.client = client
    self.headers = headers
  }

  /// The app's bundle ID and version, such as `com.example.atlas/1.4.0`, or nil outside an app.
  public static var appClient: String? {
    guard let id = Bundle.main.bundleIdentifier,
      let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
    else { return nil }
    return "\(id)/\(version)"
  }
}

/// Why a request to the engine did not give a step.
public enum EngineError: Error, Sendable, Equatable {
  /// No answer came, such as when the device is offline or the engine is down.
  case unreachable(String)
  /// The engine answered with a problem, such as 404 not-found.
  case problem(Problem)
  /// The answer could not be read.
  case malformed(String)
}

/// What the engine answered to an event.
public enum EventResult: Sendable, Equatable {
  /// The next step, which may be the same state again.
  case step(Step)
  /// `412`: the instance moved on elsewhere. The current step.
  case conflict(Step)
  /// The event was refused, such as `422 invalid-input`. Nothing was saved.
  case problem(Problem)
}

/// The engine's JSON API, as the journey model uses it.
public struct EngineClient: Sendable {
  public static let mediaType = "application/vnd.journey-atlas+json; version=1"

  /// How long to wait, each time, for a caller to go on after the journey it called has ended.
  private static let returnWaits: [Duration] = [.milliseconds(50), .milliseconds(100), .milliseconds(200), .milliseconds(400), .milliseconds(800)]

  public let configuration: EngineConfiguration
  public let transport: HTTPTransport

  public init(configuration: EngineConfiguration, transport: HTTPTransport) {
    self.configuration = configuration
    self.transport = transport
  }

  /// `Accept-Language` for languages in order: `sv-SE, en;q=0.9`.
  public static func acceptLanguage(_ languages: [String]) -> String {
    languages.prefix(9).enumerated().map { i, l in i == 0 ? l : "\(l);q=0.\(9 - (i - 1))" }.joined(separator: ", ")
  }

  /// A link from a representation, which is a path, resolved against the engine's URL.
  public func url(_ href: String) -> URL {
    URL(string: href, relativeTo: configuration.engine)?.absoluteURL ?? configuration.engine
  }

  /// The engine URL of the instance a link names. A link to the engine's instance URL is that URL.
  /// A link to an address in the web renderer, `/{journey path}/{instance}/{stage}` under its base
  /// path, is the instance's URL on the engine, which finds a journey by its path too. Other links
  /// are left as they are.
  public func instanceHref(_ link: String) -> String {
    let path = URLComponents(string: link)?.percentEncodedPath ?? link
    let segments = path.split(separator: "/").map(String.init)
    if let at = segments.firstIndex(of: "journeys"), at + 3 < segments.count, segments[at + 2] == "instances" { return link }
    let webBase = (configuration.web.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false)?.percentEncodedPath } ?? "")
      .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    var rest = segments
    let base = webBase.split(separator: "/").map(String.init)
    if !base.isEmpty, rest.starts(with: base), rest.count > base.count { rest.removeFirst(base.count) }
    guard (2...3).contains(rest.count) else { return link }
    let engineBase = (URLComponents(url: configuration.engine, resolvingAgainstBaseURL: false)?.percentEncodedPath ?? "")
      .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    return (engineBase.isEmpty ? "" : "/\(engineBase)") + "/journeys/\(rest[0])/instances/\(rest[1])"
  }

  func request(_ method: String, _ url: URL, accept: String = mediaType, body: Data? = nil) async -> HTTPRequest {
    var headers = await configuration.headers()
    headers["Accept"] = accept
    headers["Journey-Channel"] = configuration.channel
    let languages = configuration.languages()
    if !languages.isEmpty { headers["Accept-Language"] = Self.acceptLanguage(languages) }
    if !configuration.components.isEmpty { headers["Journey-Components"] = configuration.components.joined(separator: ", ") }
    if let client = configuration.client { headers["Journey-Client"] = client }
    if body != nil { headers["Content-Type"] = "application/json" }
    return HTTPRequest(method: method, url: url, headers: headers, body: body)
  }

  private func exchange(_ request: HTTPRequest) async throws(EngineError) -> HTTPResponse {
    do { return try await transport.send(request) } catch { throw .unreachable(String(describing: error)) }
  }

  private func step(from response: HTTPResponse) throws(EngineError) -> Step {
    do {
      return try Step(representation: response.body, etag: response.headers["etag"], language: response.headers["content-language"])
    } catch {
      throw .malformed(String(describing: error))
    }
  }

  /// Starts an instance of a journey, with an optional initial context.
  public func start(journey: String, context: JSONValue? = nil) async throws(EngineError) -> Step {
    let body = try? JSONEncoder().encode(context ?? [:])
    let url = configuration.engine.appendingPathComponent("journeys").appendingPathComponent(journey).appendingPathComponent("instances")
    let response = try await exchange(await request("POST", url, body: body))
    guard response.status == 201 || response.status == 200 else { throw .problem(Problem(data: response.body, status: response.status)) }
    return try step(from: response)
  }

  /// The current step of the instance at a URL, such as a representation's `self` link.
  public func step(_ href: String) async throws(EngineError) -> Step {
    let response = try await exchange(await request("GET", url(href)))
    guard response.status == 200 else { throw .problem(Problem(data: response.body, status: response.status)) }
    return try step(from: response)
  }

  /// The step to show for one the engine answered with: that step, or the one its links lead to,
  /// when its instance went on to another journey, called one, or was called and has ended. A
  /// caller goes on just after the journey it called has ended, so links that lead back to an
  /// instance already seen are followed again after a moment, a few times; then it is unavailable.
  public func shown(_ step: Step) async throws(EngineError) -> Step {
    var seen: Set<URL> = [url(step.href)]
    var waits = Self.returnWaits[...]
    var current = step
    while let href = current.leadsTo {
      if !seen.insert(url(href)).inserted {
        guard let wait = waits.popFirst() else { throw .problem(Problem(status: 503, slug: "unavailable")) }
        try? await Task.sleep(for: wait)
        seen = [url(href)]
      }
      current = try await self.step(href)
    }
    return current
  }

  /// Posts an event to an action's URL, with field values by `bind` and the step's `ETag`.
  public func send(_ href: String, values: [String: JSONValue], etag: String?) async throws(EngineError) -> EventResult {
    var r = await request("POST", url(href), body: try? JSONEncoder().encode(values))
    if let etag { r.headers["If-Match"] = etag }
    let response = try await exchange(r)
    switch response.status {
    case 200: return .step(try step(from: response))
    case 412: return .conflict(try step(from: response))
    default: return .problem(Problem(data: response.body, status: response.status))
    }
  }

  /// The instance's versions as the engine announces them, as `ETag`s: the current one first, then
  /// each newer one. The stream ends when the connection does.
  public func changes(_ href: String) -> AsyncThrowingStream<String, Error> {
    AsyncThrowingStream { continuation in
      let task = Task {
        do {
          let r = await request("GET", url(href + "/changes"), accept: "text/event-stream")
          var event = "message"
          var data = ""
          for try await line in transport.lines(r) {
            if line.isEmpty {
              if event == "change", let etag = Self.etag(fromEventData: data) { continuation.yield(etag) }
              event = "message"
              data = ""
            } else if line.hasPrefix(":") {
              continue  // a comment, such as the engine's keep-alive
            } else if let colon = line.firstIndex(of: ":") {
              let field = line[..<colon]
              var value = line[line.index(after: colon)...]
              if value.first == " " { value = value.dropFirst() }
              if field == "event" { event = String(value) }
              else if field == "data" { data += data.isEmpty ? String(value) : "\n" + value }
            }
          }
          continuation.finish()
        } catch {
          continuation.finish(throwing: error)
        }
      }
      continuation.onTermination = { _ in task.cancel() }
    }
  }

  static func etag(fromEventData data: String) -> String? {
    struct Change: Decodable { let etag: String }
    return try? JSONDecoder().decode(Change.self, from: Data(data.utf8)).etag
  }
}
