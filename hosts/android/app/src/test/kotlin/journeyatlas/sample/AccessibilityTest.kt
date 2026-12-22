package journeyatlas.sample

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import journeyatlas.designsystem.AtlasStepPreview
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * Every state of J-014 to J-017 and J-019, in every language, drawn as the gallery draws it, is usable with
 * TalkBack: whatever can be tapped or typed into has a name and is big enough to hit, and a step's
 * title is a heading. So is the app's home screen. Contrast comes from the design
 * system's tokens and is seen in its snapshots.
 */
@RunWith(RobolectricTestRunner::class)
class AccessibilityTest {
    @get:Rule
    val compose = createComposeRule()

    private val entries = fixtures(ApplicationProvider.getApplicationContext<Context>().assets)

    @Test
    fun theGalleryHasEveryFixture() {
        assertEquals(172, entries.size)
    }

    @Test
    fun everyStepIsUsable() {
        var shown by mutableStateOf(entries.first())
        compose.setContent { AtlasStepPreview(shown.step) }
        val problems = entries.flatMap { entry ->
            shown = entry
            compose.waitForIdle()
            val root = compose.onRoot().fetchSemanticsNode()
            val titled = entry.step.view?.props?.get("title") != null
            val headed = !titled || root.all().any { it.config.contains(SemanticsProperties.Heading) }
            (problems(root) + listOfNotNull("no heading".takeUnless { headed })).map { "${entry.name}: $it" }
        }
        assertTrue(problems.joinToString("\n"), problems.isEmpty())
    }

    @Test
    fun theHomeScreenIsUsable() {
        compose.setContent { SampleApp("http://localhost:1/", gallery = { entries }) }
        val problems = problems(compose.onRoot().fetchSemanticsNode())
        assertTrue(problems.joinToString("\n"), problems.isEmpty())
    }

    private fun SemanticsNode.all(): List<SemanticsNode> = listOf(this) + children.flatMap { it.all() }

    /**
     * What TalkBack users would miss: controls with no name. And targets too small to hit: drawn
     * under 24dp, WCAG 2.2's AA minimum, or with a tap area under Android's 48dp, which Compose
     * makes for any control unless something stops it.
     */
    private fun problems(root: SemanticsNode): List<String> {
        val drawn = with(compose.density) { 24.dp.toPx() } - 0.5f
        val touch = with(compose.density) { 48.dp.toPx() } - 0.5f
        return root.all().flatMap { node ->
            val config = node.config
            val control = config.contains(SemanticsActions.OnClick) || config.contains(SemanticsActions.SetText)
            if (!control || config.getOrNull(SemanticsProperties.Disabled) != null) return@flatMap emptyList()
            val name = (config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text } +
                config.getOrNull(SemanticsProperties.ContentDescription).orEmpty()).joinToString(" ").trim()
            val size = node.boundsInRoot
            val area = node.touchBoundsInRoot
            listOfNotNull(
                "a control with no name".takeIf { name.isEmpty() },
                "\"$name\" is drawn ${size.width.toInt()}×${size.height.toInt()}px, under 24dp".takeIf { size.width < drawn || size.height < drawn },
                "\"$name\" has a ${area.width.toInt()}×${area.height.toInt()}px tap area, under 48dp".takeIf { area.width < touch || area.height < touch },
            )
        }
    }
}
