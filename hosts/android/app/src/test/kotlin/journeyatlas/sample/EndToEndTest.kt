package journeyatlas.sample

import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.ComposeTimeoutException
import androidx.compose.ui.test.ComposeUiTest
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.printToString
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.v2.runComposeUiTest
import java.net.HttpURLConnection
import java.net.URI
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * J-014 from start to sent, through the app's screens, against a real engine, closing its sheet
 * half-way and continuing the same invoice, and a link to someone's invoice, which asks them to sign
 * in with BankID: run it with
 * `-Patlas.test-engine=<url>`, as CI does with the Node host. Without one, both are skipped.
 */
@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
class EndToEndTest {
    private val engine: String? = System.getProperty("atlas.engine")

    /** Waits for a node, and on time-out says what was on screen instead. */
    private fun ComposeUiTest.waitFor(matcher: SemanticsMatcher) {
        try {
            waitUntil(timeoutMillis = 15_000) { onAllNodes(matcher, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        } catch (e: ComposeTimeoutException) {
            val screens = onAllNodes(isRoot()).fetchSemanticsNodes().indices.joinToString("\n") { onAllNodes(isRoot())[it].printToString() }
            throw AssertionError("${matcher.description} did not appear. On screen:\n$screens", e)
        }
    }

    private fun ComposeUiTest.type(label: String, text: String) =
        onNode(hasSetTextAction() and hasText(label, substring = true)).performTextInput(text)

    private fun ComposeUiTest.tap(label: String) =
        onNode(hasClickAction() and hasText(label)).performClick()

    @Test
    fun sendsAnInvoice() = runComposeUiTest {
        assumeTrue("no engine given", engine != null)
        setContent { SampleApp(engine!!, gallery = { emptyList() }) }

        tap("Send an invoice")
        waitFor(hasText("Who is the invoice for?"))
        type("Client name", "Acme AB")
        type("Client email", "billing@acme.example")
        tap("Save")

        // Closed half-way, the invoice is continued where it was.
        waitFor(hasText("What are you charging for?"))
        tap("Close")
        waitFor(hasText("Continue the invoice"))
        tap("Continue the invoice")
        waitFor(hasText("What are you charging for?"))
        type("Description", "Design, November")
        onNode(hasSetTextAction() and hasText("Amount")).performTextInput("12500")
        type("Total amount", "12500")
        onNode(hasClickAction() and hasContentDescription("Due date", substring = true)).performClick()
        tap("OK")
        tap("Next")

        waitFor(hasText("Send invoice"))
        waitFor(hasText("Acme AB"))
        tap("Send invoice")

        waitFor(hasText("invoice sent to Acme AB", substring = true))
        // Once sent, the sheet says so, and the next invoice starts afresh.
        tap("Done")
        waitFor(hasText("Send an invoice"))
    }

    /** Someone's session on the engine, somewhere else than in this app. */
    private inner class Elsewhere {
        private var token: String? = null

        fun post(path: String): JsonObject {
            val connection = URI(engine!!).resolve(path).toURL().openConnection() as HttpURLConnection
            connection.requestMethod = "POST"
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json")
            token?.let { connection.setRequestProperty("Authorization", "Bearer $it") }
            connection.outputStream.use { it.write("{}".encodeToByteArray()) }
            val body = connection.inputStream.use { Json.parseToJsonElement(it.readBytes().decodeToString()).jsonObject }
            connection.getHeaderField("Journey-Token")?.let { token = it }
            return body
        }

        fun start(): Elsewhere = apply { token = post("/sessions").text("token") }

        private fun JsonObject.text(name: String) = getValue(name).jsonPrimitive.content

        fun startJourney(id: String): String = post("/journeys/$id/instances").text("instance")
    }

    @Test
    fun opensALinkAndSignsIn() = runComposeUiTest {
        assumeTrue("no engine given", engine != null)
        // The person who signs in with the simulated BankID has started an invoice elsewhere.
        val elsewhere = Elsewhere().start()
        val bankid = elsewhere.startJourney("J-015")
        for (event in listOf("other-device", "collect", "collect", "collect")) elsewhere.post("/journeys/J-015/instances/$bankid/events/$event")
        val invoice = elsewhere.startJourney("J-014")

        setContent { SampleApp(engine!!, gallery = { emptyList() }, link = JourneyLink("/send-first-invoice/$invoice/set-up")) }
        waitFor(hasText("Sign in"))
        tap("Sign in")
        waitFor(hasText("Mobile BankID on another device"))
        tap("Mobile BankID on another device")
        waitFor(hasText("Who is the invoice for?"))
        // It is not the invoice the app itself has under way.
        tap("Close")
        waitFor(hasText("Send an invoice"))
    }
}
