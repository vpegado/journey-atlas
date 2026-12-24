package journeyatlas.renderer

import java.io.IOException
import java.util.Locale
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.sse.EventSource
import okhttp3.sse.EventSourceListener
import okhttp3.sse.EventSources

/** Where the engine is and what every request to it carries. */
public data class EngineConfiguration(
    /** The engine's URL with its base path, such as `https://atlas.example.com/atlas`. */
    val engine: String,
    /** Sent as `Journey-Channel`, so the engine picks copy variants for it and records it. */
    val channel: String = "android",
    /** The user's languages, most preferred first, sent as `Accept-Language`. */
    val languages: () -> List<String> = { listOf(Locale.getDefault().toLanguageTag()) },
    /**
     * Every component and major version the app can draw, such as `Button@1`, sent as
     * `Journey-Components`, so the engine draws each step in versions the app has.
     */
    val components: List<String> = emptyList(),
    /** Headers added to every request, such as the host's own `Authorization`. */
    val headers: suspend () -> Map<String, String> = { emptyMap() },
    /**
     * The app and its version, such as `com.example.atlas/1.4.0`, sent as `Journey-Client`, so the
     * engine records which apps fall behind. Not sent when null.
     */
    val client: String? = null,
    /**
     * The web renderer's URL with its base path, such as `https://example.com`, so an address of
     * its, such as one from an App Link, opens here too. Null when the host has none.
     */
    val web: String? = null,
    /**
     * Keeps the token of the app's session, for an engine whose host issues them: the client starts
     * an anonymous session when a journey is first started, sends its token, and keeps the one that
     * replaces it at sign-in. Null when the host proves who the user is in [headers], or not at all.
     */
    val sessions: SessionStore? = null,
    /**
     * With [sessions], the journey that signs a person in, by its id or path, such as `J-015`. A
     * person the engine does not let in is offered it, and then comes back to where they were.
     */
    val signIn: String? = null,
)

/** Why a request to the engine did not give a step. */
public sealed class EngineException(message: String) : Exception(message) {
    /** No answer came, such as when the device is offline or the engine is down. */
    public class Unreachable(cause: Throwable) : EngineException(cause.message ?: cause.toString())

    /** The engine answered with a problem, such as 404 not-found. */
    public class Refused(public val problem: Problem) : EngineException("${problem.status} ${problem.slug}")

    /** The answer could not be read. */
    public class Malformed(cause: Throwable) : EngineException(cause.message ?: cause.toString())
}

/** What the engine answered to an event. */
public sealed interface EventResult {
    /** The next step, which may be the same state again. */
    public data class Next(val step: Step) : EventResult

    /** `412`: the instance moved on elsewhere. The current step. */
    public data class Conflict(val step: Step) : EventResult

    /** The event was refused, such as `422 invalid-input`. Nothing was saved. */
    public data class Refused(val problem: Problem) : EventResult
}

/**
 * The engine's JSON API, as the journey model uses it. Without an [OkHttpClient] of the host's, it
 * makes its own on the first request, so a model that only previews a step never needs one.
 */
/** An engine instance URL: `/journeys/{journey}/instances/{instance}`, anywhere in a path. */
private val INSTANCE_URL = Regex("/journeys/[^/]+/instances/[^/]+")

public class EngineClient(
    public val configuration: EngineConfiguration,
    http: OkHttpClient? = null,
) {
    private val http: OkHttpClient by lazy { http ?: OkHttpClient() }
    private val engine: HttpUrl = configuration.engine.toHttpUrl()
    private val sessions: SessionStore? = configuration.sessions
    private val starting = Mutex()

    /** Whether a person the engine does not let in can be offered to sign in. */
    internal val canSignIn: Boolean = sessions != null && configuration.signIn != null

    /** The token of the app's session, or null without one. */
    internal suspend fun token(): String? = sessions?.token()

    /** A link from a representation, which is a path, resolved against the engine's URL. */
    public fun url(href: String): HttpUrl = engine.resolve(href) ?: engine

    /**
     * The engine URL of the instance a link names. A link to the engine's instance URL is that URL.
     * A link to an address in the web renderer, `/{journey path}/{instance}/{stage}` under its base
     * path, is the instance's URL on the engine, which finds a journey by its path too. Other links
     * are left as they are.
     */
    public fun instanceHref(link: String): String {
        val path = link.toHttpUrlOrNull()?.encodedPath ?: link.substringBefore('?').substringBefore('#')
        if (INSTANCE_URL.containsMatchIn(path)) return link
        val webBase = configuration.web?.toHttpUrlOrNull()?.encodedPath?.trimEnd('/').orEmpty()
        val rest = if (webBase.isNotEmpty() && path.startsWith("$webBase/")) path.removePrefix(webBase) else path
        val segments = rest.split('/').filter { it.isNotEmpty() }
        if (segments.size !in 2..3) return link
        return "${engine.encodedPath.trimEnd('/')}/journeys/${segments[0]}/instances/${segments[1]}"
    }

    private suspend fun request(url: HttpUrl, accept: String = MEDIA_TYPE): Request.Builder {
        val b = Request.Builder().url(url)
        // What proves who the user is goes to the engine alone, whatever site a link names.
        if (url.scheme == engine.scheme && url.host == engine.host && url.port == engine.port) {
            for ((k, v) in configuration.headers()) b.header(k, v)
            token()?.let { b.header("Authorization", "Bearer $it") }
        }
        b.header("Accept", accept)
        b.header("Journey-Channel", configuration.channel)
        val languages = configuration.languages()
        if (languages.isNotEmpty()) b.header("Accept-Language", acceptLanguage(languages))
        if (configuration.components.isNotEmpty()) b.header("Journey-Components", configuration.components.joinToString(", "))
        configuration.client?.let { b.header("Journey-Client", it) }
        return b
    }

    /** Sends a request, and once more when the session's token was replaced while it was on its way. */
    private suspend fun exchange(request: suspend () -> Request): Answer {
        val sent = token()
        val answer = send(request())
        val now = token()
        return if (answer.status == 401 && now != null && now != sent) send(request()) else answer
    }

    private suspend fun send(request: Request): Answer {
        val answer = try {
            http.newCall(request).await().use {
                Answer(it.code, it.header("ETag"), it.header("Content-Language"), it.body.string(), it.header("Journey-Token"))
            }
        } catch (e: IOException) {
            throw EngineException.Unreachable(e)
        }
        // The step signed the person in, which replaces the token.
        answer.token?.let { sessions?.save(it) }
        return answer
    }

    private data class Answer(val status: Int, val etag: String?, val language: String?, val body: String, val token: String?)

    private fun Answer.step(): Step =
        try {
            Step.fromRepresentation(body, etag, language)
        } catch (e: Exception) {
            throw EngineException.Malformed(e)
        }

    private fun json(value: JsonElement) = JourneyJson.encodeToString(JsonElement.serializer(), value).toRequestBody(JSON)

    /** Starts an instance of a journey, with an optional initial context. */
    public suspend fun start(journey: String, context: JsonElement? = null): Step {
        val url = engine.newBuilder().addPathSegment("journeys").addPathSegment(journey).addPathSegment("instances").build()
        val post = suspend { request(url).post(json(context ?: JsonObject(emptyMap()))).build() }
        if (sessions != null && token() == null) startSession(null)
        val sent = token()
        var answer = exchange(post)
        // A session that has ended or expired gives way to a new one.
        if (answer.status == 401 && sessions != null && startSession(sent)) answer = exchange(post)
        if (answer.status != 201 && answer.status != 200) throw EngineException.Refused(Problem.from(answer.body, answer.status))
        return answer.step()
    }

    /**
     * Starts an anonymous session in place of the one with the token [old], unless another request
     * has already. False when the engine's host issues no tokens.
     */
    private suspend fun startSession(old: String?): Boolean = starting.withLock {
        val store = sessions ?: return false
        if (store.token() != old) return true
        val url = engine.newBuilder().addPathSegment("sessions").build()
        val answer = send(request(url, "application/json").post(json(JsonObject(emptyMap()))).build())
        if (answer.status == 404) return false
        if (answer.status != 201) throw EngineException.Refused(Problem.from(answer.body, answer.status))
        val token = runCatching { JourneyJson.decodeFromString(Issued.serializer(), answer.body).token }
            .getOrElse { throw EngineException.Malformed(it) }
        store.save(token)
        return true
    }

    /**
     * Signs the person out: their session ends, and the app forgets its token, also when the engine
     * cannot be reached, which then throws. Journeys they started signed in are theirs still.
     */
    public suspend fun signOut() {
        val store = sessions ?: return
        if (store.token() == null) return
        val url = engine.newBuilder().addPathSegment("sessions").addPathSegment("current").build()
        val request = request(url, "application/json").delete().build()
        store.save(null)
        send(request)
    }

    /** The current step of the instance at a URL, such as a representation's `self` link. */
    public suspend fun step(href: String): Step {
        val answer = exchange { request(url(href)).get().build() }
        if (answer.status != 200) throw EngineException.Refused(Problem.from(answer.body, answer.status))
        return answer.step()
    }

    /**
     * The step to show for one the engine answered with: that step, or the one its links lead to,
     * when its instance went on to another journey, called one, or was called and has ended. A
     * caller goes on just after the journey it called has ended, so links that lead back to an
     * instance already seen are followed again after a moment, a few times; then it is unavailable.
     */
    public suspend fun shown(step: Step): Step {
        val seen = mutableSetOf(url(step.href))
        val waits = RETURN_WAITS_MS.iterator()
        var current = step
        while (true) {
            val href = current.leadsTo ?: return current
            if (!seen.add(url(href))) {
                if (!waits.hasNext()) throw EngineException.Refused(Problem(status = 503, slug = "unavailable"))
                delay(waits.next())
                seen.clear()
                seen.add(url(href))
            }
            current = step(href)
        }
    }

    /** Posts an event to an action's URL, with field values by `bind` and the step's `ETag`. */
    public suspend fun send(href: String, values: Map<String, JsonElement>, etag: String?): EventResult {
        val answer = exchange {
            val b = request(url(href)).post(json(JsonObject(values)))
            if (etag != null) b.header("If-Match", etag)
            b.build()
        }
        return when (answer.status) {
            200 -> EventResult.Next(answer.step())
            412 -> EventResult.Conflict(answer.step())
            else -> EventResult.Refused(Problem.from(answer.body, answer.status))
        }
    }

    /**
     * The instance's versions as the engine announces them, as `ETag`s: the current one first, then
     * each newer one. The flow ends when the connection does, and fails when it cannot open.
     */
    public fun changes(href: String): Flow<String> = callbackFlow {
        val request = request(url("$href/changes"), accept = "text/event-stream").build()
        val listener = object : EventSourceListener() {
            override fun onEvent(eventSource: EventSource, id: String?, type: String?, data: String) {
                if (type == "change") etagOf(data)?.let { trySend(it) }
            }

            override fun onClosed(eventSource: EventSource) {
                channel.close()
            }

            override fun onFailure(eventSource: EventSource, t: Throwable?, response: Response?) {
                val refused = response?.takeIf { it.code == 401 }?.let { EngineException.Refused(Problem(status = 401, slug = "no-session")) }
                channel.close(refused ?: t ?: IOException("change stream answered ${response?.code}"))
            }
        }
        val source = EventSources.createFactory(http.newBuilder().readTimeout(java.time.Duration.ZERO).build())
            .newEventSource(request, listener)
        awaitClose { source.cancel() }
    }

    public companion object {
        public const val MEDIA_TYPE: String = "application/vnd.journey-atlas+json; version=1"
        /** How long to wait, each time, for a caller to go on after the journey it called has ended. */
        private val RETURN_WAITS_MS = listOf(50L, 100L, 200L, 400L, 800L)
        private val JSON = "application/json".toMediaType()

        /** `Accept-Language` for languages in order: `sv-SE, en;q=0.9`. */
        public fun acceptLanguage(languages: List<String>): String =
            languages.take(9).mapIndexed { i, l -> if (i == 0) l else "$l;q=0.${10 - i}" }.joinToString(", ")

        internal fun etagOf(data: String): String? =
            runCatching { JourneyJson.decodeFromString(Change.serializer(), data).etag }.getOrNull()

        @kotlinx.serialization.Serializable
        private data class Change(val etag: String)

        @kotlinx.serialization.Serializable
        private data class Issued(val token: String)
    }
}

/** Waits for a call's response without blocking, and cancels the call with the coroutine. */
internal suspend fun Call.await(): Response = suspendCancellableCoroutine { c ->
    enqueue(object : Callback {
        override fun onResponse(call: Call, response: Response) = c.resume(response) { _, r, _ -> r.close() }
        override fun onFailure(call: Call, e: IOException) = c.resumeWithException(e)
    })
    c.invokeOnCancellation { cancel() }
}
