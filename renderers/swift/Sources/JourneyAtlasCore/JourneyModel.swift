import Foundation
import Observation

/// A message the renderer shows above a step.
public struct Notice: Sendable, Equatable {
  public enum Tone: String, Sendable { case info, warning, critical }

  public let key: Messages.Key
  public let tone: Tone
  /// The text, in the step's language.
  public let text: String
}

/// One journey on screen: its current step, the values typed into its fields, and what the
/// renderer shows around it. It follows the web renderer's rules, so a journey behaves the same
/// in every channel. The journey view drives it; it holds no SwiftUI, so it can be tested anywhere.
@MainActor
@Observable
public final class JourneyModel {
  /// The step on screen, or nil before the first one has loaded.
  public private(set) var step: Step?
  /// A notice above the step, such as after a refused event.
  public private(set) var notice: Notice?
  /// Field errors from the engine, by `bind`, in the step's language.
  public private(set) var fieldErrors: [String: String] = [:]
  /// Whether an event or a fetch is in flight.
  public private(set) var busy = false
  /// Whether the last request found the engine unreachable. Actions are disabled until a request
  /// gets through again.
  public private(set) var offline = false
  /// Why no step could be loaded, when none is on screen.
  public private(set) var failure: Notice?
  /// With `failure`, whether signing in may help: offer ``signIn()``.
  public private(set) var signInOffered = false
  /// Whether the step on screen is the sign-in journey's, on the way back to the instance the person
  /// asked for.
  public private(set) var signingIn = false
  /// Grows by one each time a new step replaces the one on screen. The same step updated in place,
  /// such as a waiting step with a new status, keeps it, so the view knows when to move focus.
  public private(set) var stepIdentity = 0

  public let client: EngineClient
  public let messages: Messages
  /// The last step shown for each instance, shared by the views of one renderer, or nil.
  public let cache: StepCache?

  /// Values typed into fields, by `bind`, until the step changes.
  private var edited: [String: JSONValue] = [:]
  /// A person's action that arrived while a request was in flight, sent once it is answered.
  private var pending: (action: String, values: [String: JSONValue])?
  /// The instance the engine did not let the person see, to come back to once they have signed in.
  private var refusedHref: String?
  /// The newest version the engine announced while a request was in flight.
  private var behind = 0

  /// Where a preview's fired actions go; nil for a model that talks to an engine.
  private let previewFired: (@MainActor (String, [String: JSONValue]) -> Void)?

  public init(client: EngineClient, messages: Messages = Messages(), cache: StepCache? = nil) {
    self.client = client
    self.messages = messages
    self.cache = cache
    self.previewFired = nil
  }

  /// A model that shows one step and talks to no engine, for galleries, previews and snapshot
  /// tests. Actions the step offers stay enabled; firing one calls `fired` with its values.
  public init(
    previewing step: Step, messages: Messages = Messages(),
    fired: @escaping @MainActor (String, [String: JSONValue]) -> Void = { _, _ in }
  ) {
    let language = step.language
    self.client = EngineClient(
      configuration: EngineConfiguration(engine: URL(string: "preview:")!, languages: { [language] }),
      transport: RefusingTransport())
    self.messages = messages
    self.cache = nil
    self.previewFired = fired
    self.step = step
    self.stepIdentity = 1
  }

  /// Whether this model only previews a step, and talks to no engine.
  public var isPreview: Bool { previewFired != nil }

  /// The language of the step on screen, or the user's first language before there is one.
  public var language: String { step?.language ?? client.configuration.languages().first ?? "en" }

  /// The renderer's text for a key, in the step's language.
  public func text(_ key: Messages.Key) -> String { messages.text(key, language) }

  /// Whether an action can be fired now: the engine offers it, and the engine was reachable.
  public func offers(_ action: String) -> Bool { step?.offers(action) == true && !offline }

  // MARK: Loading

  /// Starts an instance of a journey and shows its first step.
  public func start(journey: String, context: JSONValue? = nil) async {
    refusedHref = nil
    await load(nil) { () async throws(EngineError) -> Step in try await self.client.start(journey: journey, context: context) }
  }

  /// Shows the instance at a URL, such as one from a deep link. When the cache holds its last
  /// step, that shows at once, and then the current one is fetched.
  public func open(_ link: String) async {
    refusedHref = nil
    let href = client.instanceHref(link)
    if step == nil, let cached = cache?.step(for: client.url(href)) {
      show(cached, replacing: true)
      await sync()
      return
    }
    await load(href) { () async throws(EngineError) -> Step in try await self.client.step(href) }
  }

  /// Shows the journey that signs a person in, when the engine did not let them see an instance and
  /// `signInOffered` says so. Once they have signed in, the instance shows.
  public func signIn() async {
    guard let journey = client.configuration.signIn, refusedHref != nil, !busy else { return }
    await load(nil) { () async throws(EngineError) -> Step in try await self.client.start(journey: journey) }
  }

  /// Shows what `fetch` gives. `href` is the instance asked for, or nil when one is started.
  private func load(_ href: String?, signedIn: Bool = false, _ fetch: @escaping () async throws(EngineError) -> Step) async {
    busy = true
    defer { busy = false }
    do {
      let next = try await client.shown(try await fetch())
      if href != nil { refusedHref = nil }
      failure = nil
      signInOffered = false
      signingIn = refusedHref != nil
      reachedEngine()
      show(next, replacing: true)
    } catch {
      if isSessionEnded(error) { cache?.clear() }
      if let href { refusedHref = client.canSignIn && isRefusal(error, afterSignIn: signedIn) ? href : nil }
      // The sign-in journey is done with, whatever came of the instance.
      if signedIn { step = nil }
      failure = notice(for: error, offered: refusedHref != nil)
      signInOffered = refusedHref != nil
      signingIn = false
    }
  }

  /// Whether signing in may help: without a session, or for an instance that may be someone else's.
  private func isRefusal(_ error: EngineError, afterSignIn: Bool) -> Bool {
    guard case .problem(let p) = error else { return false }
    return p.status == 401 || (p.status == 404 && !afterSignIn)
  }

  private func isSessionEnded(_ error: EngineError) -> Bool {
    guard client.configuration.sessions != nil, case .problem(let p) = error else { return false }
    return p.status == 401
  }

  /// Without a valid session there is no step to show: takes it off the screen, to come back to after
  /// signing in.
  private func sessionEnded(_ shown: Step, _ error: EngineError) {
    // While signing in, still the instance the person asked for.
    refusedHref = client.canSignIn ? refusedHref ?? shown.href : nil
    failure = notice(for: error, offered: client.canSignIn)
    signInOffered = client.canSignIn
    signingIn = false
    pending = nil
    behind = 0
    cache?.clear()
    step = nil
    notice = nil
    fieldErrors = [:]
    edited = [:]
    offline = false
  }

  private func notice(for error: EngineError, offered: Bool = false) -> Notice {
    switch error {
    case _ where isSessionEnded(error):
      Notice(key: offered ? .signInNeeded : .sessionEnded, tone: .info, text: text(offered ? .signInNeeded : .sessionEnded))
    case .problem(let p) where offered && p.status == 404:
      Notice(key: .notFoundSignIn, tone: .critical, text: text(.notFoundSignIn))
    case .unreachable: Notice(key: .offline, tone: .critical, text: text(.offline))
    case .problem(let p) where p.status == 404: Notice(key: .notFound, tone: .critical, text: text(.notFound))
    default: Notice(key: .unavailable, tone: .critical, text: text(.unavailable))
    }
  }

  // MARK: Fields

  /// A field's value: what was typed, or else what the context holds at its `bind`.
  public func value(for bind: String) -> JSONValue? {
    edited[bind] ?? step?.context.value(at: bind)
  }

  /// Records what was typed into a field.
  public func setValue(_ value: JSONValue?, for bind: String) {
    edited[bind] = value ?? .null
  }

  /// The values of fields by their `bind`, as an event's body sends them.
  public func values(for binds: [String]) -> [String: JSONValue] {
    var out: [String: JSONValue] = [:]
    for bind in binds { if let v = value(for: bind) { out[bind] = v } }
    return out
  }

  // MARK: Actions

  /// Fires an action, as a component does when a person taps it or, with `auto`, on its own, such
  /// as a waiting step checking again. `values` are the fields the event sends, by `bind`.
  ///
  /// While a request is in flight, an automatic action is dropped, but a person's is kept and sent
  /// once the step is updated, if the engine still offers it.
  public func fire(_ action: String, values: [String: JSONValue] = [:], auto: Bool = false) async {
    if let previewFired {
      if step?.offers(action) == true && !auto { previewFired(action, values) }
      return
    }
    if busy {
      if !auto { pending = (action, values) }
      return
    }
    guard let current = step, let href = current.actions[action], !offline || !auto else { return }
    busy = true
    let back = refusedHref
    let token = back == nil ? nil : await client.token()
    let result: EventResult
    do throws(EngineError) {
      switch try await client.send(href, values: values, etag: current.etag) {
      case .step(let next):
        // The step signed the person in, which replaced the token: back to where they were.
        if let back, await client.token() != token {
          pending = nil
          await load(back, signedIn: true) { () async throws(EngineError) -> Step in try await self.client.step(back) }
          return
        }
        result = .step(try await client.shown(next))
      case .conflict(let next): result = .conflict(try await client.shown(next))
      case .problem(let problem):
        if isSessionEnded(.problem(problem)) { throw .problem(problem) }
        result = .problem(problem)
      }
    } catch {
      busy = false
      if isSessionEnded(error) {
        sessionEnded(current, error)
        return
      }
      offline = error.isUnreachable
      notice = error.isUnreachable ? Notice(key: .offline, tone: .critical, text: text(.offline)) : notice(for: error)
      return
    }
    reachedEngine()
    switch result {
    case .step(let next):
      show(next, replacing: replaces(next, current))
    case .conflict(let next):
      show(next, replacing: replaces(next, current))
      notice = Notice(key: .conflict, tone: .warning, text: messages.text(.conflict, next.language))
    case .problem(let problem):
      await refused(problem, sent: values)
    }
    busy = false
    await settle()
  }

  /// The system's back gesture: fires the step's `back` action if the engine offers one. Returns
  /// false when it does not, so the host can offer to leave the journey; the instance stays saved.
  public func back() async -> Bool {
    guard offers("back") else { return false }
    await fire("back")
    return true
  }

  private func refused(_ problem: Problem, sent values: [String: JSONValue]) async {
    let keys: [String: Messages.Key] = [
      "invalid-input": .invalidInput, "guard-failed": .guardFailed, "event-not-allowed": .notAllowed,
      "journey-finished": .finished, "invoke-failed": .unavailable,
    ]
    let key = keys[problem.slug] ?? (problem.status == 404 ? .notFound : .unavailable)
    let keep = problem.slug == "invalid-input" || problem.slug == "guard-failed"
    // Show the current step again, with what the person typed when the event was refused for it.
    if let before = step, let fetched = try? await client.step(before.href), let current = try? await client.shown(fetched) {
      let typed = keep ? edited.merging(values) { _, sent in sent } : [:]
      show(current, replacing: replaces(current, before))
      edited = typed
    }
    let language = step?.language ?? language
    fieldErrors = Dictionary(problem.errors.map { ($0.field, messages.field($0.message, language)) }) { first, _ in first }
    let tone: Notice.Tone = keep || problem.slug == "invoke-failed" ? .critical : .warning
    notice = Notice(key: key, tone: tone, text: messages.text(key, language))
  }

  /// A request got an answer: the engine is reachable, so actions work again and the notice
  /// that said otherwise goes.
  private func reachedEngine() {
    offline = false
    if notice?.key == .offline { notice = nil }
  }

  /// Whether a step takes another's place on screen: another state, or another instance.
  private func replaces(_ next: Step, _ shown: Step) -> Bool { next.href != shown.href || next.state != shown.state }

  /// Puts a step on screen. A new state replaces the old step; the same state is updated in place.
  private func show(_ next: Step, replacing: Bool) {
    // A version announced for the instance before says nothing about this one.
    if next.href != step?.href { behind = 0 }
    cache?.store(next, at: client.url(next.href))
    step = next
    notice = nil
    fieldErrors = [:]
    edited = [:]
    if replacing { stepIdentity += 1 }
  }

  /// After a request: sends a person's action that waited, or catches up with a newer version.
  private func settle() async {
    if let (action, values) = pending {
      pending = nil
      if offers(action) {
        await fire(action, values: values)
        return
      }
    }
    if behind > (step?.revision ?? 0) {
      behind = 0
      await sync()
    }
  }

  // MARK: Following changes

  /// The engine announced a version of the instance, from its change stream. When it is newer than
  /// the step on screen, fetch the current step, or wait for the request in flight first.
  public func announced(_ etag: String) async {
    let version = Step.revision(of: etag)
    guard version > (step?.revision ?? 0) else { return }
    if busy { behind = max(behind, version) } else { await sync() }
  }

  /// Fetches the current step. A fetch that finds the version already shown changes nothing, so a
  /// notice or what the person was typing stays.
  public func sync() async {
    guard let shown = step, !busy else { return }
    busy = true
    defer { busy = false }
    do {
      let current = try await client.shown(try await client.step(shown.href))
      reachedEngine()
      if current.href != shown.href || current.etag != shown.etag { show(current, replacing: replaces(current, shown)) }
    } catch {
      if isSessionEnded(error) {
        sessionEnded(shown, error)
      } else if error.isUnreachable {
        offline = true
        notice = Notice(key: .offline, tone: .critical, text: text(.offline))
      }
    }
  }

  /// Follows the instance's change stream until the task is cancelled or the journey ends, so a
  /// change made elsewhere shows here: on another device, in another window, or by a timer. Run it
  /// while the journey is on screen and the app is in the foreground. It reconnects after a
  /// dropped connection, and the stream's first event catches it up. When another instance takes
  /// its place on screen, such as a journey it called, it follows that one.
  public func follow(retryAfter delay: Duration = .seconds(2)) async {
    var wait = delay
    following: while !Task.isCancelled && !isPreview {
      guard let href = step?.href, step?.finished == false else { return }
      do {
        for try await etag in client.changes(href) {
          reachedEngine()
          wait = delay
          if step?.href == href { await announced(etag) }
          if step?.finished == true { return }
          if step?.href != href { continue following }
        }
      } catch let refused as StreamRefused where refused.status == 401 {
        // The session has ended, which the step's own request then says too.
        await sync()
      } catch {}
      try? await Task.sleep(for: wait)
      wait = min(wait * 2, .seconds(30))
    }
  }
}

/// A preview's transport: it sends nothing.
private struct RefusingTransport: HTTPTransport {
  func send(_ request: HTTPRequest) async throws -> HTTPResponse { throw URLError(.cancelled) }
  func lines(_ request: HTTPRequest) -> AsyncThrowingStream<String, Error> {
    AsyncThrowingStream { $0.finish(throwing: URLError(.cancelled)) }
  }
}

extension EngineError {
  var isUnreachable: Bool { if case .unreachable = self { true } else { false } }
}

/// The last step shown for each instance, in memory, so a view that opens an instance again, such
/// as when the person comes back to it, shows it at once and then checks for a newer version.
@MainActor
public final class StepCache {
  private var steps: [URL: Step] = [:]

  public nonisolated init() {}

  public func step(for url: URL) -> Step? { steps[url] }

  /// Forgets every step, as when a person signs out.
  public func clear() { steps = [:] }

  func store(_ step: Step, at url: URL) {
    guard !step.href.isEmpty else { return }
    steps[url] = step
  }
}
