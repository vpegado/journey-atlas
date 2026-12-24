import Foundation

/// Where an app keeps the token that proves its session, when the engine's host issues them; see
/// "Tokens" in engines/README.md. Whoever has the token is the person, so keep it where only the app
/// can read it: ``KeychainSessionStore`` does.
public protocol SessionStore: Sendable {
  /// The token, or nil before the first session and after signing out.
  func token() async -> String?
  /// Replaces the token, or forgets it when nil.
  func save(_ token: String?) async
}

/// Keeps the token only as long as the app runs, such as for tests.
public actor MemorySessionStore: SessionStore {
  private var current: String?

  public init(token: String? = nil) { current = token }

  public func token() -> String? { current }
  public func save(_ token: String?) { current = token }
}

#if canImport(Security)
  import Security

  /// Keeps the session's token in the Keychain, readable by this app on this device once it has been
  /// unlocked, and out of backups. Where the Keychain cannot be used, the token lasts only as long as
  /// the app runs, and the person signs in again. Make one for the app, not one for each screen.
  public actor KeychainSessionStore: SessionStore {
    private let service: String
    private var loaded = false
    private var current: String?

    public init(service: String = "journey-atlas-session") { self.service = service }

    private var item: [CFString: Any] {
      [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: "session"]
    }

    public func token() -> String? {
      if !loaded {
        var query = item
        query[kSecReturnData] = true
        var found: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &found)
        if status == errSecSuccess, let data = found as? Data { current = String(decoding: data, as: UTF8.self) }
        // Before the first unlock the Keychain cannot be read yet: look again next time.
        loaded = status != errSecInteractionNotAllowed
      }
      return current
    }

    public func save(_ token: String?) {
      current = token
      loaded = true
      // A token that cannot be written must not leave the one before it to be read later.
      SecItemDelete(item as CFDictionary)
      guard let token else { return }
      var added = item
      added[kSecValueData] = Data(token.utf8)
      added[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
      SecItemAdd(added as CFDictionary, nil)
    }
  }
#endif
