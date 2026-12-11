import AtlasDesignSystem
import JourneyAtlasCore
import JourneyAtlasRenderer
import SwiftUI

/// The sample app: send an invoice with J-014 against a local engine, or look through the design
/// system's gallery. Everything a host writes to run journeys is the renderer below and one
/// `JourneyView`.
@main
struct SampleApp: App {
  /// The engine: `ATLAS_ENGINE`, or the Node host on this computer, which the simulator reaches
  /// at localhost.
  private let renderer = JourneyRenderer(
    engine: URL(string: ProcessInfo.processInfo.environment["ATLAS_ENGINE"] ?? "http://localhost:4001/")!,
    registry: .atlas
  )

  var body: some Scene {
    WindowGroup { Home(renderer: renderer) }
  }
}

struct Home: View {
  let renderer: JourneyRenderer

  private enum Screen: String, Identifiable {
    case invoice, gallery
    var id: String { rawValue }
  }
  @State private var shown: Screen?

  var body: some View {
    NavigationStack {
      List {
        Section {
          Text("Journeys from the engine, drawn with this app's design system.")
        }
        Section {
          Button("Send an invoice") { shown = .invoice }
          Button("Design system gallery") { shown = .gallery }
        }
      }
      .navigationTitle("Journey Atlas")
    }
    // The design system's accent, which meets AA contrast in both themes; the system blue does not.
    .tint(AtlasTokens.colorAccent.color)
    // A journey or the gallery takes the whole screen. Close goes home; an instance stays saved on
    // the engine.
    .fullScreenCover(item: $shown) { screen in
      VStack(spacing: 0) {
        HStack {
          Spacer()
          Button("Close") { shown = nil }
            .font(.body.weight(.medium))
            .padding(.horizontal)
            .frame(minHeight: 44)
        }
        switch screen {
        case .invoice: JourneyView(renderer: renderer, start: "J-014")
        case .gallery: AtlasGallery(entries: GalleryFixtures.all)
        }
      }
      .tint(AtlasTokens.colorAccent.color)
    }
  }
}
