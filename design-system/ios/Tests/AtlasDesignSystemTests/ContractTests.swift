#if canImport(SwiftUI)
  import Foundation
  import SwiftUI
  import Testing
  import JourneyAtlasCore
  import JourneyAtlasRenderer
  @testable import AtlasDesignSystem

  /// Architecture's contract test: every step the engines draw, the design system draws with no
  /// fallback, and with a control for every action the engine offers.
  @Suite @MainActor struct Contract {
    @Test func theRegistryHasEveryComponent() {
      #expect(ComponentRegistry.atlas.components == atlasComponents.map { "\($0.component)@\($0.major)" }.sorted())
    }

    @Test func componentsMdDescribesEveryComponent() throws {
      let url = Fixtures.root.deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("design-system/native-mapping.json")
      let mapping = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
      let names = Set(mapping.keys.filter { !$0.hasPrefix("$") })
      #expect(names == Set(atlasComponents.map(\.component)))
      for name in names { #expect(mapping[name]?.value(at: "ios")?.string?.isEmpty == false, "\(name) has no iOS form") }
    }

    @Test func everyFixtureDrawsWithNoFallback() throws {
      let registry = ComponentRegistry.atlas
      #expect(Fixtures.all.count == 174)
      for name in Fixtures.all {
        let step = try Fixtures.step(name)
        // A journey that ended with no view, such as one abandoned, offers nothing to draw.
        guard let view = step.view else {
          #expect(step.finished && step.actions.isEmpty, "\(name) has actions but no view")
          continue
        }
        #expect(registry.unsupported(in: view).isEmpty, "\(name): \(registry.unsupported(in: view).map(\.component))")
        let named = Set(view.allNodes.compactMap { $0.props["action"]?.string })
        // The host's back gesture fires `back`, so it needs no control of its own.
        for action in step.actions.keys where action != "back" { #expect(named.contains(action), "\(name) offers \(action) with no control") }
      }
    }

    @Test func amountsAreReadAsOnTheWeb() {
      #expect(AtlasWords.amount("12 500") == 12500)
      #expect(AtlasWords.amount("12500.50") == 12500.5)
      #expect(AtlasWords.amount(" 12\u{00A0}500,5 ") == 12500.5)
      #expect(AtlasWords.amount("-40") == -40)
      #expect(AtlasWords.amount("12.345") == nil)
      #expect(AtlasWords.amount("abc") == nil)
      #expect(AtlasWords.amount("") == nil)
    }

    @Test func wordsInEveryLanguage() {
      for key in AtlasWords.Key.allCases {
        #expect(AtlasWords.text(key, "sv-SE") != AtlasWords.text(key, "en") || key == .amount)
        #expect(AtlasWords.text(key, "fi") == AtlasWords.text(key, "en"))
      }
    }

    @Test func datesAreSentAsYearMonthDay() throws {
      let date = try #require(AtlasDateField.date("2026-03-09"))
      #expect(AtlasDateField.string(date) == "2026-03-09")
      #expect(AtlasDateField.date("9 March") == nil)
    }
  }
#endif
