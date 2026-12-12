package journeyatlas.renderer.ui

import androidx.compose.foundation.focusable
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import journeyatlas.renderer.JourneyModel
import journeyatlas.renderer.JourneyState
import journeyatlas.renderer.Step
import journeyatlas.renderer.ValueFormat
import journeyatlas.renderer.ViewNode
import journeyatlas.renderer.at
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement

/**
 * What a component's composable is given to draw itself and act: its node, the step, the fields'
 * values and a way to fire actions. Components never talk to the engine themselves.
 */
public class RenderScope internal constructor(
    /** The node being drawn. */
    public val node: ViewNode,
    public val model: JourneyModel,
    /** The state on screen when this was drawn. */
    public val state: JourneyState,
    private val registry: ComponentRegistry,
    private val scope: CoroutineScope,
    private val headingFocus: FocusRequester,
) {
    /** The step on screen. */
    public val step: Step? get() = state.step

    /** The step's language, for formatting values and for the component's own words. */
    public val language: String get() = step?.language ?: model.language

    private fun with(node: ViewNode) = RenderScope(node, model, state, registry, scope, headingFocus)

    /** Draws another node, such as a child or a nested component, through the registry. */
    @Composable
    public fun Render(node: ViewNode?) {
        if (node != null) registry.Draw(node, with(node))
    }

    /** Draws a nested component from one of this node's props, such as a form's `submit` button. */
    @Composable
    public fun RenderProp(prop: String) {
        Render(node.nested(prop))
    }

    /** This node's children, drawn in order. */
    @Composable
    public fun Children() {
        for (child in node.children) Render(child)
    }

    /** Whether an action can be fired now. A component leaves out or disables an action that cannot. */
    public fun offers(action: String): Boolean = state.offers(action)

    /**
     * Fires an action: a person's tap, or with [auto] one the component fires on its own, such as a
     * waiting step checking again. [values] are the fields the event sends, by `bind`.
     */
    public fun fire(action: String, values: Map<String, JsonElement> = emptyMap(), auto: Boolean = false) {
        scope.launch { model.fire(action, values, auto) }
    }

    /** A field's value: what was typed, or else what the context holds at [bind]. */
    public fun value(bind: String): JsonElement? = state.value(bind)

    /** Records what was typed into a field. */
    public fun setValue(bind: String, value: JsonElement?): Unit = model.setValue(bind, value)

    /** The engine's error for a field, in the step's language, after a refused event. */
    public fun error(bind: String): String? = state.fieldErrors[bind]

    /** Every field's `bind` under this node, such as a form's fields. */
    public val binds: List<String> get() = node.allNodes.mapNotNull { it.bind }

    /** The values of the fields under this node, by `bind`, for an event's body. */
    public val values: Map<String, JsonElement>
        get() = binds.mapNotNull { b -> value(b)?.let { b to it } }.toMap()

    /** A value from the step's context, by its dotted path. */
    public fun valueAt(path: String): JsonElement? = step?.context?.at(path)

    /** A value from the context, formatted for the step's language, as a summary shows it. */
    public fun formatted(path: String, format: ValueFormat = ValueFormat.Text, currency: String? = null): String =
        format.format(valueAt(path), language, currency)

    /**
     * For the step's heading: marks it as a heading, and takes focus when a new step appears, so
     * TalkBack announces it. A step's top component puts it on its heading.
     */
    public val headingModifier: Modifier
        get() = Modifier.focusRequester(headingFocus).focusable().semantics { heading() }
}
