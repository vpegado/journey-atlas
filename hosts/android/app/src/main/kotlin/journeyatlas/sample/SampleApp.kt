package journeyatlas.sample

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import journeyatlas.designsystem.AtlasGallery
import journeyatlas.designsystem.AtlasTheme
import journeyatlas.designsystem.GalleryEntry
import journeyatlas.designsystem.atlasRegistry
import journeyatlas.renderer.ui.Journey
import journeyatlas.renderer.ui.JourneyRenderer

private enum class Screen { Home, Invoice, Gallery }

/**
 * The sample app: send an invoice with J-014 against the engine at [engine], or look through the
 * design system's gallery. Everything a host writes to run journeys is the renderer below and one
 * `Journey` call.
 */
@Composable
fun SampleApp(engine: String, gallery: () -> List<GalleryEntry>) {
    val renderer = remember(engine) { JourneyRenderer(engine, atlasRegistry()) }
    var screen by rememberSaveable { mutableStateOf(Screen.Home) }
    // Back from a journey or the gallery goes home; a step's own back action, which Journey
    // handles, comes first.
    BackHandler(enabled = screen != Screen.Home) { screen = Screen.Home }
    AtlasTheme {
        Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).safeDrawingPadding()) {
            when (screen) {
                Screen.Home -> Home(open = { screen = it })
                Screen.Invoice -> {
                    TextButton({ screen = Screen.Home }) { Text("Close") }
                    Journey(renderer, start = "J-014", modifier = Modifier.weight(1f))
                }
                Screen.Gallery -> {
                    TextButton({ screen = Screen.Home }) { Text("Close") }
                    val entries = remember { gallery() }
                    AtlasGallery(entries, Modifier.weight(1f))
                }
            }
        }
    }
}

@Composable
private fun Home(open: (Screen) -> Unit) {
    Column(Modifier.fillMaxWidth().padding(24.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Text("Journey Atlas", Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineMedium)
        Text("Journeys from the engine, drawn with this app's design system.")
        Button({ open(Screen.Invoice) }, Modifier.fillMaxWidth()) { Text("Send an invoice") }
        OutlinedButton({ open(Screen.Gallery) }, Modifier.fillMaxWidth()) { Text("Design system gallery") }
    }
}
