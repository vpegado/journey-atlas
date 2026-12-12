package journeyatlas.renderer.ui

import androidx.compose.ui.focus.FocusRequester
import journeyatlas.renderer.EngineClient
import journeyatlas.renderer.EngineConfiguration
import journeyatlas.renderer.JourneyModel
import journeyatlas.renderer.ViewNode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.MainScope
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

class RegistryTest {
    private val strings = MapSerializer(String.serializer(), String.serializer())
    private val registry = ComponentRegistry().apply {
        register("Button", 1, strings) { _, _ -> }
        register("Form", 2, JsonObject.serializer()) { _, _ -> }
        register("Form", 3, JsonObject.serializer()) { _, _ -> }
    }

    private fun node(component: String, props: JsonObject = buildJsonObject { put("title", "T") }, children: List<ViewNode> = emptyList()) =
        ViewNode(component, props, children)

    @Test
    fun componentsForTheHeader() {
        assertEquals(listOf("Button@1", "Form@2", "Form@3"), registry.components)
    }

    @Test
    fun majorVersions() {
        assertTrue(registry.supports(node("Form@2")))
        assertTrue(registry.supports(node("Form")))
        assertFalse(registry.supports(node("Form@4")))
        assertFalse(registry.supports(node("Table")))
    }

    @Test
    fun propsThatDoNotDecodeAreUnsupported() {
        assertFalse(registry.supports(node("Button", buildJsonObject { putJsonObject("label") { put("x", 1) } })))
    }

    @Test
    fun unsupportedNodesIncludeNestedComponents() {
        val submit = buildJsonObject {
            put("title", "T")
            putJsonObject("submit") { put("component", "Button"); putJsonObject("props") { put("label", "Save") } }
        }
        assertEquals(listOf("Chart"), registry.unsupported(node("Form@3", submit, listOf(node("Chart")))).map { it.name })
        val slider = buildJsonObject {
            put("title", "T")
            putJsonObject("submit") { put("component", "Slider"); putJsonObject("props") {} }
        }
        assertEquals(listOf("Slider"), registry.unsupported(node("Form@3", slider)).map { it.name })
    }

    @Test
    fun scopeHelpers() {
        val model = JourneyModel(EngineClient(EngineConfiguration("https://atlas.example.com/")))
        val form = node(
            "Form@3",
            children = listOf(node("TextField", buildJsonObject { put("bind", "client.name") }), node("TextField", buildJsonObject { put("bind", "client.email") })),
        )
        model.setValue("client.name", JsonPrimitive("Acme AB"))
        val scope = RenderScope(form, model, model.state.value, registry, MainScope(), FocusRequester())
        assertEquals(listOf("client.name", "client.email"), scope.binds)
        assertEquals(mapOf("client.name" to JsonPrimitive("Acme AB")), scope.values)
        assertFalse(scope.offers("save"))
    }
}
