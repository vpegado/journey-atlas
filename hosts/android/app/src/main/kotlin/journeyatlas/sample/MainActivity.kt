package journeyatlas.sample

import android.content.res.AssetManager
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import journeyatlas.designsystem.GalleryEntry
import journeyatlas.renderer.Step
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent { SampleApp(BuildConfig.ENGINE, gallery = { fixtures(assets) }) }
    }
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
