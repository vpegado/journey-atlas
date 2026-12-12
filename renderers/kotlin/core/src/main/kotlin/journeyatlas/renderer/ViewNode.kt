package journeyatlas.renderer

import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * One node of a step's view: a component, its props and its children. Views are decoded without
 * knowing which components exist, so a host's design system needs no change in the library.
 *
 * [component] is as the view names it, with or without a major version, such as `Form@3`.
 */
@Serializable
public data class ViewNode(
    val component: String,
    val props: JsonObject = JsonObject(emptyMap()),
    val children: List<ViewNode> = emptyList(),
) {
    /** The component's name without its major version. */
    public val name: String get() = component.substringBefore('@')

    /** The major version the view names, or null when it names none. */
    public val major: Int? get() = component.substringAfter('@', "").toIntOrNull()

    /** The props decoded as a design system's type, such as a generated `ButtonProps`. */
    public fun <P> decodeProps(deserializer: DeserializationStrategy<P>): P =
        JourneyJson.decodeFromJsonElement(deserializer, props)

    /** A nested component in a prop, such as a form's `submit` button, as a node of its own. */
    public fun nested(prop: String): ViewNode? {
        val value = props[prop] as? JsonObject ?: return null
        if (value["component"] == null) return null
        return runCatching { JourneyJson.decodeFromJsonElement(serializer(), value) }.getOrNull()
    }

    /** This node and every node under it, children and nested components alike, depth first. */
    public val allNodes: List<ViewNode>
        get() = buildList {
            add(this@ViewNode)
            for (key in props.keys.sorted()) nested(key)?.let { addAll(it.allNodes) }
            for (child in children) addAll(child.allNodes)
        }

    /** The `bind` of a field node, or null. */
    public val bind: String? get() = runCatching { props["bind"]?.jsonPrimitive?.content }.getOrNull()
}
