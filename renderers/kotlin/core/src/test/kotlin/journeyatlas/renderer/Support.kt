package journeyatlas.renderer

import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest

object Fixtures {
    val root = File(System.getProperty("fixtures"))

    /** Every Android fixture's path under renderer-fixtures, without `.android.json`. */
    val all: List<String>
        get() = root.walkTopDown().filter { it.name.endsWith(".android.json") }
            .map { it.relativeTo(root).path.removeSuffix(".android.json") }.sorted().toList()

    private fun read(name: String): JsonObject =
        JourneyJson.parseToJsonElement(File(root, "$name.android.json").readText()).jsonObject

    fun body(name: String): String = read(name)["representation"].toString()

    fun language(name: String): String = read(name)["headers"]!!.jsonObject["Content-Language"]!!.jsonPrimitive.content

    fun step(name: String, etag: String = "\"v1\""): Step = Step.fromRepresentation(body(name), etag, language(name))

    fun response(name: String, etag: String = "\"v1\"", status: Int = 200): MockResponse =
        MockResponse.Builder().code(status).addHeader("ETag", etag).addHeader("Content-Language", language(name))
            .addHeader("Content-Type", EngineClient.MEDIA_TYPE).body(body(name)).build()
}

fun problem(status: Int, slug: String, errors: List<Pair<String, String>> = emptyList()): MockResponse {
    val e = errors.joinToString(",") { (f, m) -> """{"field":"$f","message":"$m"}""" }
    return MockResponse.Builder().code(status).addHeader("Content-Type", "application/problem+json")
        .body("""{"type":"https://atlas.example.com/problems/$slug","title":"t","status":$status${if (errors.isEmpty()) "" else ""","errors":[$e]"""}}""")
        .build()
}

/** An engine that answers by method and path, with answers a test can change, and can hold them back. */
class Routes : Dispatcher() {
    private val table = ConcurrentHashMap<String, () -> MockResponse>()
    @Volatile private var gate: CountDownLatch? = null
    val server = MockWebServer().apply { dispatcher = this@Routes }

    operator fun set(key: String, answer: () -> MockResponse) {
        table[key] = answer
    }

    fun hold() {
        gate = CountDownLatch(1)
    }

    fun release() {
        gate?.countDown()
        gate = null
    }

    override fun dispatch(request: RecordedRequest): MockResponse {
        gate?.await()
        val path = request.url.encodedPath
        return table["${request.method} $path"]?.invoke() ?: problem(404, "not-found")
    }

    fun client(
        languages: List<String> = listOf("sv-SE", "en"),
        sessions: SessionStore? = null,
        signIn: String? = null,
        headers: Map<String, String> = mapOf("Authorization" to "Bearer t"),
    ): EngineClient {
        server.start()
        return EngineClient(
            EngineConfiguration(
                engine = server.url("/").toString(),
                languages = { languages },
                components = listOf("Button@1", "Form@3"),
                headers = { headers },
                client = "com.example.atlas/1.4.0",
                sessions = sessions,
                signIn = signIn,
            ),
        )
    }

    /** Waits, on this thread, until the engine has received `count` requests. */
    fun received(count: Int) {
        while (server.requestCount < count) Thread.sleep(2)
    }
}
