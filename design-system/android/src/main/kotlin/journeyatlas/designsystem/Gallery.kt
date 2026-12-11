package journeyatlas.designsystem

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import journeyatlas.renderer.JourneyModel
import journeyatlas.renderer.Step
import journeyatlas.renderer.ui.Journey
import journeyatlas.renderer.ui.JourneyRenderer
import kotlinx.serialization.json.JsonElement

/**
 * One step drawn with this design system, sending nothing: for a gallery, previews and snapshot
 * tests. Actions the step offers stay enabled; firing one calls [fired].
 */
@Composable
public fun AtlasStepPreview(
    step: Step,
    modifier: Modifier = Modifier,
    fired: (String, Map<String, JsonElement>) -> Unit = { _, _ -> },
) {
    val renderer = remember { JourneyRenderer("http://preview.invalid/", atlasRegistry(), languages = { listOf(step.language) }) }
    val model = remember(step) { JourneyModel.preview(step, fired = fired) }
    AtlasTheme {
        Journey(renderer, model, modifier.background(MaterialTheme.colorScheme.background))
    }
}

/** A step in the gallery, such as `J-014/create-invoice/filled-in.en`. */
public data class GalleryEntry(val name: String, val step: Step)

/**
 * Every step it is given, drawn with this design system, with the action the last one fired. A
 * gallery app gives it the renderer fixtures, every state of J-014 and J-015.
 */
@Composable
public fun AtlasGallery(entries: List<GalleryEntry>, modifier: Modifier = Modifier) {
    var open by rememberSaveable { mutableStateOf<String?>(null) }
    var fired by remember { mutableStateOf<String?>(null) }
    AtlasTheme {
        Column(modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) {
            val entry = entries.firstOrNull { it.name == open }
            if (entry == null) {
                Text("Atlas design system", Modifier.padding(dp16).semantics { heading() }, style = MaterialTheme.typography.titleLarge)
                LazyColumn {
                    items(entries, key = { it.name }) {
                        Text(it.name, Modifier.fillMaxWidth().clickable { open = it.name }.padding(dp16))
                        HorizontalDivider()
                    }
                }
            } else {
                TextButton({ open = null }) { Text("← ${entry.name}") }
                AtlasStepPreview(entry.step, Modifier.weight(1f)) { action, values -> fired = "$action ${values.keys.sorted()}" }
                fired?.let { Text(it, Modifier.fillMaxWidth().padding(dp16), style = MaterialTheme.typography.bodySmall) }
            }
        }
    }
}

private val dp16 = Space.s4
