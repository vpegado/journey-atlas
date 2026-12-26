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
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SheetValue
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import journeyatlas.designsystem.AtlasGallery
import journeyatlas.designsystem.AtlasTheme
import journeyatlas.designsystem.GalleryEntry
import journeyatlas.designsystem.atlasRegistry
import journeyatlas.renderer.ui.Journey
import journeyatlas.renderer.ui.JourneyOptions
import journeyatlas.renderer.ui.JourneyRenderer
import journeyatlas.renderer.ui.KeystoreSessionStore
import journeyatlas.renderer.ui.appClient

private enum class Screen { Home, Gallery }

/**
 * The sample app: send an invoice with J-014 against the engine at [engine], or look through the
 * design system's gallery. Everything a host writes to run journeys is the renderer below and one
 * `Journey` call. A [link] to a journey, when it changes, opens that journey in the sheet.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SampleApp(engine: String, gallery: () -> List<GalleryEntry>, link: JourneyLink? = null) {
    val context = LocalContext.current
    val renderer = remember(engine) {
        JourneyRenderer(engine, atlasRegistry(), client = appClient(context), sessions = KeystoreSessionStore(context), signIn = "J-015")
    }
    var screen by rememberSaveable { mutableStateOf(Screen.Home) }
    // The invoice under way, kept when its sheet is closed half-way so it can be continued.
    var invoice by rememberSaveable { mutableStateOf<String?>(null) }
    var sheetOpen by rememberSaveable { mutableStateOf(false) }
    var sent by rememberSaveable { mutableStateOf(false) }
    // The journey a link opened, while its sheet is open. It is not the invoice to continue.
    var linked by rememberSaveable { mutableStateOf<String?>(null) }
    LaunchedEffect(link) {
        if (link != null) {
            if (sent && linked == null) invoice = null
            linked = link.path
            sent = false
            sheetOpen = true
        }
    }
    // Back from the gallery goes home.
    BackHandler(enabled = screen != Screen.Home) { screen = Screen.Home }
    AtlasTheme {
        Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).safeDrawingPadding()) {
            when (screen) {
                Screen.Home -> Home(continues = invoice != null, invoice = { sheetOpen = true }, gallery = { screen = Screen.Gallery })
                Screen.Gallery -> {
                    TextButton({ screen = Screen.Home }) { Text("Close") }
                    val entries = remember { gallery() }
                    AtlasGallery(entries, Modifier.weight(1f))
                }
            }
        }
        // The journey in a sheet over the app's own screen. Closing it keeps the instance, saved on
        // the engine, to continue; once the invoice is sent, the next one starts afresh. The system
        // back fires the step's own back action first, and otherwise closes the sheet.
        if (sheetOpen) {
            val close = {
                sheetOpen = false
                if (sent && linked == null) invoice = null
                sent = false
                linked = null
            }
            // The instance it continues, fixed while the sheet is open, so learning the new
            // instance's path does not start the journey again.
            val opened = remember(linked) { linked ?: invoice }
            ModalBottomSheet(onDismissRequest = close, sheetState = rememberBottomSheetState(SheetValue.Hidden, setOf(SheetValue.Hidden, SheetValue.Expanded))) {
                Column(Modifier.fillMaxSize()) {
                    TextButton(close, Modifier.align(Alignment.End).padding(horizontal = 8.dp)) { Text(if (sent) "Done" else "Close") }
                    val options = JourneyOptions(onInstance = { if (linked == null) invoice = it }, onFinish = { sent = true })
                    if (opened != null) {
                        Journey(renderer, instance = opened, modifier = Modifier.weight(1f), options = options)
                    } else {
                        Journey(renderer, start = "J-014", modifier = Modifier.weight(1f), options = options)
                    }
                }
            }
        }
    }
}

@Composable
private fun Home(continues: Boolean, invoice: () -> Unit, gallery: () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(24.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Text("Journey Atlas", Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineMedium)
        Text("Journeys from the engine, drawn with this app's design system.")
        Button(invoice, Modifier.fillMaxWidth()) { Text(if (continues) "Continue the invoice" else "Send an invoice") }
        OutlinedButton(gallery, Modifier.fillMaxWidth()) { Text("Design system gallery") }
    }
}
