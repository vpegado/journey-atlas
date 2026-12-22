package journeyatlas.renderer

import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import mockwebserver3.MockResponse

class RepresentationTest {
    @Test
    fun everyFixtureDecodes() {
        val names = Fixtures.all
        assertEquals(172, names.size)
        for (name in names) {
            val step = Fixtures.step(name)
            assertEquals("fixture", step.instance)
            assertTrue(step.href.endsWith("/instances/fixture"))
            if (step.finished) assertTrue(step.actions.isEmpty())
        }
    }

    @Test
    fun viewNodes() {
        val step = Fixtures.step("J-014/confirm-details/filled-in.sv")
        val view = step.view!!
        assertEquals("ReviewAndConfirm@2", view.component)
        assertEquals("ReviewAndConfirm", view.name)
        assertEquals(2, view.major)
        assertEquals(JsonPrimitive("Skicka faktura"), view.nested("primaryAction")?.props?.get("label"))
        assertEquals(3, view.allNodes.count { it.name == "Button" })
        assertEquals(JsonPrimitive(12500), step.context.at("invoice.amount"))
        assertTrue(step.offers("send") && !step.offers("timeout"))
        assertEquals("sv", step.language)
    }

    @Test
    fun aFallbackStepHasNoViewAndNoActions() {
        val body = """
            {"journey": "J-014", "version": 1, "instance": "fixture", "state": "create-invoice", "view": null,
             "fallback": {"reason": "update", "components": ["Form@4"]}, "context": {}, "actions": {},
             "links": {"self": {"href": "/journeys/J-014/instances/fixture"}}}
        """.trimIndent()
        val step = Step.fromRepresentation(body, "\"v2\"", "sv")
        assertNull(step.view)
        assertEquals(Fallback("update", listOf("Form@4")), step.fallback)
        assertTrue(step.actions.isEmpty())
        assertEquals(2, step.revision)
        assertNull(Fixtures.step("J-014/add-client/empty.en").fallback)
    }

    @Test
    fun googlePlayPageOnlyForAnAppGooglePlayInstalled() {
        assertEquals(
            "https://play.google.com/store/apps/details?id=com.example.atlas",
            Step.googlePlayPage("com.example.atlas", "com.android.vending"),
        )
        assertNull(Step.googlePlayPage("com.example.atlas", null))
        assertNull(Step.googlePlayPage("com.example.atlas", "com.android.shell"))
    }

    @Test
    fun revisions() {
        assertEquals(12, Step.revisionOf("\"v12\""))
        assertEquals(3, Step.revisionOf("W/\"v3\""))
        assertEquals(0, Step.revisionOf(null))
    }

    @Test
    fun settingAPath() {
        val context = buildJsonObject { putJsonObject("client") { put("name", "A") } }
        assertEquals(JsonPrimitive("B"), context.setting("client.name", JsonPrimitive("B")).at("client.name"))
        assertEquals(JsonPrimitive(1), context.setting("invoice.amount", JsonPrimitive(1)).at("invoice.amount"))
    }
}

class RequestTest {
    private val routes = Routes()

    @AfterTest
    fun stop() = routes.server.close()

    @Test
    fun headersOnEveryRequest() = runTest {
        routes["GET /journeys/J-014/instances/fixture"] = { Fixtures.response("J-014/add-client/empty.en") }
        routes.client().step("/journeys/J-014/instances/fixture")
        val r = routes.server.takeRequest()
        assertEquals("GET", r.method)
        assertEquals(EngineClient.MEDIA_TYPE, r.headers["Accept"])
        assertEquals("sv-SE, en;q=0.9", r.headers["Accept-Language"])
        assertEquals("android", r.headers["Journey-Channel"])
        assertEquals("Button@1, Form@3", r.headers["Journey-Components"])
        assertEquals("com.example.atlas/1.4.0", r.headers["Journey-Client"])
        assertEquals("Bearer t", r.headers["Authorization"])
    }

    @Test
    fun acceptLanguageWeights() {
        assertEquals("sv-SE", EngineClient.acceptLanguage(listOf("sv-SE")))
        assertEquals("sv-SE, sv;q=0.9, en;q=0.8", EngineClient.acceptLanguage(listOf("sv-SE", "sv", "en")))
    }

    @Test
    fun linksResolveAgainstTheEngineWithItsBasePath() {
        val c = EngineClient(EngineConfiguration("https://x.example/atlas/"))
        assertEquals("https://x.example/atlas/journeys/J-014/instances/1", c.url("/atlas/journeys/J-014/instances/1").toString())
    }

    @Test
    fun startPostsTheContext() = runTest {
        routes["POST /journeys/J-014/instances"] = { Fixtures.response("J-014/add-client/empty.en", status = 201) }
        val step = routes.client().start("J-014", buildJsonObject { putJsonObject("client") { put("name", "Acme AB") } })
        assertEquals("add-client", step.state)
        val r = routes.server.takeRequest()
        assertEquals("POST", r.method)
        assertEquals("""{"client":{"name":"Acme AB"}}""", r.body!!.utf8())
        assertTrue(r.headers["Content-Type"]!!.startsWith("application/json"))
    }

    @Test
    fun eventsSendValuesAndIfMatch() = runTest {
        routes["POST /journeys/J-014/instances/fixture/events/save"] = { Fixtures.response("J-014/create-invoice/empty.en", "\"v2\"") }
        val result = routes.client().send("/journeys/J-014/instances/fixture/events/save", mapOf("client.name" to JsonPrimitive("Acme AB")), "\"v1\"")
        val next = assertIs<EventResult.Next>(result).step
        assertEquals("create-invoice", next.state)
        assertEquals("\"v2\"", next.etag)
        val r = routes.server.takeRequest()
        assertEquals("\"v1\"", r.headers["If-Match"])
        assertEquals("""{"client.name":"Acme AB"}""", r.body!!.utf8())
    }

    @Test
    fun conflictsAndProblems() = runTest {
        routes["POST /c"] = { Fixtures.response("J-014/confirm-details/filled-in.en", "\"v4\"", status = 412) }
        routes["POST /p"] = { problem(422, "invalid-input", listOf("client.name" to "is required")) }
        val client = routes.client()
        assertEquals("\"v4\"", assertIs<EventResult.Conflict>(client.send("/c", emptyMap(), "\"v1\"")).step.etag)
        val p = assertIs<EventResult.Refused>(client.send("/p", emptyMap(), null)).problem
        assertEquals("invalid-input", p.slug)
        assertEquals(422, p.status)
        assertEquals("client.name", p.errors.single().field)
    }

    @Test
    fun unreachableAndNotFound() = runTest {
        val client = routes.client()
        assertEquals(404, assertFailsWith<EngineException.Refused> { client.step("/missing") }.problem.status)
        routes.server.close()
        assertFailsWith<EngineException.Unreachable> { client.step("/x") }
    }

    @Test
    fun changeStream() = runTest {
        routes["GET /journeys/J-014/instances/fixture/changes"] = {
            MockResponse.Builder().addHeader("Content-Type", "text/event-stream").body(
                "event: change\ndata: {\"etag\":\"\\\"v3\\\"\"}\n\n: keep-alive\n\n" +
                    "event: other\ndata: {\"etag\":\"\\\"v9\\\"\"}\n\nevent: change\ndata: {\"etag\":\"\\\"v4\\\"\"}\n\n",
            ).build()
        }
        val etags = routes.client().changes("/journeys/J-014/instances/fixture").toList()
        assertEquals(listOf("\"v3\"", "\"v4\""), etags)
        assertEquals("text/event-stream", routes.server.takeRequest().headers["Accept"])
    }
}

class FormatTest {
    private fun plain(s: String) = s.replace(' ', ' ').replace(' ', ' ')

    @Test
    fun currencyNumberAndDate() {
        assertEquals("12 500 kr", plain(ValueFormat.Currency.format(JsonPrimitive(12500), "sv", "SEK")))
        assertEquals("12,50 kr", plain(ValueFormat.Currency.format(JsonPrimitive(12.5), "sv", "SEK")))
        assertEquals("1,234.5", ValueFormat.Number.format(JsonPrimitive(1234.5), "en"))
        assertEquals("31 december 2026", ValueFormat.Date.format(JsonPrimitive("2026-12-31"), "sv"))
        assertEquals("December 31, 2026", ValueFormat.Date.format(JsonPrimitive("2026-12-31"), "en"))
    }

    @Test
    fun otherValues() {
        assertEquals("Acme AB", ValueFormat.Text.format(JsonPrimitive("Acme AB"), "en"))
        assertEquals("–", ValueFormat.Text.format(null, "en"))
        assertEquals("–", ValueFormat.Text.format(JsonPrimitive(""), "en"))
        assertEquals("soon", ValueFormat.Date.format(JsonPrimitive("soon"), "en"))
        assertEquals("5", ValueFormat.Currency.format(JsonPrimitive(5), "en"))
        assertEquals(ValueFormat.Currency, ValueFormat.of("currency"))
        assertEquals(ValueFormat.Text, ValueFormat.of(null))
    }
}

class MessagesTest {
    @Test
    fun languagesAndFallbacks() {
        val m = Messages(mapOf("de" to mapOf(Messages.Key.Offline to "Keine Verbindung."), "sv" to mapOf(Messages.Key.Finished to "Klart.")))
        assertEquals("Keine Verbindung.", m.text(Messages.Key.Offline, "de-DE"))
        assertEquals(Messages.DEFAULTS.getValue("en").getValue(Messages.Key.Unavailable), m.text(Messages.Key.Unavailable, "de"))
        assertEquals("Klart.", m.text(Messages.Key.Finished, "sv"))
        assertEquals("Det går inte att göra i det här steget.", m.text(Messages.Key.NotAllowed, "sv-SE"))
        assertEquals("Fyll i fältet.", m.field("is required", "sv"))
        assertEquals("Enter a date.", m.field("must be a date (YYYY-MM-DD)", "en"))
        assertEquals("This value can't be used.", m.field("whatever", "en"))
    }

    @Test
    fun everyKeyInEveryLanguage() {
        for ((_, table) in Messages.DEFAULTS) assertEquals(Messages.Key.entries.toSet(), table.keys)
        assertNull(Messages.DEFAULTS["de"])
    }
}

class AddressTest {
    @Test
    fun aStepHasItsAddressInTheWebRenderer() {
        val body = """
            {"journey": "J-015", "version": 3, "path": "identify-with-bankid", "instance": "3f2a", "state": "waiting-qr",
             "stage": "approve", "view": null, "context": {}, "actions": {}, "links": {"self": {"href": "/atlas/journeys/J-015/instances/3f2a"}}}
        """.trimIndent()
        val step = Step.fromRepresentation(body, "\"v2\"", "en")
        assertEquals("identify-with-bankid", step.path)
        assertEquals("approve", step.stage)
        assertEquals("/identify-with-bankid/3f2a/approve", step.address)
        // Without a stage, or from an engine that sends no path.
        assertEquals("/J-015/3f2a", Step("J-015", 3, "3f2a", "done", view = null).address)
    }

    @Test
    fun aLinkToAnAddressOpensTheInstanceOnTheEngine() {
        val client = EngineClient(EngineConfiguration("https://atlas.example.com/atlas", web = "https://example.com/app"))
        val instance = "/atlas/journeys/identify-with-bankid/instances/3f2a"
        assertEquals(instance, client.instanceHref("https://example.com/app/identify-with-bankid/3f2a/approve"))
        assertEquals(instance, client.instanceHref("/app/identify-with-bankid/3f2a"))
        // The engine's own URLs, and links that are no address, stay as they are.
        assertEquals("/atlas/journeys/J-015/instances/3f2a", client.instanceHref("/atlas/journeys/J-015/instances/3f2a"))
        assertEquals("https://example.com/app/help", client.instanceHref("https://example.com/app/help"))
        // Without a web base path, the address starts at the root.
        val root = EngineClient(EngineConfiguration("https://atlas.example.com/atlas", web = "https://example.com"))
        assertEquals(instance, root.instanceHref("https://example.com/identify-with-bankid/3f2a/approve?utm=x"))
    }
}
