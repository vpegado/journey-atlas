#if os(iOS)
  import SnapshotTesting
  import SwiftUI
  import Testing
  import JourneyAtlasCore
  @testable import AtlasDesignSystem

  /// One step per state of J-014 and J-015, drawn on an iPhone in light, in dark, and at the
  /// largest text size. A new or changed snapshot is recorded and fails the test, so the images
  /// are reviewed with the change: CI uploads them when it does.
  @Suite(.snapshots(record: .missing)) @MainActor struct Snapshots {
    static let variants: [(String, UITraitCollection)] = [
      ("light", UITraitCollection { $0.userInterfaceStyle = .light; $0.displayScale = 2 }),
      ("dark", UITraitCollection { $0.userInterfaceStyle = .dark; $0.displayScale = 2 }),
      ("largest-text", UITraitCollection {
        $0.userInterfaceStyle = .light
        $0.displayScale = 2
        $0.preferredContentSizeCategory = .accessibilityExtraExtraExtraLarge
      }),
    ]

    @Test(arguments: Fixtures.snapshots) func step(_ name: String) throws {
      let step = try Fixtures.step(name)
      for (variant, traits) in Self.variants {
        let view = AtlasStepPreview(step: step).transaction { $0.disablesAnimations = true }
        assertSnapshot(
          of: view,
          as: .image(precision: 0.99, perceptualPrecision: 0.98, layout: .device(config: .iPhone13), traits: traits),
          named: variant,
          testName: name.replacingOccurrences(of: "/", with: "_"))
      }
    }
  }
#endif
