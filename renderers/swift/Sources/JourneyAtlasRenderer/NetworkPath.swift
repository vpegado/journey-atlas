#if canImport(Network)
  import Network
  import Foundation

  /// The device's network, as the journey view follows it.
  enum NetworkPath {
    /// Yields each time the device gets a usable network back after having none.
    static func restored() -> AsyncStream<Void> {
      AsyncStream { continuation in
        let monitor = Monitor()
        monitor.start { continuation.yield() }
        continuation.onTermination = { _ in monitor.cancel() }
      }
    }

    /// NWPathMonitor and the last status it saw, behind a lock, so its callback and the stream's
    /// end can reach it from any thread.
    private final class Monitor: @unchecked Sendable {
      private let monitor = NWPathMonitor()
      private let lock = NSLock()
      private var online: Bool?

      func start(_ restored: @escaping @Sendable () -> Void) {
        monitor.pathUpdateHandler = { [self] path in
          let now = path.status == .satisfied
          let was = lock.withLock { () -> Bool? in
            defer { online = now }
            return online
          }
          if now && was == false { restored() }
        }
        monitor.start(queue: DispatchQueue(label: "journey-atlas.network"))
      }

      func cancel() { monitor.cancel() }
    }
  }
#else
  enum NetworkPath {
    static func restored() -> AsyncStream<Void> { AsyncStream { _ in } }
  }
#endif
