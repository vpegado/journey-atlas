package journeyatlas.designsystem

import java.io.File
import journeyatlas.renderer.JourneyJson
import journeyatlas.renderer.Step
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** The renderer fixtures: every state of J-014 to J-017 and J-019 as the engines draw it, for Android. */
object Fixtures {
    val root = File(checkNotNull(System.getProperty("fixtures")) { "the fixtures property is not set" })

    /** Every fixture's name, such as `J-014/create-invoice/filled-in.en`. */
    val all: List<String>
        get() = root.walkTopDown().filter { it.name.endsWith(".android.json") }
            .map { it.relativeTo(root).path.removeSuffix(".android.json") }.sorted().toList()

    fun step(name: String): Step {
        val json = JourneyJson.parseToJsonElement(File(root, "$name.android.json").readText()).jsonObject
        val headers = json["headers"] as JsonObject
        return Step.fromRepresentation(
            json.getValue("representation").toString(),
            headers["ETag"]?.jsonPrimitive?.content ?: "\"v1\"",
            headers["Content-Language"]?.jsonPrimitive?.content ?: "en",
        )
    }

    /** One fixture per state, in English, that the snapshot tests draw. */
    val snapshots = listOf(
        "J-014/create-invoice/filled-in.en", "J-014/add-client/filled-in.en", "J-014/confirm-details/filled-in.en",
        "J-014/invoice-sent/filled-in.en", "J-014/send-failed/filled-in.en", "J-014/abandoned/filled-in.en",
        "J-015/choose-device/scan-qr.en", "J-015/waiting-qr/scan-qr.en", "J-015/waiting-app/enter-code.en",
        "J-015/identified/identified.en", "J-015/failed/expired.en", "J-015/abandoned/cancelled-in-app.en",
    )
}
