package journeyatlas.sample

import android.content.Context
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.test.core.app.ApplicationProvider
import journeyatlas.designsystem.AtlasTheme
import journeyatlas.designsystem.atlasRegistry
import journeyatlas.renderer.JourneyModel
import journeyatlas.renderer.ui.Journey
import journeyatlas.renderer.ui.JourneyOptions
import journeyatlas.renderer.ui.JourneyRenderer
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** A journey placed inside a screen that scrolls, with `scrolls` off, sits between the screen's own content. */
@RunWith(RobolectricTestRunner::class)
class EmbeddingTest {
    @get:Rule
    val compose = createComposeRule()

    private val entry = fixtures(ApplicationProvider.getApplicationContext<Context>().assets)
        .first { it.name == "J-014/create-invoice/filled-in.en" }

    @Test
    fun aJourneyFitsInsideAScreenThatScrolls() {
        compose.setContent {
            val renderer = remember { JourneyRenderer("http://localhost:1/", atlasRegistry()) }
            val model = remember { JourneyModel.preview(entry.step) }
            AtlasTheme {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    Text("Above the journey")
                    Journey(renderer, model, options = JourneyOptions(scrolls = false))
                    Text("Below the journey")
                }
            }
        }
        compose.onNodeWithText("Above the journey").assertExists()
        compose.onNodeWithText("What are you charging for?").assertExists()
        compose.onNodeWithText("Below the journey").assertExists()
    }
}
