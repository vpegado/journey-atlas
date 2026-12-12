package journeyatlas.renderer

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject

/**
 * The JSON settings the renderer reads the engine's answers with. Props and fields the renderer
 * does not know, such as those from a newer minor version of a component's schema, are ignored.
 */
public val JourneyJson: Json = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
}

/** The value at a dotted context path, such as `invoice.amount`, or null when there is none. */
public fun JsonElement.at(path: String): JsonElement? {
    var current: JsonElement? = this
    for (key in path.split('.')) {
        current = (current as? JsonObject)?.get(key) ?: return null
    }
    return current
}

/** A copy with the value at a dotted path set, making objects along the way. */
public fun JsonElement.setting(path: String, value: JsonElement): JsonElement {
    fun set(node: JsonElement?, keys: List<String>): JsonElement {
        if (keys.isEmpty()) return value
        val obj = (node as? JsonObject).orEmpty()
        return JsonObject(obj + (keys[0] to set(obj[keys[0]], keys.drop(1))))
    }
    return set(this, path.split('.'))
}

internal fun JsonObject?.orEmpty(): Map<String, JsonElement> = this ?: emptyMap()

internal val JsonElement?.isEmptyValue: Boolean
    get() = this == null || this is JsonNull || (this is kotlinx.serialization.json.JsonPrimitive && isString && content.isEmpty())
