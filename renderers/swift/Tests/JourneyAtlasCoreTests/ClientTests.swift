import Foundation
import Testing
@testable import JourneyAtlasCore

@Suite struct Representations {
  @Test func everyFixtureDecodes() throws {
    let names = Fixtures.all
    #expect(names.count == 172)
    for name in names {
      let step = try Fixtures.step(name)
      #expect(step.instance == "fixture")
      #expect(step.href.hasSuffix("/instances/fixture"))
      if step.finished { #expect(step.actions.isEmpty) }
    }
  }

  @Test func viewNodes() throws {
    let step = try Fixtures.step("J-014/confirm-details/filled-in.sv")
    let view = try #require(step.view)
    #expect(view.component == "ReviewAndConfirm@2")
    #expect(view.name == "ReviewAndConfirm" && view.major == 2)
    #expect(view.nested("primaryAction")?.props["label"] == "Skicka faktura")
    let names = view.allNodes.map(\.name)
    #expect(names.filter { $0 == "Button" }.count == 3)  // send, edit, and change client in a summary item
    #expect(names.contains("SummaryItem"))
    #expect(step.context.value(at: "invoice.amount") == 12500)
    #expect(step.offers("send") && !step.offers("timeout"))
    #expect(step.language == "sv")
  }

  @Test func aFallbackStepHasNoViewAndNoActions() throws {
    let body = Data("""
      {"journey": "J-014", "version": 1, "instance": "fixture", "state": "create-invoice", "view": null,
       "fallback": {"reason": "update", "components": ["Form@4"]}, "context": {}, "actions": {},
       "links": {"self": {"href": "/journeys/J-014/instances/fixture"}}}
      """.utf8)
    let step = try Step(representation: body, etag: "\"v2\"", language: "sv")
    #expect(step.view == nil)
    #expect(step.fallback == Fallback(reason: "update", components: ["Form@4"]))
    #expect(step.actions.isEmpty)
    #expect(step.revision == 2)
    #expect(try Fixtures.step("J-014/add-client/empty.en").fallback == nil)
  }

  @Test func revisions() {
    #expect(Step.revision(of: "\"v12\"") == 12)
    #expect(Step.revision(of: "W/\"v3\"") == 3)
    #expect(Step.revision(of: nil) == 0)
  }
}

@Suite struct AppStorePages {
  @Test func looksUpTheBundleOnceAndKeepsTheAnswer() async throws {
    let lookup = FakeEngine { _ in
      HTTPResponse(status: 200, body: Data(#"{"resultCount": 1, "results": [{"trackViewUrl": "https://apps.apple.com/app/id123"}]}"#.utf8))
    }
    let store = AppStore(bundleID: "com.example.atlas", transport: lookup)
    #expect(await store.appPage()?.absoluteString == "https://apps.apple.com/app/id123")
    #expect(await store.appPage()?.absoluteString == "https://apps.apple.com/app/id123")
    #expect(lookup.requests.count == 1)
    let r = try #require(lookup.requests.first)
    #expect(r.url.absoluteString == "https://itunes.apple.com/lookup?bundleId=com.example.atlas")
  }

  @Test func noPageWhenTheAppIsNotInTheStore() async {
    let none = FakeEngine { _ in HTTPResponse(status: 200, body: Data(#"{"resultCount": 0, "results": []}"#.utf8)) }
    #expect(await AppStore(bundleID: "com.example.dev", transport: none).appPage() == nil)
    #expect(await AppStore(bundleID: nil, transport: none).appPage() == nil)
    let offline = FakeEngine { _ in throw Offline() }
    #expect(await AppStore(bundleID: "com.example.atlas", transport: offline).appPage() == nil)
  }
}

@Suite struct Requests {
  @Test func headersOnEveryRequest() async throws {
    let engine = FakeEngine { _ in try Fixtures.response("J-014/add-client/empty.en") }
    _ = try await client(engine).step("/journeys/J-014/instances/fixture")
    let r = try #require(engine.requests.first)
    #expect(r.method == "GET")
    #expect(r.url.absoluteString == "https://atlas.example.com/journeys/J-014/instances/fixture")
    #expect(r.headers["Accept"] == "application/vnd.journey-atlas+json; version=1")
    #expect(r.headers["Accept-Language"] == "sv-SE, en;q=0.9")
    #expect(r.headers["Journey-Channel"] == "ios")
    #expect(r.headers["Journey-Components"] == "Button@1, Form@3")
    #expect(r.headers["Journey-Client"] == "com.example.atlas/1.4.0")
    #expect(r.headers["Authorization"] == "Bearer t")
  }

  @Test func noClientWithoutOne() async throws {
    let engine = FakeEngine { _ in try Fixtures.response("J-014/add-client/empty.en") }
    let configuration = EngineConfiguration(engine: URL(string: "https://atlas.example.com")!, client: nil)
    _ = try await EngineClient(configuration: configuration, transport: engine).step("/journeys/J-014/instances/fixture")
    #expect(engine.requests.first?.headers["Journey-Client"] == nil)
  }

  @Test func acceptLanguageWeights() {
    #expect(EngineClient.acceptLanguage(["sv-SE"]) == "sv-SE")
    #expect(EngineClient.acceptLanguage(["sv-SE", "sv", "en"]) == "sv-SE, sv;q=0.9, en;q=0.8")
  }

  @Test func linksResolveAgainstTheEngineWithItsBasePath() {
    let c = EngineClient(configuration: EngineConfiguration(engine: URL(string: "https://x.example/atlas")!), transport: FakeEngine())
    #expect(c.url("/atlas/journeys/J-014/instances/1").absoluteString == "https://x.example/atlas/journeys/J-014/instances/1")
  }

  @Test func startPostsTheContext() async throws {
    let engine = FakeEngine { _ in try Fixtures.response("J-014/add-client/empty.en", status: 201) }
    let c = EngineClient(configuration: EngineConfiguration(engine: URL(string: "https://x.example/atlas")!), transport: engine)
    let step = try await c.start(journey: "J-014", context: ["client": ["name": "Acme AB"]])
    #expect(step.state == "add-client")
    let r = try #require(engine.requests.first)
    #expect(r.method == "POST")
    #expect(r.url.absoluteString == "https://x.example/atlas/journeys/J-014/instances")
    #expect(r.headers["Content-Type"] == "application/json")
    #expect(try JSONDecoder().decode(JSONValue.self, from: r.body!) == ["client": ["name": "Acme AB"]])
  }

  @Test func eventsSendValuesAndIfMatch() async throws {
    let engine = FakeEngine { _ in try Fixtures.response("J-014/create-invoice/empty.en", etag: "\"v2\"") }
    let result = try await client(engine).send(
      "/journeys/J-014/instances/fixture/events/save", values: ["client.name": "Acme AB"], etag: "\"v1\"")
    guard case .step(let step) = result else { Issue.record("expected a step"); return }
    #expect(step.state == "create-invoice" && step.etag == "\"v2\"")
    let r = try #require(engine.requests.first)
    #expect(r.headers["If-Match"] == "\"v1\"")
    #expect(try JSONDecoder().decode(JSONValue.self, from: r.body!) == ["client.name": "Acme AB"])
  }

  @Test func conflictsAndProblems() async throws {
    let conflict = FakeEngine { _ in try Fixtures.response("J-014/confirm-details/filled-in.en", etag: "\"v4\"", status: 412) }
    guard case .conflict(let step) = try await client(conflict).send("/e", values: [:], etag: "\"v1\"") else {
      Issue.record("expected a conflict"); return
    }
    #expect(step.etag == "\"v4\"")
    let refused = FakeEngine { _ in problem(422, "invalid-input", errors: [["field": "client.name", "message": "is required"]]) }
    guard case .problem(let p) = try await client(refused).send("/e", values: [:], etag: nil) else {
      Issue.record("expected a problem"); return
    }
    #expect(p.slug == "invalid-input" && p.status == 422 && p.errors.first?.field == "client.name")
  }

  @Test func unreachableAndNotFound() async throws {
    await #expect(throws: EngineError.self) { try await client(FakeEngine { _ in throw Offline() }).step("/x") }
    do {
      _ = try await client(FakeEngine { _ in problem(404, "not-found") }).step("/x")
      Issue.record("expected an error")
    } catch {
      guard case .problem(let p) = error else { Issue.record("expected a problem"); return }
      #expect(p.status == 404 && p.slug == "not-found")
    }
  }

  @Test func changeStream() async throws {
    let engine = FakeEngine()
    engine.streamLines = [
      "event: change", "data: {\"etag\":\"\\\"v3\\\"\"}", "",
      ": keep-alive", "",
      "event: other", "data: {\"etag\":\"\\\"v9\\\"\"}", "",
      "event: change", "data: {\"etag\":\"\\\"v4\\\"\"}", "",
    ]
    var etags: [String] = []
    for try await etag in client(engine).changes("/journeys/J-014/instances/fixture") { etags.append(etag) }
    #expect(etags == ["\"v3\"", "\"v4\""])
    let r = try #require(engine.requests.first)
    #expect(r.url.path == "/journeys/J-014/instances/fixture/changes")
    #expect(r.headers["Accept"] == "text/event-stream")
  }
}

@Suite struct Formatting {
  let nbsp = "\u{00A0}"
  let narrow = "\u{202F}"

  func plain(_ s: String) -> String { s.replacingOccurrences(of: nbsp, with: " ").replacingOccurrences(of: narrow, with: " ") }

  @Test func currencyNumberAndDate() {
    #expect(plain(ValueFormat.currency.format(12500, language: "sv", currency: "SEK")) == "12 500 kr")
    #expect(plain(ValueFormat.currency.format(12.5, language: "sv", currency: "SEK")) == "12,50 kr")
    #expect(plain(ValueFormat.number.format(1234.5, language: "en")) == "1,234.5")
    #expect(ValueFormat.date.format("2026-12-31", language: "sv") == "31 december 2026")
    #expect(ValueFormat.date.format("2026-12-31", language: "en") == "December 31, 2026")
  }

  @Test func otherValues() {
    #expect(ValueFormat.text.format("Acme AB", language: "en") == "Acme AB")
    #expect(ValueFormat.text.format(nil, language: "en") == "–")
    #expect(ValueFormat.text.format("", language: "en") == "–")
    #expect(ValueFormat.date.format("soon", language: "en") == "soon")
    #expect(ValueFormat.currency.format(5, language: "en") == "5")
  }
}

@Suite struct MessageTexts {
  @Test func languagesAndFallbacks() {
    let m = Messages(["de": [.offline: "Keine Verbindung."], "sv": [.finished: "Klart."]])
    #expect(m.text(.offline, "de-DE") == "Keine Verbindung.")
    #expect(m.text(.unavailable, "de") == Messages.defaults["en"]![.unavailable])
    #expect(m.text(.finished, "sv") == "Klart.")
    #expect(m.text(.notAllowed, "sv-SE") == "Det går inte att göra i det här steget.")
    #expect(m.field("is required", "sv") == "Fyll i fältet.")
    #expect(m.field("must be a date (YYYY-MM-DD)", "en") == "Enter a date.")
    #expect(m.field("whatever", "en") == "This value can't be used.")
  }

  @Test func everyKeyInEveryLanguage() {
    for (_, table) in Messages.defaults { #expect(Set(table.keys) == Set(Messages.Key.allCases)) }
  }
}

@Suite struct Addresses {
  @Test func aStepHasItsAddressInTheWebRenderer() throws {
    let body = """
      {"journey": "J-015", "version": 3, "path": "identify-with-bankid", "instance": "3f2a", "state": "waiting-qr",
       "stage": "approve", "view": null, "context": {}, "actions": {}, "links": {"self": {"href": "/atlas/journeys/J-015/instances/3f2a"}}}
      """
    let step = try Step(representation: Data(body.utf8), etag: "\"v2\"", language: "en")
    #expect(step.path == "identify-with-bankid")
    #expect(step.stage == "approve")
    #expect(step.address == "/identify-with-bankid/3f2a/approve")
    // Without a stage, or from an engine that sends no path.
    #expect(Step(journey: "J-015", version: 3, instance: "3f2a", state: "done", view: nil).address == "/J-015/3f2a")
  }

  @Test func aLinkToAnAddressOpensTheInstanceOnTheEngine() {
    let engine = URL(string: "https://atlas.example.com/atlas")!
    let client = EngineClient(
      configuration: EngineConfiguration(engine: engine, web: URL(string: "https://example.com/app")), transport: FakeEngine())
    let instance = "/atlas/journeys/identify-with-bankid/instances/3f2a"
    #expect(client.instanceHref("https://example.com/app/identify-with-bankid/3f2a/approve") == instance)
    #expect(client.instanceHref("/app/identify-with-bankid/3f2a") == instance)
    // The engine's own URLs, and links that are no address, stay as they are.
    #expect(client.instanceHref("/atlas/journeys/J-015/instances/3f2a") == "/atlas/journeys/J-015/instances/3f2a")
    #expect(client.instanceHref("https://example.com/app/help") == "https://example.com/app/help")
    // Without a web base path, the address starts at the root.
    let root = EngineClient(
      configuration: EngineConfiguration(engine: engine, web: URL(string: "https://example.com")), transport: FakeEngine())
    #expect(root.instanceHref("https://example.com/identify-with-bankid/3f2a/approve?utm=x") == instance)
  }
}
