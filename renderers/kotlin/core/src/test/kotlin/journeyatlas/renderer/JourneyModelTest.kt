package journeyatlas.renderer

import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import mockwebserver3.MockResponse

private const val INSTANCE = "/journeys/J-014/instances/fixture"
private fun event(name: String) = "$INSTANCE/events/$name"

class JourneyModelTest {
    private val routes = Routes().apply { this["GET $INSTANCE"] = { Fixtures.response("J-014/confirm-details/filled-in.sv") } }
    private val model = JourneyModel(routes.client())
    private val state get() = model.state.value
    private val paths get() = List(routes.server.requestCount) { routes.server.takeRequest().url.encodedPath }

    @AfterTest
    fun stop() = routes.server.close()

    @Test
    fun opensAnInstance() = runTest {
        model.open(INSTANCE)
        assertEquals("confirm-details", state.step?.state)
        assertEquals(1, state.stepIdentity)
        assertEquals("sv", model.language)
        assertNull(state.failure)
    }

    @Test
    fun startsAJourney() = runTest {
        routes["POST /journeys/J-014/instances"] = { Fixtures.response("J-014/add-client/empty.sv", status = 201) }
        model.start("J-014")
        assertEquals("add-client", state.step?.state)
    }

    @Test
    fun loadFailures() = runTest {
        model.open("/journeys/J-014/instances/gone")
        assertNull(state.step)
        assertEquals(Messages.Key.NotFound, state.failure?.key)
        val offline = JourneyModel(EngineClient(EngineConfiguration("http://127.0.0.1:9/")))
        offline.open(INSTANCE)
        assertEquals(Messages.Key.Offline, offline.state.value.failure?.key)
    }

    @Test
    fun aNewStateReplacesTheStep() = runTest {
        model.open(INSTANCE)
        routes["POST ${event("send")}"] = { Fixtures.response("J-014/invoice-sent/filled-in.sv", "\"v2\"") }
        model.setValue("client.name", JsonPrimitive("typed"))
        model.fire("send")
        assertEquals("invoice-sent", state.step?.state)
        assertEquals(2, state.stepIdentity)
        assertEquals(JsonPrimitive("Acme AB"), state.value("client.name"))
    }

    @Test
    fun theSameStateIsUpdatedInPlace() = runTest {
        model.open(INSTANCE)
        routes["POST ${event("edit-client")}"] = { Fixtures.response("J-014/confirm-details/filled-in.sv", "\"v2\"") }
        model.fire("edit-client")
        assertEquals("\"v2\"", state.step?.etag)
        assertEquals(1, state.stepIdentity)
    }

    @Test
    fun anActionTheEngineDoesNotOfferIsNotSent() = runTest {
        model.open(INSTANCE)
        model.fire("timeout")
        assertEquals(1, routes.server.requestCount)
    }

    @Test
    fun conflictShowsTheCurrentStepWithANotice() = runTest {
        model.open(INSTANCE)
        routes["POST ${event("send")}"] = { Fixtures.response("J-014/send-failed/filled-in.sv", "\"v5\"", status = 412) }
        model.fire("send")
        assertEquals("send-failed", state.step?.state)
        assertEquals(Messages.Key.Conflict, state.notice?.key)
        assertEquals(Notice.Tone.Warning, state.notice?.tone)
        assertTrue(state.notice!!.text.startsWith("Steget ändrades"))
    }

    @Test
    fun invalidInputKeepsWhatWasTyped() = runTest {
        routes["GET $INSTANCE"] = { Fixtures.response("J-014/add-client/empty.sv") }
        model.open(INSTANCE)
        routes["POST ${event("save")}"] = { problem(422, "invalid-input", listOf("client.email" to "must be an email address")) }
        model.setValue("client.name", JsonPrimitive("Acme AB"))
        model.fire("save", model.values(listOf("client.name")) + ("client.email" to JsonPrimitive("nope")))
        assertEquals("add-client", state.step?.state)
        assertEquals(Messages.Key.InvalidInput, state.notice?.key)
        assertEquals(Notice.Tone.Critical, state.notice?.tone)
        assertEquals("Värdet kan inte användas.", state.fieldErrors["client.email"])
        assertEquals(JsonPrimitive("Acme AB"), state.value("client.name"))
        assertEquals(JsonPrimitive("nope"), state.value("client.email"))
    }

    @Test
    fun otherRefusalsShowTheCurrentStep() = runTest {
        model.open(INSTANCE)
        model.setValue("client.name", JsonPrimitive("typed"))
        routes["POST ${event("send")}"] = { problem(409, "event-not-allowed") }
        model.fire("send")
        assertEquals(Messages.Key.NotAllowed, state.notice?.key)
        assertEquals(Notice.Tone.Warning, state.notice?.tone)
        assertEquals(JsonPrimitive("Acme AB"), state.value("client.name"))
        routes["POST ${event("send")}"] = { problem(502, "invoke-failed") }
        model.fire("send")
        assertEquals(Messages.Key.Unavailable, state.notice?.key)
        assertEquals(Notice.Tone.Critical, state.notice?.tone)
    }

    @Test
    fun offlineDisablesActionsUntilARequestGetsThrough() = runTest {
        model.open(INSTANCE)
        routes["POST ${event("send")}"] = { MockResponse.Builder().onResponseStart(mockwebserver3.SocketEffect.ShutdownConnection).build() }
        model.fire("send")
        assertTrue(state.offline)
        assertEquals(Messages.Key.Offline, state.notice?.key)
        assertFalse(state.offers("send"))
        assertEquals("confirm-details", state.step?.state)
        val sent = routes.server.requestCount
        model.fire("send", auto = true)
        assertEquals(sent, routes.server.requestCount)
        routes["POST ${event("send")}"] = { Fixtures.response("J-014/invoice-sent/filled-in.sv", "\"v2\"") }
        model.fire("send")
        assertFalse(state.offline)
        assertEquals("invoice-sent", state.step?.state)
    }

    @Test
    fun aTapDuringARequestIsSentAfterIt() = runTest {
        model.open(INSTANCE)
        routes["POST ${event("edit-client")}"] = { Fixtures.response("J-014/confirm-details/filled-in.sv", "\"v2\"") }
        routes["POST ${event("send")}"] = { Fixtures.response("J-014/invoice-sent/filled-in.sv", "\"v3\"") }
        routes.hold()
        val first = launch { model.fire("edit-client", auto = true) }
        testScheduler.runCurrent()
        routes.received(2)
        model.fire("send")
        model.fire("edit", auto = true)
        routes.release()
        first.join()
        assertEquals(listOf(INSTANCE, event("edit-client"), event("send")), paths)
        assertEquals("invoice-sent", state.step?.state)
    }

    @Test
    fun announcedVersions() = runTest {
        model.open(INSTANCE)
        model.announced("\"v1\"")
        assertEquals(1, routes.server.requestCount)
        routes["GET $INSTANCE"] = { Fixtures.response("J-014/invoice-sent/filled-in.sv", "\"v3\"") }
        model.announced("\"v3\"")
        assertEquals(2, routes.server.requestCount)
        assertEquals("invoice-sent", state.step?.state)
        assertEquals(2, state.stepIdentity)
    }

    @Test
    fun aVersionAnnouncedDuringARequestIsFetchedAfterIt() = runTest {
        model.open(INSTANCE)
        routes["POST ${event("edit-client")}"] = { Fixtures.response("J-014/confirm-details/filled-in.sv", "\"v2\"") }
        routes.hold()
        val first = launch { model.fire("edit-client") }
        testScheduler.runCurrent()
        routes.received(2)
        model.announced("\"v5\"")
        routes["GET $INSTANCE"] = { Fixtures.response("J-014/send-failed/filled-in.sv", "\"v5\"") }
        routes.release()
        first.join()
        assertEquals("send-failed", state.step?.state)
        assertEquals("\"v5\"", state.step?.etag)
    }

    @Test
    fun aSyncThatFindsTheSameVersionKeepsTheNoticeAndFields() = runTest {
        model.open(INSTANCE)
        routes["POST ${event("send")}"] = { problem(409, "event-not-allowed") }
        model.fire("send")
        model.setValue("client.name", JsonPrimitive("typed"))
        model.sync()
        assertEquals(Messages.Key.NotAllowed, state.notice?.key)
        assertEquals(JsonPrimitive("typed"), state.value("client.name"))
    }

    @Test
    fun backFiresOnlyAnOfferedBackAction() = runTest {
        model.open(INSTANCE)
        assertFalse(model.back())
        assertEquals(1, routes.server.requestCount)
    }

    @Test
    fun followFetchesWhenTheStreamIsAhead() = runTest {
        model.open(INSTANCE)
        routes["GET $INSTANCE/changes"] = {
            MockResponse.Builder().addHeader("Content-Type", "text/event-stream")
                .body("event: change\ndata: {\"etag\":\"\\\"v1\\\"\"}\n\nevent: change\ndata: {\"etag\":\"\\\"v2\\\"\"}\n\n").build()
        }
        routes["GET $INSTANCE"] = { Fixtures.response("J-014/invoice-sent/filled-in.sv", "\"v2\"") }
        model.follow(retryAfter = 1.milliseconds)
        assertEquals("invoice-sent", state.step?.state)
    }

    /** A step of an instance, `m1` or `c1`, with links and an action. */
    private fun rep(instance: String, state: String, etag: String = "\"v1\"", action: String? = null, link: Pair<String, String>? = null, outcome: String? = null): MockResponse {
        val self = "/journeys/T/instances/$instance"
        val links = listOfNotNull("self" to self, link?.let { it.first to "/journeys/T/instances/${it.second}" })
            .joinToString(",") { (k, v) -> """"$k":{"href":"$v"}""" }
        val actions = action?.let { """"$it":{"href":"$self/events/$it"}""" }.orEmpty()
        return MockResponse.Builder().addHeader("ETag", etag).addHeader("Content-Language", "en").body(
            """{"journey":"T","version":1,"instance":"$instance","state":"$state","outcome":${outcome?.let { "\"$it\"" }},"view":null,"context":{},"actions":{$actions},"links":{$links}}""",
        ).build()
    }

    private val mailbox = "/journeys/T/instances/m1"
    private val message = "/journeys/T/instances/c1"

    @Test
    fun aCalledJourneyTakesTheCallersPlaceAndGivesItBack() = runTest {
        routes["GET $mailbox"] = { rep("m1", "step", "\"v5\"", action = "compose") }
        model.open(mailbox)
        routes["POST $mailbox/events/compose"] = { rep("m1", "composing", "\"v6\"", link = "call" to "c1") }
        routes["GET $message"] = { rep("c1", "step", action = "send") }
        model.fire("compose")
        assertEquals("c1", state.step?.instance)
        assertEquals(2, state.stepIdentity, "another instance is another step, though its state has the same name")
        // The called instance's versions are its own.
        routes["GET $message"] = { rep("c1", "failed", "\"v2\"", action = "send") }
        model.announced("\"v2\"")
        assertEquals("failed", state.step?.state)
        routes["POST $message/events/send"] = { rep("c1", "sent", "\"v3\"", link = "return" to "m1", outcome = "success") }
        routes["GET $mailbox"] = { rep("m1", "inbox", "\"v7\"") }
        model.fire("send")
        assertEquals("m1", state.step?.instance)
        assertEquals("inbox", state.step?.state)
        assertNull(state.notice)
    }

    @Test
    fun openingAnInstanceFollowsItsLinks() = runTest {
        routes["GET $mailbox"] = { rep("m1", "over", link = "next" to "c1", outcome = "success") }
        routes["GET $message"] = { rep("c1", "writing") }
        model.open(mailbox)
        assertEquals("c1", state.step?.instance)
    }

    @Test
    fun aCallerThatGoesOnAMomentLaterIsWaitedFor() = runTest {
        var reads = 0
        routes["GET $mailbox"] = { if (++reads < 3) rep("m1", "composing", link = "call" to "c1") else rep("m1", "inbox", "\"v2\"") }
        routes["GET $message"] = { rep("c1", "sent", link = "return" to "m1", outcome = "success") }
        model.open(message)
        assertEquals("inbox", state.step?.state)
    }

    @Test
    fun aCallerThatHasNotGoneOnIsUnavailable() = runTest {
        routes["GET $mailbox"] = { rep("m1", "composing", link = "call" to "c1") }
        routes["GET $message"] = { rep("c1", "sent", link = "return" to "m1", outcome = "success") }
        model.open(mailbox)
        assertNull(state.step)
        assertEquals(Messages.Key.Unavailable, state.failure?.key)
    }

    @Test
    fun followMovesToTheInstanceOnScreen() = runTest {
        fun stream(etag: String) = MockResponse.Builder().addHeader("Content-Type", "text/event-stream")
            .body("event: change\ndata: {\"etag\":\"\\\"$etag\\\"\"}\n\n").build()
        routes["GET $mailbox"] = { rep("m1", "inbox") }
        model.open(mailbox)
        routes["GET $mailbox"] = { rep("m1", "composing", "\"v2\"", link = "call" to "c1") }
        routes["GET $message"] = { rep("c1", "writing") }
        routes["GET $mailbox/changes"] = { stream("v2") }
        routes["GET $message/changes"] = {
            routes["GET $message"] = { rep("c1", "sent", "\"v2\"", outcome = "success") }
            stream("v2")
        }
        model.follow(retryAfter = 1.milliseconds)
        assertEquals("c1", state.step?.instance)
        assertEquals("sent", state.step?.state)
    }
}
