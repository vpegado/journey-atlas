import Foundation
@testable import JourneyAtlasCore

/// An engine in memory: answers each request with a handler, records every request, and can hold
/// answers back until a test lets them through.
final class FakeEngine: HTTPTransport, @unchecked Sendable {
  private let lock = NSLock()
  private var _requests: [HTTPRequest] = []
  private var _held = false
  private var waiting: [CheckedContinuation<Void, Never>] = []
  var handler: @Sendable (HTTPRequest) throws -> HTTPResponse
  var streamLines: [String] = []

  init(_ handler: @escaping @Sendable (HTTPRequest) throws -> HTTPResponse = { _ in HTTPResponse(status: 404) }) {
    self.handler = handler
  }

  var requests: [HTTPRequest] { lock.withLock { _requests } }

  /// Holds every answer until `release()`.
  func hold() { lock.withLock { _held = true } }

  func release() {
    let w = lock.withLock {
      _held = false
      defer { waiting = [] }
      return waiting
    }
    w.forEach { $0.resume() }
  }

  func send(_ request: HTTPRequest) async throws -> HTTPResponse {
    lock.withLock { _requests.append(request) }
    if lock.withLock({ _held }) {
      await withCheckedContinuation { c in
        let stillHeld = lock.withLock {
          if _held { waiting.append(c) }
          return _held
        }
        if !stillHeld { c.resume() }
      }
    }
    return try handler(request)
  }

  func lines(_ request: HTTPRequest) -> AsyncThrowingStream<String, Error> {
    lock.withLock { _requests.append(request) }
    let lines = streamLines
    return AsyncThrowingStream { c in
      for l in lines { c.yield(l) }
      c.finish()
    }
  }

  /// Waits until the engine has received `count` requests.
  func received(_ count: Int) async {
    while requests.count < count { await Task.yield() }
  }
}

enum Fixtures {
  static let root = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent()
    .appendingPathComponent("conformance/renderer-fixtures")

  struct Fixture {
    let body: Data
    let etag: String
    let language: String
  }

  /// A renderer fixture, such as `J-014/confirm-details/filled-in.sv`, for iOS.
  static func load(_ name: String, etag: String = "\"v1\"") throws -> Fixture {
    let data = try Data(contentsOf: root.appendingPathComponent("\(name).ios.json"))
    let json = try JSONDecoder().decode(JSONValue.self, from: data)
    let representation = try JSONEncoder().encode(json.value(at: "representation"))
    return Fixture(body: representation, etag: etag, language: json.value(at: "headers.Content-Language")?.string ?? "en")
  }

  static func response(_ name: String, etag: String = "\"v1\"", status: Int = 200) throws -> HTTPResponse {
    let f = try load(name, etag: etag)
    return HTTPResponse(status: status, headers: ["ETag": f.etag, "Content-Language": f.language], body: f.body)
  }

  static func step(_ name: String, etag: String = "\"v1\"") throws -> Step {
    let f = try load(name, etag: etag)
    return try Step(representation: f.body, etag: f.etag, language: f.language)
  }

  /// Every iOS fixture's path under renderer-fixtures, without `.ios.json`.
  static var all: [String] {
    let e = FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil)!
    return e.compactMap { ($0 as? URL)?.path }.filter { $0.hasSuffix(".ios.json") }
      .map { String($0.dropFirst(root.path.count + 1).dropLast(".ios.json".count)) }.sorted()
  }
}

func problem(_ status: Int, _ slug: String, errors: [[String: String]] = []) -> HTTPResponse {
  var body: [String: JSONValue] = ["type": .string("https://atlas.example.com/problems/\(slug)"), "title": "t", "status": .number(Double(status))]
  if !errors.isEmpty { body["errors"] = .array(errors.map { .object($0.mapValues { .string($0) }) }) }
  return HTTPResponse(
    status: status, headers: ["Content-Type": "application/problem+json"], body: try! JSONEncoder().encode(JSONValue.object(body)))
}

struct Offline: Error {}

func client(_ engine: FakeEngine, languages: [String] = ["sv-SE", "en"], sessions: (any SessionStore)? = nil, signIn: String? = nil) -> EngineClient {
  EngineClient(
    configuration: EngineConfiguration(
      engine: URL(string: "https://atlas.example.com")!, languages: { languages }, components: ["Button@1", "Form@3"],
      client: "com.example.atlas/1.4.0", headers: { ["Authorization": "Bearer t"] }, sessions: sessions, signIn: signIn),
    transport: engine)
}
