package journeyatlas.renderer

import java.util.concurrent.ConcurrentHashMap
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest

private const val INVOICE = "/journeys/J-014/instances/fixture"
private const val BANKID = "/journeys/J-015/instances/fixture"

/** An engine whose host issues tokens, t1, t2 and so on: the invoice is for whoever has a token in [allowed]. */
private class Guarded : Dispatcher() {
    val server = MockWebServer().apply { dispatcher = this@Guarded }
    val valid: MutableSet<String> = ConcurrentHashMap.newKeySet()
    val allowed: MutableSet<String> = ConcurrentHashMap.newKeySet()
    /** The person who signs in may see the invoice. */
    @Volatile var theirs = true
    @Volatile private var issued = 0

    @Synchronized
    private fun issue(): String = "t${++issued}".also { valid += it }

    override fun dispatch(request: RecordedRequest): MockResponse {
        val token = request.headers["Authorization"]?.removePrefix("Bearer ")
        val asked = "${request.method} ${request.url.encodedPath}"
        if (asked == "POST /sessions") return MockResponse.Builder().code(201).body("""{"token":"${issue()}"}""").build()
        if (asked == "DELETE /sessions/current") return MockResponse.Builder().code(204).build().also { valid -= token.orEmpty() }
        if (token == null || token !in valid) return problem(401, "no-session")
        return when (asked) {
            "POST /journeys/J-014/instances" -> Fixtures.response("J-014/add-client/empty.sv", status = 201).also { allowed += token }
            "POST /journeys/J-015/instances" -> Fixtures.response("J-015/choose-device/scan-qr.sv", status = 201)
            "GET $INVOICE", "POST $INVOICE/events/send" -> if (token in allowed) Fixtures.response("J-014/confirm-details/filled-in.sv") else problem(404, "not-found")
            "POST $BANKID/events/other-device" -> Fixtures.response("J-015/waiting-qr/scan-qr.sv", "\"v2\"")
            "POST $BANKID/events/collect" -> {
                valid -= token
                val signedIn = issue()
                if (theirs) allowed += signedIn
                Fixtures.response("J-015/identified/identified.sv", "\"v3\"").newBuilder().addHeader("Journey-Token", signedIn).build()
            }
            else -> problem(404, "not-found")
        }
    }

    val asked get() = List(server.requestCount) { server.takeRequest().let { "${it.method} ${it.url.encodedPath} ${it.headers["Authorization"]?.removePrefix("Bearer ") ?: "-"}" } }

    fun client(store: SessionStore?, signIn: String? = "J-015"): EngineClient =
        EngineClient(EngineConfiguration(server.url("/").toString(), languages = { listOf("sv") }, sessions = store, signIn = signIn))
}

class SessionTest {
    private val engine = Guarded().apply { server.start() }
    private val store = MemorySessionStore()
    private val model = JourneyModel(engine.client(store))
    private val state get() = model.state.value

    @AfterTest
    fun stop() = engine.server.close()

    @Test
    fun startingAJourneyStartsASession() = runTest {
        model.start("J-014")
        assertEquals("add-client", state.step?.state)
        assertEquals("t1", store.token())
        model.open(INVOICE)
        assertEquals(listOf("POST /sessions -", "POST /journeys/J-014/instances t1", "GET $INVOICE t1"), engine.asked)
    }

    @Test
    fun twoStartsAtOnceShareASession() = runTest {
        val client = engine.client(store)
        listOf(async { client.start("J-014") }, async { client.start("J-014") }).forEach { it.await() }
        assertEquals(1, engine.asked.count { it.startsWith("POST /sessions ") })
    }

    @Test
    fun startingWithASessionThatHasEndedStartsAnother() = runTest {
        store.save("old")
        model.start("J-014")
        assertEquals("add-client", state.step?.state)
        assertEquals("t1", store.token())
    }

    @Test
    fun aHostThatIssuesNoTokensIsUsedWithout() = runTest {
        val open = Routes()
        open["POST /journeys/J-014/instances"] = { Fixtures.response("J-014/add-client/empty.sv", status = 201) }
        val client = open.client(sessions = store, headers = emptyMap())
        assertEquals("add-client", client.start("J-014").state)
        assertNull(store.token())
        open.server.close()
    }

    @Test
    fun signingInBringsAPersonBackToTheInstance() = runTest {
        model.open(INVOICE)
        assertNull(state.step)
        assertEquals(Messages.Key.SignInNeeded, state.failure?.key)
        assertTrue(state.signInOffered)

        model.signIn()
        assertEquals("choose-device", state.step?.state)
        assertTrue(state.signingIn)
        assertFalse(state.signInOffered)
        model.fire("other-device")
        assertTrue(state.signingIn)
        model.fire("collect")
        assertEquals("confirm-details", state.step?.state)
        assertFalse(state.signingIn)
        assertNull(state.failure)
        assertFalse(state.busy)
        assertEquals("t2", store.token())
    }

    @Test
    fun anInstanceOfSomeoneElseOffersToSignInOnce() = runTest {
        store.save("t0")
        engine.valid += "t0"
        engine.theirs = false
        model.open(INVOICE)
        assertEquals(Messages.Key.NotFoundSignIn, state.failure?.key)
        assertTrue(state.signInOffered)
        model.signIn()
        model.fire("other-device")
        model.fire("collect")
        // Signed in, and still not theirs: signing in again would not help.
        assertNull(state.step)
        assertEquals(Messages.Key.NotFound, state.failure?.key)
        assertFalse(state.signInOffered)
    }

    @Test
    fun aSessionThatEndsTakesTheStepOffTheScreen() = runTest {
        store.save("t0")
        engine.valid += "t0"
        engine.allowed += "t0"
        for (act in listOf<suspend () -> Unit>({ model.fire("send") }, { model.sync() })) {
            engine.valid += "t0"
            model.open(INVOICE)
            model.setValue("client.name", JsonPrimitive("typed"))
            engine.valid -= "t0"
            act()
            assertNull(state.step)
            assertEquals(emptyMap(), state.typed)
            assertEquals(Messages.Key.SignInNeeded, state.failure?.key)
            assertTrue(state.signInOffered)
            assertFalse(state.busy)
        }
        // One that ends while signing in still leads back to the invoice.
        model.signIn()
        engine.valid.clear()
        model.fire("other-device")
        assertTrue(state.signInOffered)
        model.signIn()
        model.fire("other-device")
        model.fire("collect")
        assertEquals("confirm-details", state.step?.state)
    }

    @Test
    fun withoutASignInJourneyThePersonIsOnlyTold() = runTest {
        val model = JourneyModel(engine.client(store, signIn = null))
        model.open(INVOICE)
        assertEquals(Messages.Key.SessionEnded, model.state.value.failure?.key)
        assertFalse(model.state.value.signInOffered)
        model.signIn()
        assertNull(model.state.value.step)
    }

    @Test
    fun aRequestWhoseTokenWasReplacedOnItsWayIsSentAgain() = runTest {
        engine.valid += "new"
        engine.allowed += "new"
        // The first look gives the token from before the sign-in, as when both happen at once.
        val racing = object : SessionStore {
            var looks = 0
            override suspend fun token() = if (++looks <= 2) "old" else "new"
            override suspend fun save(token: String?) = Unit
        }
        assertEquals("confirm-details", engine.client(racing).step(INVOICE).state)
        assertEquals(listOf("GET $INVOICE old", "GET $INVOICE new"), engine.asked)
    }

    @Test
    fun signingOutEndsTheSessionAndForgetsTheToken() = runTest {
        val client = engine.client(store)
        client.signOut()
        assertEquals(0, engine.server.requestCount)
        client.start("J-014")
        client.signOut()
        assertNull(store.token())
        assertEquals("DELETE /sessions/current t1", engine.asked.last())
        // Also when the engine cannot be reached.
        store.save("t9")
        assertFailsWith<EngineException.Unreachable> { EngineClient(EngineConfiguration("http://127.0.0.1:9/", sessions = store)).signOut() }
        assertNull(store.token())
    }

    @Test
    fun aLinkToAnotherSiteGetsNeitherTheTokenNorTheHostsHeaders() = runTest {
        val other = Routes()
        other.server.start()
        store.save("secret")
        val client = EngineClient(EngineConfiguration(engine.server.url("/").toString(), headers = { mapOf("X-Host" to "secret") }, sessions = store))
        assertFailsWith<EngineException.Refused> { client.step(other.server.url(INVOICE).toString()) }
        val sent = other.server.takeRequest().headers
        assertNull(sent["Authorization"])
        assertNull(sent["X-Host"])
        other.server.close()
    }
}
