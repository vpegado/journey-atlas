#if canImport(SwiftUI)
  import SwiftUI
  import JourneyAtlasCore
  #if canImport(Accessibility)
    import Accessibility
  #endif

  /// Everything a journey view needs: the engine, the host's components, and its own choices.
  public struct JourneyRenderer: Sendable {
    public let client: EngineClient
    public let registry: ComponentRegistry
    /// The web renderer's URL. A step the app cannot draw offers to continue there, at the same path.
    public let webBase: URL?
    public let messages: Messages
    /// The last step of each instance this renderer showed, so opening one again shows it at once.
    public let cache = StepCache()

    public init(
      engine: URL,
      registry: ComponentRegistry,
      webBase: URL? = nil,
      messages: Messages = Messages(),
      channel: String = "ios",
      languages: @escaping @Sendable () -> [String] = { Locale.preferredLanguages },
      headers: @escaping @Sendable () async -> [String: String] = { [:] },
      transport: HTTPTransport = URLSessionTransport()
    ) {
      let configuration = EngineConfiguration(
        engine: engine, channel: channel, languages: languages, components: registry.components, headers: headers)
      self.client = EngineClient(configuration: configuration, transport: transport)
      self.registry = registry
      self.webBase = webBase
      self.messages = messages
    }
  }

  /// One journey: its current step, drawn with the host's components, and the notices around it.
  /// It shows one step at a time and replaces it with the next; the engine owns where back leads.
  ///
  /// ```swift
  /// JourneyView(renderer: renderer, start: "J-014")
  /// JourneyView(renderer: renderer, instance: url.path)   // from a Universal Link
  /// ```
  public struct JourneyView: View {
    private enum Source {
      case start(String, JSONValue?)
      case instance(String)
      case model
    }

    private let renderer: JourneyRenderer
    private let source: Source
    @State private var model: JourneyModel
    @State private var loadingShown = false
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL

    /// Starts an instance of a journey, with an optional initial context.
    public init(renderer: JourneyRenderer, start journey: String, context: JSONValue? = nil) {
      self.renderer = renderer
      self.source = .start(journey, context)
      _model = State(initialValue: JourneyModel(client: renderer.client, messages: renderer.messages, cache: renderer.cache))
    }

    /// Shows an instance by its URL or path, such as one from a Universal Link.
    public init(renderer: JourneyRenderer, instance href: String) {
      self.renderer = renderer
      self.source = .instance(href)
      _model = State(initialValue: JourneyModel(client: renderer.client, messages: renderer.messages, cache: renderer.cache))
    }

    /// Shows a model the host made, such as one previewing a step in a gallery.
    public init(renderer: JourneyRenderer, model: JourneyModel) {
      self.renderer = renderer
      self.source = .model
      _model = State(initialValue: model)
    }

    /// The model, for a host that drives it itself, such as to fire `back` from its own button.
    public var journey: JourneyModel { model }

    public var body: some View {
      content
        .task { await load() }
        .task(id: FollowKey(href: model.step?.href, active: scenePhase == .active, finished: model.step?.finished ?? true)) {
          guard scenePhase == .active, model.step?.finished == false, !model.isPreview else { return }
          await model.follow()
        }
        .task(id: model.isPreview) {
          // When the network comes back, fetch the step, so actions work again at once.
          guard !model.isPreview else { return }
          for await _ in NetworkPath.restored() { await model.sync() }
        }
        .onChange(of: model.stepIdentity) { announceScreenChange() }
        .onChange(of: model.notice) { _, notice in if let notice { announce(notice.text) } }
    }

    private struct FollowKey: Hashable {
      let href: String?
      let active: Bool
      let finished: Bool
    }

    @ViewBuilder private var content: some View {
      if let step = model.step {
        ScrollView {
          VStack(alignment: .leading, spacing: 16) {
            if let notice = model.notice { NoticeBanner(notice: notice) }
            stepContent(step)
          }
          .padding()
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        .id(model.stepIdentity)
      } else if let failure = model.failure {
        NoticeBanner(notice: failure).padding()
      } else if loadingShown {
        ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        Color.clear.task {
          // A fast answer shows no flash: the indicator appears only after a short wait.
          try? await Task.sleep(for: .milliseconds(400))
          loadingShown = true
        }
      }
    }

    @ViewBuilder private func stepContent(_ step: Step) -> some View {
      if let view = step.view {
        if renderer.registry.unsupported(in: view).isEmpty {
          RenderContext(node: view, model: model, registry: renderer.registry).render(view)
        } else {
          UnsupportedStepView(text: model.text(.unsupported), action: browserLink(step))
        }
      }
    }

    private func browserLink(_ step: Step) -> (String, () -> Void)? {
      guard let base = renderer.webBase, let url = URL(string: step.href, relativeTo: base)?.absoluteURL else { return nil }
      return (model.text(.continueInBrowser), { openURL(url) })
    }

    private func load() async {
      guard model.step == nil else { return }
      switch source {
      case .start(let journey, let context): await model.start(journey: journey, context: context)
      case .instance(let href): await model.open(href)
      case .model: break
      }
    }

    private func announceScreenChange() {
      #if canImport(Accessibility)
        AccessibilityNotification.ScreenChanged(nil).post()
      #endif
    }

    private func announce(_ text: String) {
      #if canImport(Accessibility)
        AccessibilityNotification.Announcement(text).post()
      #endif
    }
  }

  /// The renderer's notice above a step, such as after a refused event.
  struct NoticeBanner: View {
    let notice: Notice

    var body: some View {
      Label(notice.text, systemImage: notice.tone == .info ? "info.circle" : "exclamationmark.triangle")
        .foregroundStyle(notice.tone == .critical ? Color.red : notice.tone == .warning ? Color.orange : Color.accentColor)
        .padding()
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.quaternary, in: RoundedRectangle(cornerRadius: 8))
        .accessibilityElement(children: .combine)
    }
  }

  /// In place of a step with a component the app cannot draw: it says so, and offers the web.
  /// Its actions are left out, so no one sends an event from a step they cannot see.
  struct UnsupportedStepView: View {
    let text: String
    let action: (String, () -> Void)?

    var body: some View {
      VStack(alignment: .leading, spacing: 12) {
        Text(text).font(.headline).accessibilityAddTraits(.isHeader)
        if let action { Button(action.0, action: action.1).buttonStyle(.borderedProminent) }
      }
    }
  }
#endif
