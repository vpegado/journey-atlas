import Foundation
import Testing
@testable import JourneyAtlasCore

private let invoice = "/journeys/J-014/instances/fixture"
private let bankid = "/journeys/J-015/instances/fixture"

/// An engine whose host issues tokens, t1, t2 and so on: the invoice is for whoever has a token in
/// `allowed`.
private final class Guarded: @unchecked Sendable {
  private let lock = NSLock()
  private var valid: Set<String> = []
  private var allowed: Set<String> = []
  private var issued = 0
  private var theirs = true

  func admit(_ token: String, toInvoice: Bool = false) {
    lock.withLock {
      valid.insert(token)
      if toInvoice { allowed.insert(token) }
    }
  }
  func endAll() { lock.withLock { valid = [] } }
  /// Whoever signs in may not see the invoice.
  func invoiceIsSomeoneElses() { lock.withLock { theirs = false } }

  private func issue() -> String {
    issued += 1
    valid.insert("t\(issued)")
    return "t\(issued)"
  }

  func engine() -> FakeEngine { FakeEngine { [self] r in try lock.withLock { try answer(r) } } }

  private func answer(_ r: HTTPRequest) throws -> HTTPResponse {
    let token = r.headers["Authorization"].map { String($0.dropFirst("Bearer ".count)) } ?? ""
    let asked = "\(r.method) \(r.url.path)"
    if asked == "POST /sessions" { return HTTPResponse(status: 201, body: Data(#"{"token":"\#(issue())"}"#.utf8)) }
    if asked == "DELETE /sessions/current" {
      valid.remove(token)
      return HTTPResponse(status: 204)
    }
    guard valid.contains(token) else { return problem(401, "no-session") }
    switch asked {
    case "POST /journeys/J-014/instances":
      allowed.insert(token)
      return try Fixtures.response("J-014/add-client/empty.sv", status: 201)
    case "POST /journeys/J-015/instances": return try Fixtures.response("J-015/choose-device/scan-qr.sv", status: 201)
    case "GET \(invoice)", "POST \(invoice)/events/send":
      return allowed.contains(token) ? try Fixtures.response("J-014/confirm-details/filled-in.sv") : problem(404, "not-found")
    case "POST \(bankid)/events/other-device": return try Fixtures.response("J-015/waiting-qr/scan-qr.sv", etag: "\"v2\"")
    case "POST \(bankid)/events/collect":
      valid.remove(token)
      let signedIn = issue()
      if theirs { allowed.insert(signedIn) }
      var response = try Fixtures.response("J-015/identified/identified.sv", etag: "\"v3\"")
      response.headers["journey-token"] = signedIn
      return response
    default: return problem(404, "not-found")
    }
  }
}

private func asked(_ engine: FakeEngine) -> [String] {
  engine.requests.map { "\($0.method) \($0.url.path) \($0.headers["Authorization"]?.dropFirst("Bearer ".count) ?? "-")" }
}

private func guardedClient(_ engine: FakeEngine, _ store: any SessionStore, signIn: String? = "J-015") -> EngineClient {
  EngineClient(
    configuration: EngineConfiguration(engine: URL(string: "https://atlas.example.com")!, languages: { ["sv"] }, sessions: store, signIn: signIn),
    transport: engine)
}

@MainActor
@Suite struct SessionTests {
  private let host = Guarded()
  private let engine: FakeEngine
  private let store = MemorySessionStore()
  private let model: JourneyModel

  init() {
    engine = host.engine()
    model = JourneyModel(client: guardedClient(engine, store), cache: StepCache())
  }

  @Test func startingAJourneyStartsASession() async {
    await model.start(journey: "J-014")
    #expect(model.step?.state == "add-client")
    #expect(await store.token() == "t1")
    await model.open(invoice)
    #expect(asked(engine).prefix(3) == ["POST /sessions -", "POST /journeys/J-014/instances t1", "GET \(invoice) t1"])
  }

  @Test func twoStartsAtOnceShareASession() async throws {
    let client = guardedClient(engine, store)
    async let one = client.start(journey: "J-014")
    async let two = client.start(journey: "J-014")
    _ = try await (one, two)
    #expect(asked(engine).filter { $0.hasPrefix("POST /sessions ") }.count == 1)
  }

  @Test func startingWithASessionThatHasEndedStartsAnother() async {
    await store.save("old")
    await model.start(journey: "J-014")
    #expect(model.step?.state == "add-client")
    #expect(await store.token() == "t1")
  }

  @Test func aHostThatIssuesNoTokensIsUsedWithout() async throws {
    let open = FakeEngine { r in
      r.url.path == "/journeys/J-014/instances" ? try Fixtures.response("J-014/add-client/empty.sv", status: 201) : problem(404, "not-found")
    }
    #expect(try await guardedClient(open, store).start(journey: "J-014").state == "add-client")
    #expect(await store.token() == nil)
  }

  @Test func signingInBringsAPersonBackToTheInstance() async {
    await model.open(invoice)
    #expect(model.step == nil)
    #expect(model.failure?.key == .signInNeeded)
    #expect(model.signInOffered)

    await model.signIn()
    #expect(model.step?.state == "choose-device")
    #expect(model.signingIn)
    #expect(!model.signInOffered)
    await model.fire("other-device")
    #expect(model.signingIn)
    await model.fire("collect")
    #expect(model.step?.state == "confirm-details")
    #expect(!model.signingIn)
    #expect(model.failure == nil)
    #expect(!model.busy)
    #expect(await store.token() == "t2")
  }

  @Test func anInstanceOfSomeoneElseOffersToSignInOnce() async {
    await store.save("t0")
    host.admit("t0")
    host.invoiceIsSomeoneElses()
    await model.open(invoice)
    #expect(model.failure?.key == .notFoundSignIn)
    #expect(model.signInOffered)
    await model.signIn()
    await model.fire("other-device")
    await model.fire("collect")
    // Signed in, and still not theirs: signing in again would not help.
    #expect(model.step == nil)
    #expect(model.failure?.key == .notFound)
    #expect(!model.signInOffered)
  }

  @Test(arguments: ["fire", "sync"]) func aSessionThatEndsTakesTheStepOffTheScreen(by way: String) async {
    await store.save("t0")
    host.admit("t0", toInvoice: true)
    await model.open(invoice)
    model.setValue("typed", for: "client.name")
    host.endAll()
    if way == "fire" { await model.fire("send") } else { await model.sync() }
    #expect(model.step == nil)
    #expect(model.value(for: "client.name") == nil)
    #expect(model.failure?.key == .signInNeeded)
    #expect(model.signInOffered)
    #expect(!model.busy)
    #expect(model.cache?.step(for: model.client.url(invoice)) == nil)

    // One that ends while signing in still leads back to the invoice.
    await model.signIn()
    host.endAll()
    await model.fire("other-device")
    #expect(model.signInOffered)
    await model.signIn()
    await model.fire("other-device")
    await model.fire("collect")
    #expect(model.step?.state == "confirm-details")
  }

  @Test func withoutASignInJourneyThePersonIsOnlyTold() async {
    let model = JourneyModel(client: guardedClient(engine, store, signIn: nil))
    await model.open(invoice)
    #expect(model.failure?.key == .sessionEnded)
    #expect(!model.signInOffered)
    await model.signIn()
    #expect(model.step == nil)
  }

  @Test func aRequestWhoseTokenWasReplacedOnItsWayIsSentAgain() async throws {
    // The first looks give the token from before the sign-in, as when both happen at once.
    actor Racing: SessionStore {
      var looks = 0
      func token() -> String? {
        looks += 1
        return looks <= 2 ? "old" : "new"
      }
      func save(_ token: String?) {}
    }
    host.admit("new", toInvoice: true)
    #expect(try await guardedClient(engine, Racing()).step(invoice).state == "confirm-details")
    #expect(asked(engine) == ["GET \(invoice) old", "GET \(invoice) new"])
  }

  @Test func signingOutEndsTheSessionAndForgetsTheToken() async throws {
    let client = guardedClient(engine, store)
    try await client.signOut()
    #expect(engine.requests.isEmpty)
    _ = try await client.start(journey: "J-014")
    try await client.signOut()
    #expect(await store.token() == nil)
    #expect(asked(engine).last == "DELETE /sessions/current t1")
    // Also when the engine cannot be reached.
    await store.save("t9")
    await #expect(throws: EngineError.self) { try await guardedClient(FakeEngine { _ in throw Offline() }, store).signOut() }
    #expect(await store.token() == nil)
  }

  @Test func aLinkToAnotherSiteGetsNeitherTheTokenNorTheHostsHeaders() async {
    await store.save("secret")
    let client = client(engine, sessions: store)
    for link in ["https://evil.example\(invoice)", "http://atlas.example.com\(invoice)", "https://atlas.example.com:444\(invoice)"] {
      _ = try? await client.step(link)
      #expect(engine.requests.last?.headers["Authorization"] == nil, "\(link)")
    }
    _ = try? await client.step("https://ATLAS.example.com:443\(invoice)")
    #expect(engine.requests.last?.headers["Authorization"] == "Bearer secret")
  }
}
