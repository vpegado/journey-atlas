import AtlasDesignSystem
import Foundation
import JourneyAtlasCore

/// The renderer fixtures in the app's bundle, every state of J-014 to J-017 and J-019, for the gallery.
enum GalleryFixtures {
  static var all: [GalleryEntry] {
    guard let root = Bundle.main.url(forResource: "renderer-fixtures", withExtension: nil),
      let files = FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil)
    else { return [] }
    return files.compactMap { $0 as? URL }.filter { $0.path.hasSuffix(".ios.json") }
      .sorted { $0.path < $1.path }
      .compactMap { url in
        guard let data = try? Data(contentsOf: url),
          let json = try? JSONDecoder().decode(JSONValue.self, from: data),
          let representation = try? JSONEncoder().encode(json.value(at: "representation")),
          let step = try? Step(
            representation: representation, etag: json.value(at: "headers.ETag")?.string ?? "\"v1\"",
            language: json.value(at: "headers.Content-Language")?.string ?? "en")
        else { return nil }
        let name = String(url.path.dropFirst(root.path.count + 1).dropLast(".ios.json".count))
        return GalleryEntry(name: name, step: step)
      }
  }
}
