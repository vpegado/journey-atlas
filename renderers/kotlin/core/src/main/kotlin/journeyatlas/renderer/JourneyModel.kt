package journeyatlas.renderer

import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull

/** A message the renderer shows above a step. */
public data class Notice(val key: Messages.Key, val tone: Tone, val text: String) {
    public enum class Tone { Info, Warning, Critical }
}

/** Everything the journey view shows, as one value. */
public data class JourneyState(
    /** The step on screen, or null before the first one has loaded. */
    val step: Step? = null,
    /** A notice above the step, such as after a refused event. */
    val notice: Notice? = null,
    /** Field errors from the engine, by `bind`, in the step's language. */
    val fieldErrors: Map<String, String> = emptyMap(),
    /** Values typed into fields, by `bind`, until the step changes. */
    val typed: Map<String, JsonElement> = emptyMap(),
    /** Whether an event or a fetch is in flight. */
    val busy: Boolean = false,
    /** Whether the last request found the engine unreachable. Actions are disabled until one gets through. */
    val offline: Boolean = false,
    /** Why no step could be loaded, when none is on screen. */
    val failure: Notice? = null,
    /**
     * Grows by one each time a new step replaces the one on screen. The same step updated in place,
     * such as a waiting step with a new status, keeps it, so the view knows when to move focus.
     */
    val stepIdentity: Int = 0,
) {
    /** A field's value: what was typed, or else what the context holds at its `bind`. */
    public fun value(bind: String): JsonElement? = typed[bind] ?: step?.context?.at(bind)

    /** Whether an action can be fired now: the engine offers it, and the engine was reachable. */
    public fun offers(action: String): Boolean = step?.offers(action) == true && !offline
}

/**
 * One journey on screen: its current step, the values typed into its fields, and what the renderer
 * shows around it. It follows the web renderer's rules, so a journey behaves the same in every
 * channel. The journey view drives it; it holds no Compose, so it can be tested on the JVM.
 *
 * Call it from one thread, the main thread in an app, as Compose does.
 */
public class JourneyModel(
    public val client: EngineClient,
    public val messages: Messages = Messages(),
    /** The last step shown for each instance, shared by the views of one renderer, or null. */
    public val cache: StepCache? = null,
) {
    private val _state = MutableStateFlow(JourneyState())
    public val state: StateFlow<JourneyState> = _state.asStateFlow()

    /** A person's action that arrived while a request was in flight, sent once it is answered. */
    private var pending: Pair<String, Map<String, JsonElement>>? = null

    /** The newest version the engine announced while a request was in flight. */
    private var behind = 0

    private val current: JourneyState get() = _state.value

    /** Where a preview's fired actions go; null for a model that talks to an engine. */
    private var previewFired: ((String, Map<String, JsonElement>) -> Unit)? = null

    /** Whether this model only previews a step, and talks to no engine. */
    public val isPreview: Boolean get() = previewFired != null

    public companion object {
        private val PROBLEM_NOTICES = mapOf(
            "invalid-input" to Messages.Key.InvalidInput,
            "guard-failed" to Messages.Key.GuardFailed,
            "event-not-allowed" to Messages.Key.NotAllowed,
            "journey-finished" to Messages.Key.Finished,
            "invoke-failed" to Messages.Key.Unavailable,
        )

        /**
         * A model that shows one step and talks to no engine, for galleries, previews and snapshot
         * tests. Actions the step offers stay enabled; firing one calls [fired] with its values.
         */
        public fun preview(
            step: Step,
            messages: Messages = Messages(),
            fired: (String, Map<String, JsonElement>) -> Unit = { _, _ -> },
        ): JourneyModel {
            val client = EngineClient(EngineConfiguration("http://preview.invalid/", languages = { listOf(step.language) }))
            return JourneyModel(client, messages).apply {
                previewFired = fired
                _state.value = JourneyState(step = step, stepIdentity = 1)
            }
        }
    }

    /** The language of the step on screen, or the user's first language before there is one. */
    public val language: String get() = current.step?.language ?: client.configuration.languages().firstOrNull() ?: "en"

    /** The renderer's text for a key, in the step's language. */
    public fun text(key: Messages.Key): String = messages.text(key, language)

    // Loading

    /** Starts an instance of a journey and shows its first step. */
    public suspend fun start(journey: String, context: JsonElement? = null): Unit = load { client.start(journey, context) }

    /**
     * Shows the instance at a URL, such as one from a deep link. When the cache holds its last step,
     * that shows at once, and then the current one is fetched.
     */
    public suspend fun open(link: String) {
        val href = client.instanceHref(link)
        val cached = if (current.step == null) cache?.step(client.url(href).toString()) else null
        if (cached != null) {
            show(cached, replacing = true)
            sync()
        } else {
            load { client.step(href) }
        }
    }

    private suspend fun load(fetch: suspend () -> Step) {
        _state.update { it.copy(busy = true) }
        try {
            val next = client.shown(fetch())
            _state.update { it.copy(failure = null) }
            reachedEngine()
            show(next, replacing = true)
        } catch (e: EngineException) {
            _state.update { it.copy(failure = noticeFor(e)) }
        } finally {
            _state.update { it.copy(busy = false) }
        }
    }

    private fun noticeFor(e: EngineException): Notice = when {
        e is EngineException.Unreachable -> Notice(Messages.Key.Offline, Notice.Tone.Critical, text(Messages.Key.Offline))
        e is EngineException.Refused && e.problem.status == 404 -> Notice(Messages.Key.NotFound, Notice.Tone.Critical, text(Messages.Key.NotFound))
        else -> Notice(Messages.Key.Unavailable, Notice.Tone.Critical, text(Messages.Key.Unavailable))
    }

    // Fields

    /** Records what was typed into a field. */
    public fun setValue(bind: String, value: JsonElement?) {
        _state.update { it.copy(typed = it.typed + (bind to (value ?: JsonNull))) }
    }

    /** The values of fields by their `bind`, as an event's body sends them. */
    public fun values(binds: List<String>): Map<String, JsonElement> =
        binds.mapNotNull { b -> current.value(b)?.let { b to it } }.toMap()

    // Actions

    /**
     * Fires an action, as a component does when a person taps it or, with [auto], on its own, such
     * as a waiting step checking again. [values] are the fields the event sends, by `bind`.
     *
     * While a request is in flight, an automatic action is dropped, but a person's is kept and sent
     * once the step is updated, if the engine still offers it.
     */
    public suspend fun fire(action: String, values: Map<String, JsonElement> = emptyMap(), auto: Boolean = false) {
        previewFired?.let { preview ->
            if (current.step?.offers(action) == true && !auto) preview(action, values)
            return
        }
        if (current.busy) {
            if (!auto) pending = action to values
            return
        }
        val step = current.step ?: return
        val href = step.actions[action] ?: return
        if (current.offline && auto) return
        _state.update { it.copy(busy = true) }
        val result = try {
            when (val answer = client.send(href, values, step.etag)) {
                is EventResult.Next -> EventResult.Next(client.shown(answer.step))
                is EventResult.Conflict -> EventResult.Conflict(client.shown(answer.step))
                is EventResult.Refused -> answer
            }
        } catch (e: EngineException) {
            val unreachable = e is EngineException.Unreachable
            _state.update {
                it.copy(
                    busy = false, offline = unreachable,
                    notice = if (unreachable) Notice(Messages.Key.Offline, Notice.Tone.Critical, text(Messages.Key.Offline)) else noticeFor(e),
                )
            }
            return
        }
        reachedEngine()
        when (result) {
            is EventResult.Next -> show(result.step, replacing = result.step.replaces(step))
            is EventResult.Conflict -> {
                show(result.step, replacing = result.step.replaces(step))
                _state.update {
                    it.copy(notice = Notice(Messages.Key.Conflict, Notice.Tone.Warning, messages.text(Messages.Key.Conflict, result.step.language)))
                }
            }
            is EventResult.Refused -> refused(result.problem, values)
        }
        _state.update { it.copy(busy = false) }
        settle()
    }

    /**
     * The system's back gesture: fires the step's `back` action if the engine offers one. Returns
     * false when it does not, so the host can let the person leave; the instance stays saved.
     */
    public suspend fun back(): Boolean {
        if (!current.offers("back")) return false
        fire("back")
        return true
    }

    private suspend fun refused(problem: Problem, sent: Map<String, JsonElement>) {
        val key = PROBLEM_NOTICES[problem.slug] ?: if (problem.status == 404) Messages.Key.NotFound else Messages.Key.Unavailable
        val keep = problem.slug == "invalid-input" || problem.slug == "guard-failed"
        // Show the current step again, with what the person typed when the event was refused for it.
        val shown = current.step
        val fresh = shown?.let { runCatching { client.shown(client.step(it.href)) }.getOrNull() }
        if (fresh != null) {
            val typed = if (keep) current.typed + sent else emptyMap()
            show(fresh, replacing = fresh.replaces(shown))
            _state.update { it.copy(typed = typed) }
        }
        val language = current.step?.language ?: language
        val tone = if (keep || problem.slug == "invoke-failed") Notice.Tone.Critical else Notice.Tone.Warning
        _state.update {
            it.copy(
                fieldErrors = problem.errors.associate { e -> e.field to messages.field(e.message, language) },
                notice = Notice(key, tone, messages.text(key, language)),
            )
        }
    }

    /** A request got an answer: the engine is reachable, so actions work again and its notice goes. */
    private fun reachedEngine() {
        _state.update { it.copy(offline = false, notice = it.notice?.takeUnless { n -> n.key == Messages.Key.Offline }) }
    }

    /** Whether a step takes another's place on screen: another state, or another instance. */
    private fun Step.replaces(other: Step) = href != other.href || state != other.state

    /** Puts a step on screen. A new state replaces the old step; the same state is updated in place. */
    private fun show(next: Step, replacing: Boolean) {
        // A version announced for the instance before says nothing about this one.
        if (next.href != current.step?.href) behind = 0
        if (next.href.isNotEmpty()) cache?.store(client.url(next.href).toString(), next)
        _state.update {
            it.copy(
                step = next, notice = null, fieldErrors = emptyMap(), typed = emptyMap(),
                stepIdentity = if (replacing) it.stepIdentity + 1 else it.stepIdentity,
            )
        }
    }

    /** After a request: sends a person's action that waited, or catches up with a newer version. */
    private suspend fun settle() {
        pending?.let { (action, values) ->
            pending = null
            if (current.offers(action)) {
                fire(action, values)
                return
            }
        }
        if (behind > (current.step?.revision ?: 0)) {
            behind = 0
            sync()
        }
    }

    // Following changes

    /**
     * The engine announced a version of the instance, from its change stream. When it is newer than
     * the step on screen, fetch the current step, or wait for the request in flight first.
     */
    public suspend fun announced(etag: String) {
        val version = Step.revisionOf(etag)
        if (version <= (current.step?.revision ?: 0)) return
        if (current.busy) behind = maxOf(behind, version) else sync()
    }

    /**
     * Fetches the current step. A fetch that finds the version already shown changes nothing, so a
     * notice or what the person was typing stays.
     */
    public suspend fun sync() {
        val shown = current.step ?: return
        if (current.busy) return
        _state.update { it.copy(busy = true) }
        try {
            val fresh = client.shown(client.step(shown.href))
            reachedEngine()
            if (fresh.href != shown.href || fresh.etag != shown.etag) show(fresh, replacing = fresh.replaces(shown))
        } catch (e: EngineException) {
            if (e is EngineException.Unreachable) {
                _state.update { it.copy(offline = true, notice = Notice(Messages.Key.Offline, Notice.Tone.Critical, text(Messages.Key.Offline))) }
            }
        } finally {
            _state.update { it.copy(busy = false) }
        }
    }

    /**
     * Follows the instance's change stream until the coroutine is cancelled or the journey ends, so
     * a change made elsewhere shows here: on another device, in another window, or by a timer. Run
     * it while the journey is on screen and the app is in the foreground. It reconnects after a
     * dropped connection, and the stream's first event catches it up. When another instance takes
     * its place on screen, such as a journey it called, it follows that one.
     */
    public suspend fun follow(retryAfter: Duration = 2.seconds) {
        var wait = retryAfter
        while (currentCoroutineContext().isActive && !isPreview) {
            val step = current.step ?: return
            if (step.finished) return
            try {
                client.changes(step.href).collect { etag ->
                    reachedEngine()
                    wait = retryAfter
                    if (current.step?.href == step.href) announced(etag)
                    if (current.step?.finished == true || current.step?.href != step.href) throw Moved()
                }
            } catch (_: Moved) {
                continue
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // A dropped connection: try again after a while.
            }
            delay(wait)
            wait = minOf(wait * 2, 30.seconds)
        }
    }

    /** The stream's instance has ended, or is no longer the one on screen. */
    private class Moved : Exception()
}
