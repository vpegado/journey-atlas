#if canImport(SwiftUI)
  import SwiftUI
  import JourneyAtlasCore
  import JourneyAtlasRenderer

  /// One step drawn with this design system, sending nothing: for a gallery, Xcode previews and
  /// snapshot tests. Actions the step offers stay enabled; firing one calls `fired`.
  public struct AtlasStepPreview: View {
    private let renderer: JourneyRenderer
    @State private var model: JourneyModel

    public init(step: Step, fired: @escaping @MainActor (String, [String: JSONValue]) -> Void = { _, _ in }) {
      renderer = JourneyRenderer(engine: URL(string: "preview:")!, registry: .atlas)
      _model = State(initialValue: JourneyModel(previewing: step, fired: fired))
    }

    public var body: some View {
      JourneyView(renderer: renderer, model: model).background(Atlas.background)
    }
  }

  /// A step in the gallery, such as `J-014/create-invoice/filled-in.en`.
  public struct GalleryEntry: Identifiable, Sendable {
    public let name: String
    public let step: Step
    public var id: String { name }

    public init(name: String, step: Step) {
      self.name = name
      self.step = step
    }
  }

  /// Every step it is given, drawn with this design system, with the actions each one fires. A
  /// gallery app gives it the renderer fixtures, every state of J-014 and J-015.
  public struct AtlasGallery: View {
    let entries: [GalleryEntry]
    @State private var fired: [String] = []

    public init(entries: [GalleryEntry]) { self.entries = entries }

    public var body: some View {
      NavigationStack {
        List(entries) { entry in
          NavigationLink(entry.name) {
            AtlasStepPreview(step: entry.step) { action, values in
              fired.insert("\(entry.name): \(action) \(values.keys.sorted())", at: 0)
            }
            .navigationTitle(entry.name)
          }
        }
        .safeAreaInset(edge: .bottom) {
          if let last = fired.first {
            Text(last).font(.footnote.monospaced()).padding().frame(maxWidth: .infinity).background(.bar)
          }
        }
        .navigationTitle("Atlas design system")
      }
    }
  }
#endif
