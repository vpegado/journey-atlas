import Foundation
import Testing
@testable import JourneyAtlasCore

private let instance = "/journeys/J-014/instances/fixture"
private func event(_ name: String) -> String { "\(instance)/events/\(name)" }

/// A fake engine that answers by method and path, with answers a test can change as it goes. They
/// are `@Sendable`, as the engine asks for them off the main actor that the suites run on.
private final class Routes: @unchecked Sendable {
  private let lock = NSLock()
  private var table: [String: @Sendable () throws -> HTTPResponse] = [:]

  subscript(key: String) -> (@Sendable () throws -> HTTPResponse)? {
    get { lock.withLock { table[key] } }
    set { lock.withLock { table[key] = newValue } }
  }

  func engine() -> FakeEngine {
    FakeEngine { [self] r in
      guard let answer = self["\(r.method) \(r.url.path)"] else { return problem(404, "not-found") }
      return try answer()
    }
  }
}

@MainActor
@Suite struct JourneyModelTests {
  private let routes = Routes()
  private let engine: FakeEngine
  private let model: JourneyModel

  init() throws {
    engine = routes.engine()
    model = JourneyModel(client: client(engine))
    routes["GET \(instance)"] = { try Fixtures.response("J-014/confirm-details/filled-in.sv") }
  }

  @Test func opensAnInstance() async throws {
    await model.open(instance)
    #expect(model.step?.state == "confirm-details")
    #expect(model.stepIdentity == 1)
    #expect(model.language == "sv")
    #expect(model.failure == nil)
  }

  @Test func startsAJourney() async throws {
    routes["POST /journeys/J-014/instances"] = { try Fixtures.response("J-014/add-client/empty.sv", status: 201) }
    await model.start(journey: "J-014")
    #expect(model.step?.state == "add-client")
  }

  @Test func loadFailures() async throws {
    await model.open("/journeys/J-014/instances/gone")
    #expect(model.step == nil)
    #expect(model.failure?.key == .notFound)
    let offline = JourneyModel(client: client(FakeEngine { _ in throw Offline() }))
    await offline.open(instance)
    #expect(offline.failure?.key == .offline)
  }

  @Test func aNewStateReplacesTheStep() async throws {
    await model.open(instance)
    routes["POST \(event("send"))"] = { try Fixtures.response("J-014/invoice-sent/filled-in.sv", etag: "\"v2\"") }
    model.setValue("typed", for: "client.name")
    await model.fire("send")
    #expect(model.step?.state == "invoice-sent")
    #expect(model.stepIdentity == 2)
    #expect(model.value(for: "client.name") == "Acme AB")  // what was typed does not carry over
    #expect(engine.requests.last?.headers["If-Match"] == "\"v1\"")
  }

  @Test func theSameStateIsUpdatedInPlace() async throws {
    await model.open(instance)
    routes["POST \(event("edit-client"))"] = { try Fixtures.response("J-014/confirm-details/filled-in.sv", etag: "\"v2\"") }
    await model.fire("edit-client")
    #expect(model.step?.etag == "\"v2\"")
    #expect(model.stepIdentity == 1)
  }

  @Test func anActionTheEngineDoesNotOfferIsNotSent() async throws {
    await model.open(instance)
    await model.fire("timeout")
    #expect(engine.requests.count == 1)
  }

  @Test func conflictShowsTheCurrentStepWithANotice() async throws {
    await model.open(instance)
    routes["POST \(event("send"))"] = { try Fixtures.response("J-014/send-failed/filled-in.sv", etag: "\"v5\"", status: 412) }
    await model.fire("send")
    #expect(model.step?.state == "send-failed")
    #expect(model.notice?.key == .conflict && model.notice?.tone == .warning)
    #expect(model.notice?.text.hasPrefix("Steget ändrades") == true)
  }

  @Test func invalidInputKeepsWhatWasTyped() async throws {
    routes["GET \(instance)"] = { try Fixtures.response("J-014/add-client/empty.sv") }
    await model.open(instance)
    routes["POST /journeys/J-014/instances/fixture/events/save"] = {
      problem(422, "invalid-input", errors: [["field": "client.email", "message": "must be an email address"]])
    }
    model.setValue("Acme AB", for: "client.name")
    await model.fire("save", values: model.values(for: ["client.name", "client.email"]).merging(["client.email": "nope"]) { $1 })
    #expect(model.step?.state == "add-client")
    #expect(model.notice?.key == .invalidInput && model.notice?.tone == .critical)
    #expect(model.fieldErrors["client.email"] == "Värdet kan inte användas.")
    #expect(model.value(for: "client.name") == "Acme AB")
    #expect(model.value(for: "client.email") == "nope")
  }

  @Test func otherRefusalsShowTheCurrentStep() async throws {
    await model.open(instance)
    model.setValue("typed", for: "client.name")
    routes["POST \(event("send"))"] = { problem(409, "event-not-allowed") }
    await model.fire("send")
    #expect(model.notice?.key == .notAllowed && model.notice?.tone == .warning)
    #expect(model.value(for: "client.name") == "Acme AB")
    routes["POST \(event("send"))"] = { problem(502, "invoke-failed") }
    await model.fire("send")
    #expect(model.notice?.key == .unavailable && model.notice?.tone == .critical)
  }

  @Test func offlineDisablesActionsUntilARequestGetsThrough() async throws {
    await model.open(instance)
    routes["POST \(event("send"))"] = { throw Offline() }
    await model.fire("send")
    #expect(model.offline)
    #expect(model.notice?.key == .offline)
    #expect(!model.offers("send"))
    #expect(model.step?.state == "confirm-details")
    let sent = engine.requests.count
    await model.fire("send", auto: true)  // an automatic action waits for the connection
    #expect(engine.requests.count == sent)
    routes["POST \(event("send"))"] = { try Fixtures.response("J-014/invoice-sent/filled-in.sv", etag: "\"v2\"") }
    await model.fire("send")  // a person can try again
    #expect(!model.offline && model.step?.state == "invoice-sent")
  }

  @Test func aTapDuringARequestIsSentAfterIt() async throws {
    await model.open(instance)
    routes["POST \(event("edit-client"))"] = { try Fixtures.response("J-014/confirm-details/filled-in.sv", etag: "\"v2\"") }
    routes["POST \(event("send"))"] = { try Fixtures.response("J-014/invoice-sent/filled-in.sv", etag: "\"v3\"") }
    engine.hold()
    async let first: Void = model.fire("edit-client", auto: true)
    await engine.received(2)
    await model.fire("send")  // a tap while the check is in flight
    await model.fire("edit", auto: true)  // another automatic action is dropped
    engine.release()
    await first
    #expect(engine.requests.map(\.url.path) == [instance, event("edit-client"), event("send")])
    #expect(model.step?.state == "invoice-sent")
  }

  @Test func announcedVersions() async throws {
    await model.open(instance)
    await model.announced("\"v1\"")  // the version on screen: nothing to fetch
    #expect(engine.requests.count == 1)
    routes["GET \(instance)"] = { try Fixtures.response("J-014/invoice-sent/filled-in.sv", etag: "\"v3\"") }
    await model.announced("\"v3\"")
    #expect(engine.requests.count == 2)
    #expect(model.step?.state == "invoice-sent" && model.stepIdentity == 2)
  }

  @Test func aVersionAnnouncedDuringARequestIsFetchedAfterIt() async throws {
    await model.open(instance)
    routes["POST \(event("edit-client"))"] = { try Fixtures.response("J-014/confirm-details/filled-in.sv", etag: "\"v2\"") }
    engine.hold()
    async let first: Void = model.fire("edit-client")
    await engine.received(2)
    await model.announced("\"v5\"")
    routes["GET \(instance)"] = { try Fixtures.response("J-014/send-failed/filled-in.sv", etag: "\"v5\"") }
    engine.release()
    await first
    #expect(model.step?.state == "send-failed" && model.step?.etag == "\"v5\"")
  }

  @Test func aSyncThatFindsTheSameVersionKeepsTheNoticeAndFields() async throws {
    await model.open(instance)
    routes["POST \(event("send"))"] = { problem(409, "event-not-allowed") }
    await model.fire("send")
    model.setValue("typed", for: "client.name")
    await model.sync()
    #expect(model.notice?.key == .notAllowed)
    #expect(model.value(for: "client.name") == "typed")
  }

  @Test func backFiresTheStepsBackAction() async throws {
    await model.open(instance)
    #expect(await model.back() == false)  // confirm-details has no back action
    routes["GET \(instance)"] = { try Fixtures.response("J-015/waiting-qr/scan-qr.sv") }
    let qr = JourneyModel(client: client(routes.engine()))
    await qr.open(instance)
    #expect(qr.step?.offers("cancel") == true)
    #expect(await qr.back() == false)
  }

  @Test func followFetchesWhenTheStreamIsAhead() async throws {
    let engine = routes.engine()
    engine.streamLines = ["event: change", "data: {\"etag\":\"\\\"v1\\\"\"}", "", "event: change", "data: {\"etag\":\"\\\"v2\\\"\"}", ""]
    let model = JourneyModel(client: client(engine))
    await model.open(instance)
    routes["GET \(instance)"] = { try Fixtures.response("J-014/invoice-sent/filled-in.sv", etag: "\"v2\"") }
    await model.follow(retryAfter: .milliseconds(1))  // returns once the journey has finished
    #expect(model.step?.state == "invoice-sent")
  }
}

private let mailbox = "/journeys/T/instances/m1"
private let message = "/journeys/T/instances/c1"

/// A step of an instance, `m1` or `c1`, with a link to the other and an action. Outside the suite,
/// as the fake engine answers off the main actor.
private func rep(
  _ instance: String, _ state: String, etag: String = "\"v1\"", action: String? = nil, link: (String, String)? = nil, outcome: String? = nil
) -> HTTPResponse {
  let me = "/journeys/T/instances/\(instance)"
  var links = ["self": ["href": me]]
  if let link { links[link.0] = ["href": "/journeys/T/instances/\(link.1)"] }
  var body: [String: Any] = [
    "journey": "T", "version": 1, "instance": instance, "state": state, "context": [String: Any](), "links": links,
    "actions": action.map { [$0: ["href": "\(me)/events/\($0)"]] } ?? [:],
  ]
  if let outcome { body["outcome"] = outcome }
  let data = (try? JSONSerialization.data(withJSONObject: body)) ?? Data()
  return HTTPResponse(status: 200, headers: ["etag": etag, "content-language": "en"], body: data)
}

@Suite @MainActor struct LinkedInstances {
  @Test func aCalledJourneyTakesTheCallersPlaceAndGivesItBack() async throws {
    let routes = Routes()
    let model = JourneyModel(client: client(routes.engine()))
    routes["GET \(mailbox)"] = { rep("m1", "step", etag: "\"v5\"", action: "compose") }
    await model.open(mailbox)
    routes["POST \(mailbox)/events/compose"] = { rep("m1", "composing", etag: "\"v6\"", link: ("call", "c1")) }
    routes["GET \(message)"] = { rep("c1", "step", action: "send") }
    await model.fire("compose")
    #expect(model.step?.instance == "c1")
    #expect(model.stepIdentity == 2, "another instance is another step, though its state has the same name")
    // The called instance's versions are its own.
    routes["GET \(message)"] = { rep("c1", "failed", etag: "\"v2\"", action: "send") }
    await model.announced("\"v2\"")
    #expect(model.step?.state == "failed")
    routes["POST \(message)/events/send"] = { rep("c1", "sent", etag: "\"v3\"", link: ("return", "m1"), outcome: "success") }
    routes["GET \(mailbox)"] = { rep("m1", "inbox", etag: "\"v7\"") }
    await model.fire("send")
    #expect(model.step?.instance == "m1" && model.step?.state == "inbox")
    #expect(model.notice == nil)
  }

  @Test func openingAnInstanceFollowsItsLinks() async throws {
    let routes = Routes()
    let model = JourneyModel(client: client(routes.engine()))
    routes["GET \(mailbox)"] = { rep("m1", "over", link: ("next", "c1"), outcome: "success") }
    routes["GET \(message)"] = { rep("c1", "writing") }
    await model.open(mailbox)
    #expect(model.step?.instance == "c1")
  }

  @Test func aCallerThatGoesOnAMomentLaterIsWaitedFor() async throws {
    let routes = Routes()
    let engine = routes.engine()
    let model = JourneyModel(client: client(engine))
    routes["GET \(mailbox)"] = {
      // This read, and the one before it, came before the caller went on.
      let reads = engine.requests.filter { $0.url.path == mailbox }.count
      return reads < 3 ? rep("m1", "composing", link: ("call", "c1")) : rep("m1", "inbox", etag: "\"v2\"")
    }
    routes["GET \(message)"] = { rep("c1", "sent", link: ("return", "m1"), outcome: "success") }
    await model.open(message)
    #expect(model.step?.state == "inbox")
  }

  @Test func aCallerThatHasNotGoneOnIsUnavailable() async throws {
    let routes = Routes()
    let model = JourneyModel(client: client(routes.engine()))
    routes["GET \(mailbox)"] = { rep("m1", "composing", link: ("call", "c1")) }
    routes["GET \(message)"] = { rep("c1", "sent", link: ("return", "m1"), outcome: "success") }
    await model.open(mailbox)
    #expect(model.step == nil)
    #expect(model.failure?.key == .unavailable)
  }
}

@Suite @MainActor struct Previews {
  @Test func aPreviewShowsItsStepAndSendsNothing() async throws {
    let step = try Fixtures.step("J-014/create-invoice/filled-in.en")
    var fired: [(String, [String: JSONValue])] = []
    let model = JourneyModel(previewing: step) { fired.append(($0, $1)) }
    #expect(model.isPreview)
    #expect(model.step == step)
    #expect(model.stepIdentity == 1)
    #expect(model.offers("next"))
    await model.fire("next", values: ["client.name": "Acme AB"])
    await model.fire("next", auto: true)
    await model.fire("not-offered")
    #expect(fired.map(\.0) == ["next"])
    #expect(fired.first?.1 == ["client.name": "Acme AB"])
    #expect(model.step == step)
    #expect(model.notice == nil)
    await model.follow()
  }
}

@Suite @MainActor struct LiveSteps {
  private let bankID = "/journeys/J-015/instances/fixture"

  @Test func reopeningAnInstanceShowsItsLastStepAtOnceThenChecks() async throws {
    let cache = StepCache()
    let routes = Routes()
    routes["GET \(bankID)"] = { try Fixtures.response("J-015/waiting-qr/scan-qr.en", etag: "\"v3\"") }
    let first = JourneyModel(client: client(routes.engine()), cache: cache)
    await first.open(bankID)
    #expect(first.step?.etag == "\"v3\"")

    // The engine moved on while no view showed the instance. A new view shows the cached step
    // at once, then the current one.
    routes["GET \(bankID)"] = { try Fixtures.response("J-015/identified/identified.en", etag: "\"v4\"") }
    let engine = routes.engine()
    engine.hold()
    let second = JourneyModel(client: client(engine), cache: cache)
    let opening = Task { await second.open(bankID) }
    await engine.received(1)
    #expect(second.step?.state == "waiting-qr")
    #expect(second.stepIdentity == 1)
    engine.release()
    await opening.value
    #expect(second.step?.state == "identified")
    #expect(second.stepIdentity == 2)
    #expect(cache.step(for: second.client.url(bankID))?.etag == "\"v4\"")
  }

  @Test func theOfflineNoticeGoesWhenTheEngineIsReachedAgain() async throws {
    let routes = Routes()
    routes["GET \(bankID)"] = { try Fixtures.response("J-015/waiting-qr/scan-qr.en") }
    let engine = routes.engine()
    let model = JourneyModel(client: client(engine))
    await model.open(bankID)

    routes["POST \(bankID)/events/cancel"] = { throw Offline() }
    routes["GET \(bankID)"] = { throw Offline() }
    await model.fire("cancel")
    #expect(model.offline)
    #expect(model.notice?.key == .offline)
    #expect(!model.offers("cancel"))
    await model.fire("collect", auto: true)
    #expect(engine.requests.count == 2, "a waiting step's own check is not sent while offline")
    await model.sync()
    #expect(model.offline, "still unreachable")

    routes["GET \(bankID)"] = { try Fixtures.response("J-015/waiting-qr/scan-qr.en") }
    await model.sync()
    #expect(!model.offline)
    #expect(model.notice == nil)
    #expect(model.offers("cancel"))
    #expect(model.stepIdentity == 1, "the same version changes nothing else")
  }
}
