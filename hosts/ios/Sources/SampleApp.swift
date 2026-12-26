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
    registry: .atlas,
    sessions: KeychainSessionStore(),
    signIn: "J-015"
  )

  var body: some Scene {
    WindowGroup { Home(renderer: renderer) }
  }
}

struct Home: View {
  let renderer: JourneyRenderer

  /// The invoice under way, kept when its sheet is closed half-way so it can be continued.
  @State private var invoice: String?
  /// The invoice in the sheet: the instance it continues, or nil for a new one. It is fixed while
  /// the sheet is open, so learning the new instance's path does not start the journey again.
  @State private var sheet: InvoiceSheet?
  @State private var sent = false
  @State private var galleryShown = false
  /// A link followed while the gallery was open: its sheet opens once the gallery has closed.
  @State private var next: InvoiceSheet?
  @State private var launchLinkFollowed = false

  private struct InvoiceSheet: Identifiable {
    let id = UUID()
    let instance: String?
    /// Whether a link opened it: any journey then, which is not the invoice to continue.
    var linked = false
  }

  var body: some View {
    NavigationStack {
      List {
        Section {
          Text("Journeys from the engine, drawn with this app's design system.")
        }
        Section {
          Button(invoice == nil ? "Send an invoice" : "Continue the invoice") { sheet = InvoiceSheet(instance: invoice) }
          Button("Design system gallery") { galleryShown = true }
        }
      }
      .navigationTitle("Journey Atlas")
    }
    // The design system's accent, which meets AA contrast in both themes; the system blue does not.
    .tint(AtlasTokens.colorAccent.color)
    // The journey in a sheet over the app's own screen. Closing it keeps the instance, saved on the
    // engine, to continue; once the invoice is sent, the next one starts afresh.
    .sheet(item: $sheet) { opened in
      VStack(spacing: 0) {
        closeBar(sent ? "Done" : "Close") { sheet = nil }
        journey(opened.instance)
          .onInstance { if !opened.linked { invoice = $0 } }
          .onFinish { _ in sent = true }
      }
      .onDisappear {
        if sent, !opened.linked { invoice = nil }
        sent = false
      }
      .presentationDragIndicator(.visible)
      .tint(AtlasTokens.colorAccent.color)
    }
    // A Universal Link to a journey, from an email or another app: at launch, or while the app runs.
    .onOpenURL { follow($0) }
    .task {
      // Stands in for a link, for the tests and for trying one without a domain.
      guard !launchLinkFollowed, let text = ProcessInfo.processInfo.environment["ATLAS_LINK"], let link = URL(string: text) else { return }
      launchLinkFollowed = true
      follow(link)
    }
    // The gallery takes the whole screen.
    .fullScreenCover(isPresented: $galleryShown, onDismiss: {
      if let next { sheet = next }
      next = nil
    }) {
      VStack(spacing: 0) {
        closeBar("Close") { galleryShown = false }
        AtlasGallery(entries: GalleryFixtures.all)
      }
      .tint(AtlasTokens.colorAccent.color)
    }
  }

  /// Shows the journey at an address of the web renderer. iOS hands the app only addresses on its own
  /// domain; the renderer needs just the path, which names the instance on the app's own engine.
  private func follow(_ link: URL) {
    guard link.scheme == "https", let path = URLComponents(url: link, resolvingAgainstBaseURL: false)?.percentEncodedPath else { return }
    let opened = InvoiceSheet(instance: path, linked: true)
    if galleryShown {
      next = opened
      galleryShown = false
    } else {
      sheet = opened
    }
  }

  private func journey(_ instance: String?) -> JourneyView {
    if let instance { JourneyView(renderer: renderer, instance: instance) } else { JourneyView(renderer: renderer, start: "J-014") }
  }

  private func closeBar(_ title: String, action: @escaping () -> Void) -> some View {
    HStack {
      Spacer()
      Button(title, action: action)
        .font(.body.weight(.medium))
        .padding(.horizontal)
        .frame(minHeight: 44)
    }
  }
}
