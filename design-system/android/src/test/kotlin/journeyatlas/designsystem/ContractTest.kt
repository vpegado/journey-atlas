package journeyatlas.designsystem

import journeyatlas.designsystem.generated.ButtonProps
import journeyatlas.designsystem.generated.NoticeProps
import journeyatlas.designsystem.generated.SummaryItemProps
import journeyatlas.designsystem.generated.TextFieldProps
import journeyatlas.designsystem.generated.atlasComponents
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * Architecture's contract test: every step the engines draw, the design system draws with no
 * fallback, and with a control for every action the engine offers.
 */
class ContractTest {
    private val registry = atlasRegistry()

    @Test
    fun theRegistryHasEveryComponent() {
        assertEquals(atlasComponents.map { (name, major) -> "$name@$major" }.sorted(), registry.components)
    }

    @Test
    fun componentsMdDescribesEveryComponent() {
        val file = java.io.File(Fixtures.root, "../../design-system/native-mapping.json")
        val mapping = journeyatlas.renderer.JourneyJson.parseToJsonElement(file.readText()) as kotlinx.serialization.json.JsonObject
        val names = mapping.keys.filterNot { it.startsWith("$") }.toSet()
        assertEquals(atlasComponents.map { it.first }.toSet(), names)
        for (name in names) {
            val android = ((mapping.getValue(name) as kotlinx.serialization.json.JsonObject)["android"] as? JsonPrimitive)?.contentOrNull
            assertTrue(!android.isNullOrBlank(), "$name has no Android form")
        }
    }

    @Test
    fun everyFixtureDrawsWithNoFallback() {
        assertEquals(172, Fixtures.all.count { !it.startsWith("oldest/") })
        for (name in Fixtures.all) {
            val step = Fixtures.step(name)
            val view = step.view
            if (view == null) {
                // A journey that ended with no view, such as one abandoned, offers nothing to draw.
                assertTrue(step.finished && step.actions.isEmpty(), "$name has actions but no view")
                continue
            }
            assertEquals(emptyList(), registry.unsupported(view).map { it.component }, name)
            val named = view.allNodes.mapNotNull { (it.props["action"] as? JsonPrimitive)?.contentOrNull }.toSet()
            // The system back fires `back`, so it needs no control of its own.
            for (action in step.actions.keys - "back") assertTrue(action in named, "$name offers $action with no control")
        }
    }

    /**
     * The oldest supported Android app, with only the components in design-system/supported.json,
     * draws every step of the journeys offered on Android: as the engines draw it for that app, under
     * oldest/ when that differs, each step names only those components, or is an accepted fallback.
     */
    @Test
    fun theOldestSupportedAppDrawsEveryStepOfItsJourneys() {
        val json = journeyatlas.renderer.JourneyJson
        val repo = java.io.File(Fixtures.root, "../..")
        val supported = json.parseToJsonElement(java.io.File(repo, "design-system/supported.json").readText()).jsonObject
        val app = supported.getValue("platforms").jsonObject.getValue("android").jsonObject
        val has = app.getValue("components").jsonArray.map { it.jsonPrimitive.content }.toSet()
        val accepted = supported["accepted"]?.jsonObject?.keys ?: emptySet()
        val current = atlasComponents.toMap()
        var checked = 0
        for (name in Fixtures.all.filterNot { it.startsWith("oldest/") }) {
            val (journey, state) = name.split("/")
            val definition = json.parseToJsonElement(java.io.File(repo, "journeys/$journey.json").readText()).jsonObject
            if ("android" !in definition.getValue("channels").jsonArray.map { it.jsonPrimitive.content }) continue
            checked++
            val step = Fixtures.step(if (java.io.File(Fixtures.root, "oldest/$name.android.json").exists()) "oldest/$name" else name)
            val view = step.view
            if (view == null) {
                assertTrue(step.fallback == null || "$journey.$state" in accepted, "$name is a fallback for the oldest app")
                continue
            }
            for (node in view.allNodes) {
                val ref = if ('@' in node.component) node.component else "${node.component}@${current[node.component]}"
                assertTrue(ref in has, "$name: the oldest supported app cannot draw $ref")
            }
            assertEquals(emptyList(), registry.unsupported(view).map { it.component }, name)
        }
        assertTrue(checked > 0)
    }

    @Test
    fun amountsAreReadAsOnTheWeb() {
        assertEquals(12500.0, AtlasWords.amount("12 500"))
        assertEquals(12500.5, AtlasWords.amount("12500.50"))
        assertEquals(12500.5, AtlasWords.amount(" 12 500,5 "))
        assertEquals(-40.0, AtlasWords.amount("-40"))
        assertNull(AtlasWords.amount("12.345"))
        assertNull(AtlasWords.amount("abc"))
        assertNull(AtlasWords.amount(""))
    }

    @Test
    fun wordsInEveryLanguage() {
        for (key in AtlasWords.Key.entries) {
            assertTrue(AtlasWords.text(key, "sv-SE").isNotEmpty())
            assertEquals(AtlasWords.text(key, "en"), AtlasWords.text(key, "fi"))
        }
        assertEquals("Fyll i det här fältet.", AtlasWords.text(AtlasWords.Key.Required, "sv-SE"))
    }

    /** A value from a newer version of a schema reads as the enum's fallback, so the step still draws. */
    @Test
    fun unknownEnumValuesReadAsTheirFallback() {
        val json = journeyatlas.renderer.JourneyJson
        assertEquals(ButtonProps.Variant.Secondary, json.decodeFromString<ButtonProps>("""{"label":"Save","action":"save","variant":"ghost"}""").variant)
        assertEquals(NoticeProps.Tone.Info, json.decodeFromString<NoticeProps>("""{"tone":"celebration","message":"Done"}""").tone)
        assertEquals(SummaryItemProps.Format.Text, json.decodeFromString<SummaryItemProps>("""{"label":"Due","value":"invoice.due","format":"duration"}""").format)
        assertEquals(TextFieldProps.InputType.Text, json.decodeFromString<TextFieldProps>("""{"label":"Code","bind":"code","inputType":"otp"}""").inputType)
        // Known values are read as themselves.
        assertEquals(ButtonProps.Variant.Danger, json.decodeFromString<ButtonProps>("""{"label":"Delete","action":"delete","variant":"danger"}""").variant)
    }

    @Test
    fun qrCodesAreEncoded() {
        val matrix = qrMatrix("bankid.8f2c-4d1a")
        assertTrue(matrix != null && matrix.width == matrix.height && matrix.width >= 21)
        assertNull(qrMatrix(""))
    }
}
