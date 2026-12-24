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
    /// The web renderer's URL with its base path. A step the app cannot draw offers to continue there,
    /// at the instance's address, and the web renderer's addresses, such as from a Universal Link, open here.
    public let webBase: URL?
    public let messages: Messages
    /// The last step of each instance this renderer showed, so opening one again shows it at once.
    public let cache = StepCache()
    /// The app's App Store page, for **Update the app** on a step the app cannot draw.
    public let appStore: AppStore

    /// - Parameters:
    ///   - sessions: Keeps the token of the app's session, for an engine whose host issues them, such
    ///     as a ``KeychainSessionStore``. Nil when `headers` prove who the user is, or nothing does.
    ///   - signIn: With `sessions`, the journey that signs a person in, such as `J-015`. Someone the
    ///     engine does not let in is offered it, and then comes back to where they were.
    public init(
      engine: URL,
      registry: ComponentRegistry,
      webBase: URL? = nil,
      messages: Messages = Messages(),
      channel: String = "ios",
      languages: @escaping @Sendable () -> [String] = { Locale.preferredLanguages },
      client: String? = EngineConfiguration.appClient,
      headers: @escaping @Sendable () async -> [String: String] = { [:] },
      sessions: (any SessionStore)? = nil,
      signIn: String? = nil,
      transport: HTTPTransport = URLSessionTransport()
    ) {
      let configuration = EngineConfiguration(
        engine: engine, channel: channel, languages: languages, components: registry.components, client: client,
        headers: headers, web: webBase, sessions: sessions, signIn: signIn)
      self.client = EngineClient(configuration: configuration, transport: transport)
      self.appStore = AppStore(transport: transport)
      self.registry = registry
      self.webBase = webBase
      self.messages = messages
    }

    /// Signs the person out, and forgets their token and the steps they saw, also when the engine
    /// cannot be reached, which then throws. Show no journey of theirs after it.
    public func signOut() async throws(EngineError) {
      await cache.clear()
      try await client.signOut()
    }
  }

  /// One journey: its current step, drawn with the host's components, and the notices around it.
  /// It shows one step at a time and replaces it with the next; the engine owns where back leads.
  ///
  /// ```swift
  /// JourneyView(renderer: renderer, start: "J-014")
  /// JourneyView(renderer: renderer, instance: url.absoluteString)   // from a Universal Link
  /// ```
  ///
  /// In a sheet or in part of a screen, ``onInstance(_:)`` keeps the instance so it can be opened
  /// again, ``onFinish(_:)`` says when it has ended, and ``scrolls(_:)`` places it inside a screen
  /// that scrolls.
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
    @State private var appPage: URL?
    private var scrollsContent = true
    private var instanceChanged: ((String) -> Void)?
    private var finished: ((String) -> Void)?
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

    /// Whether the journey scrolls itself and fills the space it is given, as it does by default.
    /// Pass `false` to place it inside a screen that scrolls, where it takes the height of its step.
    public func scrolls(_ scrolls: Bool) -> JourneyView {
      var view = self
      view.scrollsContent = scrolls
      return view
    }

    /// Called with the instance's path once it is known, and again if it changes, so the host can
    /// open the same instance later, such as after a sheet is closed half-way.
    public func onInstance(_ action: @escaping (String) -> Void) -> JourneyView {
      var view = self
      view.instanceChanged = action
      return view
    }

    /// Called with the outcome once the journey has ended, such as `sent`, so the host can move on.
    public func onFinish(_ action: @escaping (String) -> Void) -> JourneyView {
      var view = self
      view.finished = action
      return view
    }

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
        // Tells the host the instance, and that the journey has ended. A preview has no instance, and
        // the sign-in journey is only on the way to the one the host asked for.
        .onChange(of: told ? model.step?.href : nil, initial: true) { _, href in
          if let href, !href.isEmpty { instanceChanged?(href) }
        }
        .onChange(of: told ? FinishKey(href: model.step?.href, outcome: model.step?.outcome) : nil, initial: true) { _, key in
          if let outcome = key?.outcome { finished?(outcome) }
        }
        .onChange(of: model.notice) { _, notice in if let notice { announce(notice.text) } }
    }

    private var told: Bool { !model.isPreview && !model.signingIn }

    private struct FinishKey: Equatable {
      let href: String?
      let outcome: String?
    }

    private struct FollowKey: Hashable {
      let href: String?
      let active: Bool
      let finished: Bool
    }

    @ViewBuilder private var content: some View {
      if let step = model.step {
        let page = VStack(alignment: .leading, spacing: 16) {
          if let notice = model.notice { NoticeBanner(notice: notice) }
          stepContent(step)
        }
        .padding()
        .frame(maxWidth: .infinity, alignment: .leading)
        if scrollsContent {
          ScrollView { page }.id(model.stepIdentity)
        } else {
          page.id(model.stepIdentity)
        }
      } else if let failure = model.failure {
        VStack(alignment: .leading, spacing: 16) {
          NoticeBanner(notice: failure)
          if model.signInOffered {
            Button(model.text(.signIn)) { Task { await model.signIn() } }
              .buttonStyle(.borderedProminent)
              .disabled(model.busy)
          }
        }
        .padding()
      } else if loadingShown {
        ProgressView().padding().frame(maxWidth: .infinity, maxHeight: scrollsContent ? .infinity : nil)
      } else {
        Color.clear.task {
          // A fast answer shows no flash: the indicator appears only after a short wait.
          try? await Task.sleep(for: .milliseconds(400))
          loadingShown = true
        }
      }
    }

    @ViewBuilder private func stepContent(_ step: Step) -> some View {
      // The engine sends a fallback when the app lacks a component the step needs; the app's own
      // check stays, for a step drawn for components that did not match, such as from a cache.
      if step.fallback != nil || step.view.map({ !renderer.registry.unsupported(in: $0).isEmpty }) == true {
        UnsupportedStepView(text: model.text(.unsupported), update: storeLink, browser: browserLink(step))
          .task { appPage = await renderer.appStore.appPage() }
      } else if let view = step.view {
        RenderContext(node: view, model: model, registry: renderer.registry).render(view)
      }
    }

    private var storeLink: (String, () -> Void)? {
      guard let appPage else { return nil }
      return (model.text(.updateApp), { openURL(appPage) })
    }

    private func browserLink(_ step: Step) -> (String, () -> Void)? {
      guard let base = renderer.webBase,
        let url = URL(string: base.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + step.address)
      else { return nil }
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

  /// In place of a step with a component the app cannot draw: it says so, and offers the app's
  /// store page and the web. Its actions are left out, so no one sends an event from a step they
  /// cannot see.
  struct UnsupportedStepView: View {
    let text: String
    let update: (String, () -> Void)?
    let browser: (String, () -> Void)?

    var body: some View {
      VStack(alignment: .leading, spacing: 12) {
        Text(text).font(.headline).accessibilityAddTraits(.isHeader)
        if let update { Button(update.0, action: update.1).buttonStyle(.borderedProminent) }
        if let browser {
          if update == nil {
            Button(browser.0, action: browser.1).buttonStyle(.borderedProminent)
          } else {
            Button(browser.0, action: browser.1).buttonStyle(.bordered)
          }
        }
      }
    }
  }
#endif
