import Foundation

/// Finds the app's page in the App Store, for **Update the app** on a step the app cannot draw.
/// It asks Apple's lookup service by bundle ID the first time, and keeps the answer, found or not,
/// for as long as it lives. A build that is not in the store has no page, and the button is left out.
public actor AppStore {
  private let transport: HTTPTransport
  private let bundleID: String?
  private var looked = false
  private var page: URL?

  public init(bundleID: String? = Bundle.main.bundleIdentifier, transport: HTTPTransport) {
    self.bundleID = bundleID
    self.transport = transport
  }

  /// The app's App Store page, or nil when it has none or the lookup failed.
  public func appPage() async -> URL? {
    if looked { return page }
    defer { looked = true }
    guard let bundleID,
      var components = URLComponents(string: "https://itunes.apple.com/lookup")
    else { return nil }
    components.queryItems = [URLQueryItem(name: "bundleId", value: bundleID)]
    guard let url = components.url,
      let response = try? await transport.send(HTTPRequest(method: "GET", url: url, headers: ["Accept": "application/json"])),
      response.status == 200
    else { return nil }
    struct Lookup: Decodable {
      struct App: Decodable { let trackViewUrl: String? }
      let results: [App]
    }
    page = (try? JSONDecoder().decode(Lookup.self, from: response.body))?.results.first?.trackViewUrl.flatMap(URL.init(string:))
    return page
  }
}
