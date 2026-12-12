import Foundation

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// An HTTP request as the engine client makes it.
public struct HTTPRequest: Sendable, Equatable {
  public var method: String
  public var url: URL
  public var headers: [String: String]
  public var body: Data?

  public init(method: String, url: URL, headers: [String: String] = [:], body: Data? = nil) {
    self.method = method
    self.url = url
    self.headers = headers
    self.body = body
  }
}

/// An HTTP response. Header names are lower case.
public struct HTTPResponse: Sendable, Equatable {
  public var status: Int
  public var headers: [String: String]
  public var body: Data

  public init(status: Int, headers: [String: String] = [:], body: Data = Data()) {
    self.status = status
    self.headers = Dictionary(headers.map { ($0.key.lowercased(), $0.value) }, uniquingKeysWith: { _, last in last })
    self.body = body
  }
}

/// How the engine client talks HTTP. Apps use `URLSessionTransport`; tests use a fake engine.
public protocol HTTPTransport: Sendable {
  /// Sends a request. Throws only when no answer came, such as when offline.
  func send(_ request: HTTPRequest) async throws -> HTTPResponse
  /// Opens a stream, such as server-sent events, and yields its lines as they arrive. The stream
  /// ends when the connection does; it throws when the answer is not a 200 or the connection fails.
  func lines(_ request: HTTPRequest) -> AsyncThrowingStream<String, Error>
}

/// The answer to a stream request that was not a 200.
public struct StreamRefused: Error, Sendable, Equatable {
  public let status: Int
}

#if !canImport(FoundationNetworking)
  /// `HTTPTransport` on `URLSession`.
  public struct URLSessionTransport: HTTPTransport {
    public let session: URLSession

    public init(session: URLSession = .shared) { self.session = session }

    private func urlRequest(_ r: HTTPRequest) -> URLRequest {
      var u = URLRequest(url: r.url)
      u.httpMethod = r.method
      for (k, v) in r.headers { u.setValue(v, forHTTPHeaderField: k) }
      u.httpBody = r.body
      return u
    }

    public func send(_ request: HTTPRequest) async throws -> HTTPResponse {
      let (data, response) = try await session.data(for: urlRequest(request))
      guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
      let headers = Dictionary(
        http.allHeaderFields.compactMap { k, v in (k as? String).map { ($0, "\(v)") } },
        uniquingKeysWith: { _, last in last })
      return HTTPResponse(status: http.statusCode, headers: headers, body: data)
    }

    public func lines(_ request: HTTPRequest) -> AsyncThrowingStream<String, Error> {
      var streaming = urlRequest(request)
      streaming.timeoutInterval = .infinity
      let u = streaming
      let session = session
      return AsyncThrowingStream { continuation in
        let task = Task { [u, session] in
          do {
            let (bytes, response) = try await session.bytes(for: u)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard status == 200 else { throw StreamRefused(status: status) }
            // AsyncLineSequence skips empty lines, which end a server-sent event, so split by hand.
            var line = [UInt8]()
            for try await byte in bytes {
              if byte == UInt8(ascii: "\n") {
                if line.last == UInt8(ascii: "\r") { line.removeLast() }
                continuation.yield(String(decoding: line, as: UTF8.self))
                line.removeAll(keepingCapacity: true)
              } else {
                line.append(byte)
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
  }
#endif
