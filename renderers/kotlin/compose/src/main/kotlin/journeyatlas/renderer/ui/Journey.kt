package journeyatlas.renderer.ui

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.LocaleList
import java.util.concurrent.atomic.AtomicBoolean
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import journeyatlas.renderer.EngineClient
import journeyatlas.renderer.EngineConfiguration
import journeyatlas.renderer.JourneyModel
import journeyatlas.renderer.Messages
import journeyatlas.renderer.Notice
import journeyatlas.renderer.SessionStore
import journeyatlas.renderer.Step
import journeyatlas.renderer.StepCache
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient

/** Everything a journey needs: the engine, the host's components, and its own choices. */
public class JourneyRenderer(
    /** The engine's URL with its base path, such as `https://atlas.example.com/atlas`. */
    engine: String,
    public val registry: ComponentRegistry,
    /**
     * The web renderer's URL with its base path. A step the app cannot draw offers to continue there,
     * at the instance's address, and the web renderer's addresses, such as from an App Link, open here.
     */
    public val webBase: String? = null,
    public val messages: Messages = Messages(),
    channel: String = "android",
    languages: () -> List<String> = { LocaleList.getDefault().let { l -> List(l.size()) { l[it].toLanguageTag() } } },
    headers: suspend () -> Map<String, String> = { emptyMap() },
    /** The host's HTTP client, such as one with its own interceptors. Made on the first request if not given. */
    http: OkHttpClient? = null,
    /**
     * The app and its version, sent as `Journey-Client` so the engine records which apps fall
     * behind; [appClient] gives the app's package name and version name.
     */
    client: String? = null,
    /**
     * Keeps the token of the app's session, for an engine whose host issues them, such as a
     * [KeystoreSessionStore]. Null when [headers] prove who the user is, or nothing does.
     */
    sessions: SessionStore? = null,
    /**
     * With [sessions], the journey that signs a person in, such as `J-015`. Someone the engine does
     * not let in is offered it, and then comes back to where they were.
     */
    signIn: String? = null,
) {
    /** The last step of each instance this renderer showed, so opening one again shows it at once. */
    public val cache: StepCache = StepCache()

    public val client: EngineClient = EngineClient(
        EngineConfiguration(engine, channel, languages, registry.components, headers, client, webBase, sessions, signIn),
        http,
    )

    /**
     * Signs the person out, and forgets their token and the steps they saw, also when the engine
     * cannot be reached, which then throws. Show no journey of theirs after it.
     */
    public suspend fun signOut() {
        cache.clear()
        this.client.signOut()
    }
}

/** The app's package name and version name, such as `com.example.atlas/1.4.0`, for `Journey-Client`. */
public fun appClient(context: Context): String {
    val info = context.packageManager.getPackageInfo(context.packageName, 0)
    return "${context.packageName}/${info.versionName ?: "unknown"}"
}

/** Starts an instance of a journey, with an optional initial context, and shows it. */
@Composable
public fun Journey(
    renderer: JourneyRenderer,
    start: String,
    context: JsonElement? = null,
    modifier: Modifier = Modifier,
    options: JourneyOptions = JourneyOptions(),
) {
    val model = remember(renderer, start, context) { JourneyModel(renderer.client, renderer.messages, renderer.cache) }
    LaunchedEffect(model) { if (model.state.value.step == null) model.start(start, context) }
    Journey(renderer, model, modifier, options)
}

/** Shows an instance by its URL or path, such as one from an App Link or one [JourneyOptions.onInstance] gave. */
@Composable
public fun Journey(renderer: JourneyRenderer, instance: String, modifier: Modifier = Modifier, options: JourneyOptions = JourneyOptions()) {
    val model = remember(renderer, instance) { JourneyModel(renderer.client, renderer.messages, renderer.cache) }
    LaunchedEffect(model) { if (model.state.value.step == null) model.open(instance) }
    Journey(renderer, model, modifier, options)
}

/**
 * How a journey sits in the host's screens. The defaults suit a journey that has a screen of its
 * own; a journey in a sheet or in part of a screen changes some of them.
 */
public data class JourneyOptions(
    /**
     * Whether the journey scrolls itself and fills the space it is given. Turn it off to place the
     * journey inside a screen that scrolls, where it then takes the height of its step.
     */
    val scrolls: Boolean = true,
    /**
     * Whether the system back fires the step's `back` action when it has one. Turn it off where back
     * should leave the host's screen at once, and fire `back` from the host's own button with
     * [JourneyModel.back].
     */
    val handlesBack: Boolean = true,
    /**
     * Called with the instance's path once it is known, and again if it changes, so the host can
     * open the same instance later, such as after a sheet is closed half-way.
     */
    val onInstance: (String) -> Unit = {},
    /** Called with the outcome once the journey has ended, such as `sent`, so the host can move on. */
    val onFinish: (String) -> Unit = {},
)

/**
 * One journey: its current step, drawn with the host's components, and the notices around it. It
 * shows one step at a time and replaces it with the next; the engine owns where back leads. The
 * system back fires the step's `back` action when it has one, and otherwise leaves to the host.
 */
@Composable
public fun Journey(renderer: JourneyRenderer, model: JourneyModel, modifier: Modifier = Modifier, options: JourneyOptions = JourneyOptions()) {
    val state by model.state.collectAsState()
    val scope = rememberCoroutineScope()
    val headingFocus = remember { FocusRequester() }
    val step = state.step

    BackHandler(enabled = options.handlesBack && state.offers("back")) { scope.launch { model.back() } }

    // Tells the host the instance, and that the journey has ended. A preview has no instance to tell,
    // and the sign-in journey is only on the way to the one the host asked for.
    val told = !model.isPreview && !state.signingIn
    val onInstance by rememberUpdatedState(options.onInstance)
    val onFinish by rememberUpdatedState(options.onFinish)
    LaunchedEffect(step?.href, told) { step?.href?.takeIf { it.isNotEmpty() && told }?.let { onInstance(it) } }
    LaunchedEffect(step?.href, step?.outcome, told) { step?.outcome?.takeIf { told }?.let { onFinish(it) } }

    // Follows the instance while the app is in the foreground, and not once the journey has ended.
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(step?.href, step?.finished) {
        if (step != null && !step.finished) lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { model.follow() }
    }

    // When the network comes back after being lost, fetch the step, so actions work again at once.
    val context = LocalContext.current
    DisposableEffect(model) {
        val connectivity = if (model.isPreview) null else context.getSystemService(ConnectivityManager::class.java)
        val lost = AtomicBoolean(false)
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onLost(network: Network) = lost.set(true)
            override fun onAvailable(network: Network) {
                if (lost.getAndSet(false)) scope.launch { model.sync() }
            }
        }
        val registered = connectivity != null && runCatching { connectivity.registerDefaultNetworkCallback(callback) }.isSuccess
        onDispose {
            if (registered) {
                try {
                    connectivity.unregisterNetworkCallback(callback)
                } catch (_: RuntimeException) {
                    // Already unregistered: nothing to do.
                }
            }
        }
    }

    // A new step takes focus on its heading, so TalkBack announces it.
    LaunchedEffect(state.stepIdentity) {
        // A step whose component has no heading has nothing to focus, which is not an error.
        if (state.stepIdentity > 0) runCatching { headingFocus.requestFocus() }.onFailure { }
    }

    Box(modifier) {
        when {
            step != null -> key(state.stepIdentity) {
                Column(
                    (if (options.scrolls) Modifier.fillMaxSize().verticalScroll(rememberScrollState()) else Modifier.fillMaxWidth()).padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    state.notice?.let { NoticeBanner(it) }
                    StepContent(renderer, model, step, RenderScopeFactory(model, state, renderer.registry, scope, headingFocus))
                }
            }
            state.failure != null -> Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                NoticeBanner(state.failure!!)
                if (state.signInOffered) {
                    Button(onClick = { scope.launch { model.signIn() } }, enabled = !state.busy) { Text(model.text(Messages.Key.SignIn)) }
                }
            }
            else -> Loading(options.scrolls)
        }
    }
}

private class RenderScopeFactory(
    val model: JourneyModel,
    val state: journeyatlas.renderer.JourneyState,
    val registry: ComponentRegistry,
    val scope: kotlinx.coroutines.CoroutineScope,
    val headingFocus: FocusRequester,
) {
    fun of(node: journeyatlas.renderer.ViewNode) = RenderScope(node, model, state, registry, scope, headingFocus)
}

@Composable
private fun StepContent(renderer: JourneyRenderer, model: JourneyModel, step: Step, scopes: RenderScopeFactory) {
    // The engine sends a fallback when the app lacks a component the step needs; the app's own check
    // stays, for a step drawn for components that did not match, such as from a cache.
    val view = step.view
    if (step.fallback == null && view != null && renderer.registry.unsupported(view).isEmpty()) {
        scopes.of(view).Render(view)
    } else if (step.fallback != null || view != null) {
        val uri = LocalUriHandler.current
        val context = LocalContext.current
        val store = remember(context) { googlePlayPage(context) }
        val web = renderer.webBase?.let { base -> runCatching { base.toHttpUrl() }.getOrNull()?.let { base.trimEnd('/') + step.address } }
        UnsupportedStep(
            model.text(Messages.Key.Unsupported),
            update = store?.let { model.text(Messages.Key.UpdateApp) to { uri.openUri(it) } },
            browser = web?.let { model.text(Messages.Key.ContinueInBrowser) to { uri.openUri(it) } },
        )
    }
}

// The app's page in Google Play, when Google Play installed it.
private fun googlePlayPage(context: Context): String? {
    val installer = runCatching {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            context.packageManager.getInstallSourceInfo(context.packageName).installingPackageName
        } else {
            @Suppress("DEPRECATION")
            context.packageManager.getInstallerPackageName(context.packageName)
        }
    }.getOrNull()
    return Step.googlePlayPage(context.packageName, installer)
}

/** The renderer's notice above a step, such as after a refused event. TalkBack reads it at once. */
@Composable
internal fun NoticeBanner(notice: Notice) {
    val colors = MaterialTheme.colorScheme
    val (background, foreground) = when (notice.tone) {
        Notice.Tone.Critical -> colors.errorContainer to colors.onErrorContainer
        Notice.Tone.Warning -> colors.tertiaryContainer to colors.onTertiaryContainer
        Notice.Tone.Info -> colors.secondaryContainer to colors.onSecondaryContainer
    }
    Surface(color = background, contentColor = foreground, shape = MaterialTheme.shapes.medium, modifier = Modifier.fillMaxWidth()) {
        Text(
            notice.text,
            Modifier.padding(16.dp).semantics {
                liveRegion = if (notice.tone == Notice.Tone.Info) LiveRegionMode.Polite else LiveRegionMode.Assertive
            },
        )
    }
}

/**
 * In place of a step with a component the app cannot draw: it says so, and offers the app's page in
 * Google Play and the web. Its actions are left out, so no one sends an event from a step they
 * cannot see.
 */
@Composable
internal fun UnsupportedStep(text: String, update: Pair<String, () -> Unit>?, browser: Pair<String, () -> Unit>?) {
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(text, style = MaterialTheme.typography.titleMedium, modifier = Modifier.semantics { heading() })
        update?.let { (label, open) -> Button(onClick = open) { Text(label) } }
        browser?.let { (label, open) ->
            if (update == null) Button(onClick = open) { Text(label) } else OutlinedButton(onClick = open) { Text(label) }
        }
    }
}

/** A progress indicator, after a short wait, so a fast answer shows no flash. */
@Composable
private fun Loading(fills: Boolean) {
    var shown by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        delay(400)
        shown = true
    }
    if (shown) {
        Box(if (fills) Modifier.fillMaxSize() else Modifier.fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) {
            CircularProgressIndicator()
        }
    }
}
