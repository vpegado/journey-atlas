import Foundation
import JourneyAtlasCore

/// The renderer fixtures: every state of J-014 to J-017 and J-019 as the engines draw it, for iOS.
enum Fixtures {
  static let root = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().appendingPathComponent("conformance/renderer-fixtures")

  /// Every fixture's name, such as `J-014/create-invoice/filled-in.en`.
  static var all: [String] {
    FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil)!
      .compactMap { ($0 as? URL)?.path }.filter { $0.hasSuffix(".ios.json") }
      .map { String($0.dropFirst(root.path.count + 1).dropLast(".ios.json".count)) }.sorted()
  }

  static func step(_ name: String) throws -> Step {
    let data = try Data(contentsOf: root.appendingPathComponent("\(name).ios.json"))
    let json = try JSONDecoder().decode(JSONValue.self, from: data)
    let representation = try JSONEncoder().encode(json.value(at: "representation"))
    return try Step(
      representation: representation, etag: json.value(at: "headers.ETag")?.string ?? "\"v1\"",
      language: json.value(at: "headers.Content-Language")?.string ?? "en")
  }

  /// One fixture per state, in English, that the snapshot tests draw.
  static let snapshots = [
    "J-014/create-invoice/filled-in.en", "J-014/add-client/filled-in.en", "J-014/confirm-details/filled-in.en",
    "J-014/invoice-sent/filled-in.en", "J-014/send-failed/filled-in.en", "J-014/abandoned/filled-in.en",
    "J-015/choose-device/scan-qr.en", "J-015/waiting-qr/scan-qr.en", "J-015/waiting-app/enter-code.en",
    "J-015/identified/identified.en", "J-015/failed/expired.en", "J-015/abandoned/cancelled-in-app.en",
  ]
}
