package journeyatlas.renderer

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/**
 * A step the app cannot draw: the engine sends this in place of its view, with the components the
 * app lacks, such as `Form@4`, and offers no actions.
 */
@Serializable
public data class Fallback(
    /** Why: `update`, a newer version of the app can draw it. */
    val reason: String = "update",
    val components: List<String> = emptyList(),
)

/** An instance's current step: the engine's representation, with its `ETag` and language. */
public data class Step(
    val journey: String,
    /** The journey version the instance runs on. */
    val version: Int,
    val instance: String,
    val state: String,
    /** Only in a final state: how the journey ended. */
    val outcome: String? = null,
    /** The state's view, with its copy already in [language], or null when the state has none. */
    val view: ViewNode?,
    /** In place of the view, when the app lacks a component the step needs. */
    val fallback: Fallback? = null,
    val context: JsonElement = JsonObject(emptyMap()),
    /** The actions the engine offers now, by name, each with the URL its event is posted to. */
    val actions: Map<String, String> = emptyMap(),
    /** `self`, `journey` and `history`, and `next`, `call` or `return` when another instance has the step to show, as URLs. */
    val links: Map<String, String> = emptyMap(),
    /** `"v<n>"`, where n grows by one with each transition. */
    val etag: String? = null,
    /** The language the engine chose, from `Content-Language`. */
    val language: String = "en",
    /** Where addresses find the journey: its path, or its id. Null from engines that do not send it. */
    val path: String? = null,
    /** The stage the current state is in, or null. */
    val stage: String? = null,
) {
    /** The instance's URL. */
    public val href: String get() = links["self"].orEmpty()

    /**
     * The instance to show in place of this one: the journey it went on to, the one it called and
     * waits for, or, once it has ended, the one that called it. Null when this one has the step to show.
     */
    public val leadsTo: String? get() = links["next"] ?: links["call"] ?: links["return"]

    /**
     * The instance's address in the web renderer, under its base path: `/{journey path}/{instance}`,
     * then its stage when it has one, such as `/identify-with-bankid/3f2a/approve`.
     */
    public val address: String get() = "/${path ?: journey}/$instance" + (stage?.let { "/$it" } ?: "")

    /** Whether the journey has ended. */
    public val finished: Boolean get() = outcome != null

    /** The number in the `ETag`, which grows with each transition, or 0 without one. */
    public val revision: Int get() = revisionOf(etag)

    /** Whether the engine offers an action now. */
    public fun offers(action: String): Boolean = action in actions

    public companion object {
        /** Decodes a representation, as the engine sends it as `application/vnd.journey-atlas+json`. */
        public fun fromRepresentation(text: String, etag: String?, language: String?): Step {
            val r = JourneyJson.decodeFromString(Representation.serializer(), text)
            return Step(
                journey = r.journey, version = r.version, instance = r.instance, state = r.state, outcome = r.outcome,
                view = r.view, fallback = r.fallback, context = r.context ?: JsonObject(emptyMap()),
                actions = r.actions.orEmpty().mapValues { it.value.href }, links = r.links.orEmpty().mapValues { it.value.href },
                etag = etag, language = language ?: "en", path = r.path, stage = r.stage,
            )
        }

        /**
         * The app's page in Google Play, from its package name, when Google Play installed it; a build
         * from elsewhere, such as a debug build, has none.
         */
        public fun googlePlayPage(packageName: String, installer: String?): String? =
            if (installer == "com.android.vending") "https://play.google.com/store/apps/details?id=$packageName" else null

        /** The number in an `ETag` such as `"v12"`, or 0. */
        public fun revisionOf(etag: String?): Int =
            etag?.substringAfter('v', "")?.takeWhile { it.isDigit() }?.toIntOrNull() ?: 0
    }

    @Serializable
    private data class Href(val href: String)

    @Serializable
    private data class Representation(
        val journey: String,
        val version: Int,
        val instance: String,
        val state: String,
        val path: String? = null,
        val stage: String? = null,
        val outcome: String? = null,
        val view: ViewNode? = null,
        val fallback: Fallback? = null,
        val context: JsonElement? = null,
        val actions: Map<String, Href>? = null,
        val links: Map<String, Href>? = null,
    )
}

/** An error the engine answers with, as `application/problem+json`. */
public data class Problem(
    val status: Int,
    /** The last part of the problem's `type`, such as `invalid-input` or `guard-failed`. */
    val slug: String,
    val title: String = "",
    val detail: String? = null,
    val errors: List<FieldError> = emptyList(),
) {
    /** An engine field error: the field's `bind`, and a message in English for developers. */
    @Serializable
    public data class FieldError(val field: String, val message: String)

    public companion object {
        public fun from(text: String, status: Int): Problem {
            val body = runCatching { JourneyJson.decodeFromString(Body.serializer(), text) }.getOrNull()
            val slug = body?.type?.substringAfterLast('/') ?: "status-$status"
            return Problem(status, slug, body?.title.orEmpty(), body?.detail, body?.errors.orEmpty())
        }
    }

    @Serializable
    private data class Body(
        val type: String? = null,
        val title: String? = null,
        val detail: String? = null,
        val errors: List<FieldError>? = null,
    )
}
