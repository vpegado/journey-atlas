package journeyatlas.renderer

import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import mockwebserver3.MockResponse
import mockwebserver3.SocketEffect

private const val BANK_ID = "/journeys/J-015/instances/fixture"

class LiveStepsTest {
    private val routes = Routes().apply { this["GET $BANK_ID"] = { Fixtures.response("J-015/waiting-qr/scan-qr.en", "\"v3\"") } }
    private val client = routes.client()

    @AfterTest
    fun stop() = routes.server.close()

    @Test
    fun reopeningAnInstanceShowsItsLastStepAtOnceThenChecks() = runTest {
        val cache = StepCache()
        val first = JourneyModel(client, cache = cache)
        first.open(BANK_ID)
        assertEquals("\"v3\"", first.state.value.step?.etag)

        // The engine moved on while no view showed the instance. A new view shows the cached step at
        // once, then the current one.
        routes["GET $BANK_ID"] = { Fixtures.response("J-015/identified/identified.en", "\"v4\"") }
        routes.hold()
        val second = JourneyModel(client, cache = cache)
        val opening = launch { second.open(BANK_ID) }
        testScheduler.runCurrent()
        routes.received(2)
        assertEquals("waiting-qr", second.state.value.step?.state)
        assertEquals(1, second.state.value.stepIdentity)
        routes.release()
        opening.join()
        assertEquals("identified", second.state.value.step?.state)
        assertEquals(2, second.state.value.stepIdentity)
        assertEquals("\"v4\"", cache.step(client.url(BANK_ID).toString())?.etag)
    }

    @Test
    fun theOfflineNoticeGoesWhenTheEngineIsReachedAgain() = runTest {
        val model = JourneyModel(client)
        fun state() = model.state.value
        model.open(BANK_ID)
        val unreachable = { MockResponse.Builder().onResponseStart(SocketEffect.ShutdownConnection).build() }
        routes["POST $BANK_ID/events/cancel"] = unreachable
        routes["GET $BANK_ID"] = unreachable
        model.fire("cancel")
        assertTrue(state().offline)
        assertEquals(Messages.Key.Offline, state().notice?.key)
        assertFalse(state().offers("cancel"))
        val sent = routes.server.requestCount
        model.fire("collect", auto = true)
        assertEquals(sent, routes.server.requestCount, "a waiting step's own check is not sent while offline")
        model.sync()
        assertTrue(state().offline, "still unreachable")

        routes["GET $BANK_ID"] = { Fixtures.response("J-015/waiting-qr/scan-qr.en", "\"v3\"") }
        model.sync()
        assertFalse(state().offline)
        assertNull(state().notice)
        assertTrue(state().offers("cancel"))
        assertEquals(1, state().stepIdentity, "the same version changes nothing else")
    }
}
