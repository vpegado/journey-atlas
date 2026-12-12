package journeyatlas.renderer.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import journeyatlas.renderer.ViewNode
import kotlinx.serialization.DeserializationStrategy

/**
 * The host's components: for each component name and major version, the composable that draws it.
 * The renderer holds no design system of its own.
 *
 * ```kotlin
 * val registry = ComponentRegistry().apply {
 *     register("Button", major = 1, ButtonProps.serializer()) { props, scope ->
 *         AcmeButton(props.label, enabled = scope.offers(props.action)) { scope.fire(props.action) }
 *     }
 * }
 * ```
 */
public class ComponentRegistry {
    private class Entry(
        val decodes: (ViewNode) -> Boolean,
        val draw: @Composable (ViewNode, RenderScope) -> Unit,
    )

    private val entries = mutableMapOf<String, MutableMap<Int, Entry>>()

    /**
     * Registers the composable for a component's major version. Its props are decoded with [props],
     * such as a generated `ButtonProps.serializer()`; a node whose props do not decode is unsupported.
     */
    public fun <P> register(name: String, major: Int, props: DeserializationStrategy<P>, content: @Composable (P, RenderScope) -> Unit) {
        entries.getOrPut(name) { mutableMapOf() }[major] = Entry(
            decodes = { node -> runCatching { node.decodeProps(props) }.isSuccess },
            draw = { node, scope ->
                val decoded = remember(node) { runCatching { node.decodeProps(props) }.getOrNull() }
                if (decoded != null) content(decoded, scope)
            },
        )
    }

    /** Every component and major version registered, such as `Button@1`, for `Journey-Components`. */
    public val components: List<String>
        get() = entries.flatMap { (name, majors) -> majors.keys.map { "$name@$it" } }.sorted()

    /** The entry for a node: the major version it names, or the newest registered when it names none. */
    private fun entry(node: ViewNode): Entry? {
        val majors = entries[node.name] ?: return null
        val major = node.major ?: majors.keys.maxOrNull() ?: return null
        return majors[major]
    }

    /** Whether the registry can draw a node: it has an entry for its version, and its props decode. */
    public fun supports(node: ViewNode): Boolean = entry(node)?.decodes?.invoke(node) ?: false

    /** The nodes in a view, its nested components included, that the registry cannot draw. */
    public fun unsupported(view: ViewNode): List<ViewNode> = view.allNodes.filterNot(::supports)

    @Composable
    internal fun Draw(node: ViewNode, scope: RenderScope) {
        entry(node)?.draw?.invoke(node, scope)
    }
}
