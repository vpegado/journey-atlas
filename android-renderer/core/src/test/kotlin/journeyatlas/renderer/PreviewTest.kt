package journeyatlas.renderer

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

class PreviewTest {
    @Test
    fun aPreviewShowsItsStepAndSendsNothing() = runTest {
        val step = Fixtures.step("J-014/create-invoice/filled-in.en")
        val fired = mutableListOf<Pair<String, Map<String, JsonElement>>>()
        val model = JourneyModel.preview(step) { action, values -> fired += action to values }
        assertTrue(model.isPreview)
        assertEquals(step, model.state.value.step)
        assertEquals(1, model.state.value.stepIdentity)
        assertTrue(model.state.value.offers("next"))
        model.fire("next", mapOf("client.name" to JsonPrimitive("Acme AB")))
        model.fire("next", auto = true)
        model.fire("not-offered")
        assertEquals(listOf("next"), fired.map { it.first })
        assertEquals(mapOf("client.name" to JsonPrimitive("Acme AB")), fired.first().second)
        assertEquals(step, model.state.value.step)
        assertNull(model.state.value.notice)
        model.follow()
    }
}
