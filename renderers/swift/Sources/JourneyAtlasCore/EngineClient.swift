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
  /// Keeps the token of the app's session, for an engine whose host issues them: the client starts an
  /// anonymous session when a journey is first started, sends its token, and keeps the one that
  /// replaces it at sign-in. Nil when the host proves who the user is in `headers`, or not at all.
  public var sessions: (any SessionStore)?
  /// With `sessions`, the journey that signs a person in, by its id or path, such as `J-015`. A
  /// person the engine does not let in is offered it, and then comes back to where they were.
  public var signIn: String?

  public init(
    engine: URL,
    channel: String = "ios",
    languages: @escaping @Sendable () -> [String] = { Locale.preferredLanguages },
    components: [String] = [],
    client: String? = EngineConfiguration.appClient,
    headers: @escaping @Sendable () async -> [String: String] = { [:] },
    web: URL? = nil,
    sessions: (any SessionStore)? = nil,
    signIn: String? = nil
  ) {
    self.engine = engine
    self.sessions = sessions
    self.signIn = signIn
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
  private let starting = SessionStarter()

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

  /// Whether a person the engine does not let in can be offered to sign in.
  var canSignIn: Bool { configuration.sessions != nil && configuration.signIn != nil }

  /// The token of the app's session, or nil without one.
  func token() async -> String? { await configuration.sessions?.token() }

  /// Whether a URL is on the engine's own site.
  private func isEngine(_ url: URL) -> Bool {
    func port(_ u: URL) -> Int? { u.port ?? ["http": 80, "https": 443][u.scheme?.lowercased() ?? ""] }
    let engine = configuration.engine
    return url.scheme?.lowercased() == engine.scheme?.lowercased() && url.host?.lowercased() == engine.host?.lowercased()
      && port(url) == port(engine)
  }

  func request(_ method: String, _ url: URL, accept: String = mediaType, body: Data? = nil) async -> HTTPRequest {
    var headers: [String: String] = [:]
    // What proves who the user is goes to the engine alone, whatever site a link names.
    if isEngine(url) {
      headers = await configuration.headers()
      if let token = await token() {
        for name in headers.keys where name.lowercased() == "authorization" { headers[name] = nil }
        headers["Authorization"] = "Bearer \(token)"
      }
    }
    headers["Accept"] = accept
    headers["Journey-Channel"] = configuration.channel
    let languages = configuration.languages()
    if !languages.isEmpty { headers["Accept-Language"] = Self.acceptLanguage(languages) }
    if !configuration.components.isEmpty { headers["Journey-Components"] = configuration.components.joined(separator: ", ") }
    if let client = configuration.client { headers["Journey-Client"] = client }
    if body != nil { headers["Content-Type"] = "application/json" }
    return HTTPRequest(method: method, url: url, headers: headers, body: body)
  }

  /// Sends a request, and once more when the session's token was replaced while it was on its way.
  private func exchange(_ request: () async -> HTTPRequest) async throws(EngineError) -> HTTPResponse {
    let sent = await token()
    let response = try await send(await request())
    guard response.status == 401, let now = await token(), now != sent else { return response }
    return try await send(await request())
  }

  private func send(_ request: HTTPRequest) async throws(EngineError) -> HTTPResponse {
    let response: HTTPResponse
    do { response = try await transport.send(request) } catch { throw .unreachable(String(describing: error)) }
    // The step signed the person in, which replaces the token.
    if let token = response.headers["journey-token"] { await configuration.sessions?.save(token) }
    return response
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
    if configuration.sessions != nil, await token() == nil { _ = try await startSession(replacing: nil) }
    let sent = await token()
    var response = try await exchange { await request("POST", url, body: body) }
    // A session that has ended or expired gives way to a new one.
    if response.status == 401, configuration.sessions != nil, try await startSession(replacing: sent) {
      response = try await exchange { await request("POST", url, body: body) }
    }
    guard response.status == 201 || response.status == 200 else { throw .problem(Problem(data: response.body, status: response.status)) }
    return try step(from: response)
  }

  /// Starts an anonymous session in place of the one with the token `old`, unless another request has
  /// already. False when the engine's host issues no tokens.
  private func startSession(replacing old: String?) async throws(EngineError) -> Bool {
    guard let store = configuration.sessions else { return false }
    let result = await starting.run { () async -> Result<Bool, EngineError> in
      if await store.token() != old { return .success(true) }
      do throws(EngineError) {
        let url = configuration.engine.appendingPathComponent("sessions")
        let response = try await send(await request("POST", url, accept: "application/json", body: Data("{}".utf8)))
        if response.status == 404 { return .success(false) }
        guard response.status == 201 else { return .failure(.problem(Problem(data: response.body, status: response.status))) }
        struct Issued: Decodable { let token: String }
        guard let issued = try? JSONDecoder().decode(Issued.self, from: response.body) else { return .failure(.malformed("no token")) }
        await store.save(issued.token)
        return .success(true)
      } catch {
        return .failure(error)
      }
    }
    return try result.get()
  }

  /// Signs the person out: their session ends, and the app forgets its token, also when the engine
  /// cannot be reached, which then throws. Journeys they started signed in are theirs still.
  public func signOut() async throws(EngineError) {
    guard let store = configuration.sessions, await store.token() != nil else { return }
    let url = configuration.engine.appendingPathComponent("sessions").appendingPathComponent("current")
    let request = await request("DELETE", url, accept: "application/json")
    await store.save(nil)
    _ = try await send(request)
  }

  /// The current step of the instance at a URL, such as a representation's `self` link.
  public func step(_ href: String) async throws(EngineError) -> Step {
    let response = try await exchange { await request("GET", url(href)) }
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
    let body = try? JSONEncoder().encode(values)
    let response = try await exchange {
      var r = await request("POST", url(href), body: body)
      if let etag { r.headers["If-Match"] = etag }
      return r
    }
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

/// Runs one start of a session at a time, so two journeys started at once share a session.
private actor SessionStarter {
  private var last: Task<Void, Never>?

  func run(_ start: @escaping @Sendable () async -> Result<Bool, EngineError>) async -> Result<Bool, EngineError> {
    let before = last
    let task = Task {
      await before?.value
      return await start()
    }
    last = Task { _ = await task.value }
    return await task.value
  }
}
