package journeyatlas.sample

import android.content.Intent
import android.content.res.AssetManager
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import journeyatlas.designsystem.GalleryEntry
import journeyatlas.renderer.Step
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

class MainActivity : ComponentActivity() {
    private var link by mutableStateOf<JourneyLink?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        // An activity that is made again, as when the screen turns, has followed its link already.
        if (savedInstanceState == null) link = journeyLink(intent)
        setContent { SampleApp(BuildConfig.ENGINE, gallery = { fixtures(assets) }, link = link) }
    }

    // A link followed while the app runs.
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        journeyLink(intent)?.let { link = it }
    }
}

/** A link to a journey that was followed; following the same one again is another. */
class JourneyLink(val path: String)

/**
 * The journey an intent links to, or null when it links to none. Any app can send this activity an
 * intent, so only an address on the app's own site counts, and only its path is used, which names
 * the instance on the app's own engine.
 */
fun journeyLink(intent: Intent, domain: String = BuildConfig.DOMAIN): JourneyLink? {
    val url = intent.data?.takeIf { intent.action == Intent.ACTION_VIEW } ?: return null
    if (url.scheme != "https" || url.host != domain) return null
    return url.encodedPath?.let(::JourneyLink)
}

/** The renderer fixtures in the app's assets, every state of J-014 to J-017 and J-019, for the gallery. */
fun fixtures(assets: AssetManager): List<GalleryEntry> {
    fun walk(dir: String): List<String> = assets.list(dir).orEmpty().flatMap { name ->
        val path = if (dir.isEmpty()) name else "$dir/$name"
        if (name.endsWith(".json")) listOf(path) else walk(path)
    }
    return walk("").filter { it.endsWith(".android.json") }.sorted().map { path ->
        val fixture = Json.parseToJsonElement(assets.open(path).use { it.readBytes().decodeToString() }).jsonObject
        val headers = fixture.getValue("headers").jsonObject
        val step = Step.fromRepresentation(
            fixture.getValue("representation").toString(),
            headers["ETag"]?.jsonPrimitive?.content ?: "\"v1\"",
            headers.getValue("Content-Language").jsonPrimitive.content,
        )
        GalleryEntry(path.removeSuffix(".android.json"), step)
    }
}
