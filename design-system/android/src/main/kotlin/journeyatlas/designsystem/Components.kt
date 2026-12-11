package journeyatlas.designsystem

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.common.BitMatrix
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import journeyatlas.designsystem.generated.AtlasTokens
import journeyatlas.designsystem.generated.ButtonProps
import journeyatlas.designsystem.generated.ConfirmationProps
import journeyatlas.designsystem.generated.FormProps
import journeyatlas.designsystem.generated.NoticeProps
import journeyatlas.designsystem.generated.QrCodeProps
import journeyatlas.designsystem.generated.ReviewAndConfirmProps
import journeyatlas.designsystem.generated.SummaryItemProps
import journeyatlas.designsystem.generated.WaitingProps
import journeyatlas.renderer.ValueFormat
import journeyatlas.renderer.ui.RenderScope
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/** A step's heading: large, a heading for TalkBack, and focused when a new step appears. */
@Composable
internal fun StepHeading(text: String, scope: RenderScope, center: Boolean = false) {
    Text(
        text,
        style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.SemiBold),
        textAlign = if (center) TextAlign.Center else null,
        modifier = scope.headingModifier.fillMaxWidth(),
    )
}

/** Button 1: fires one journey action. Left out when the engine does not offer it. */
@Composable
internal fun AtlasButton(props: ButtonProps, scope: RenderScope) {
    if (scope.offers(props.action)) ActionButton(props.label, props.variant ?: ButtonProps.Variant.Secondary) { scope.fire(props.action) }
}

/** The design system's button, for Button and for a component's own submit. Secondary unless a journey says otherwise, as on the web. */
@Composable
internal fun ActionButton(label: String, variant: ButtonProps.Variant, onClick: () -> Unit) {
    val shape = RoundedCornerShape(Space.radius)
    val modifier = Modifier.fillMaxWidth().control()
    when (variant) {
        ButtonProps.Variant.Primary -> Button(onClick, modifier, shape = shape) { Text(label, textAlign = TextAlign.Center) }
        ButtonProps.Variant.Secondary -> OutlinedButton(onClick, modifier, shape = shape) { Text(label, textAlign = TextAlign.Center) }
        ButtonProps.Variant.Danger -> Button(
            onClick, modifier, shape = shape,
            colors = ButtonDefaults.buttonColors(MaterialTheme.colorScheme.error, MaterialTheme.colorScheme.onError),
        ) { Text(label, textAlign = TextAlign.Center) }
    }
}

/**
 * Form 3: a step that collects input. Its submit checks the required fields first, then sends
 * every field under it as the event's values, by `bind`. Its other action sends none.
 */
@Composable
internal fun AtlasForm(props: FormProps, scope: RenderScope) {
    var showMissing by remember { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(Space.s5)) {
        Column(verticalArrangement = Arrangement.spacedBy(Space.s2)) {
            StepHeading(props.title, scope)
            props.description?.let { Text(it, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
        // Said at once when a submit finds a required field empty; each field shows its own error.
        if (showMissing) {
            Text(
                AtlasWords.text(AtlasWords.Key.Required, scope.language),
                Modifier.semantics { liveRegion = LiveRegionMode.Assertive },
                color = MaterialTheme.colorScheme.error,
            )
        }
        CompositionLocalProvider(LocalShowMissing provides showMissing) {
            Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) { scope.Children() }
        }
        Column(verticalArrangement = Arrangement.spacedBy(Space.s3)) {
            val submit = props.submit.props
            if (scope.offers(submit.action)) {
                ActionButton(submit.label, submit.variant ?: ButtonProps.Variant.Secondary) {
                    val missing = scope.node.allNodes
                        .filter { (it.props["required"] as? JsonPrimitive)?.contentOrNull == "true" }
                        .mapNotNull { it.bind }
                        .filter { isEmpty(scope.value(it)) }
                    if (missing.isEmpty()) {
                        showMissing = false
                        scope.fire(submit.action, scope.values)
                    } else {
                        showMissing = true
                    }
                }
            }
            scope.RenderProp("secondaryAction")
        }
    }
}

/** ReviewAndConfirm 2: a summary to check, the committing action, and a way back. */
@Composable
internal fun AtlasReviewAndConfirm(props: ReviewAndConfirmProps, scope: RenderScope) {
    Column(verticalArrangement = Arrangement.spacedBy(Space.s5)) {
        Column(verticalArrangement = Arrangement.spacedBy(Space.s2)) {
            StepHeading(props.title, scope)
            props.description?.let { Text(it, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
        scope.Children()
        Column(verticalArrangement = Arrangement.spacedBy(Space.s3)) {
            scope.RenderProp("primaryAction")
            scope.RenderProp("secondaryAction")
        }
    }
}

/** Confirmation 1: the end of a journey that succeeded. Its message reads as the heading. */
@Composable
internal fun AtlasConfirmation(props: ConfirmationProps, scope: RenderScope) {
    val success = AtlasTokens.colorSuccess.color()
    Column(
        Modifier.fillMaxWidth().padding(vertical = Space.s6),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(Space.s5),
    ) {
        Box(Modifier.size(56.dp).background(success, RoundedCornerShape(50)), contentAlignment = Alignment.Center) {
            Text("✓", color = AtlasTokens.colorBackground.color(), style = MaterialTheme.typography.headlineMedium)
        }
        StepHeading(props.message, scope, center = true)
        scope.RenderProp("action")
    }
}

/**
 * Waiting 1: waits for something outside the journey. While it is on screen and the app is
 * started, it fires its action on its own every `interval` seconds; an answer with the same step
 * updates it in place, so the timer stays and TalkBack reads the new message.
 */
@Composable
internal fun AtlasWaiting(props: WaitingProps, scope: RenderScope) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(props.action, props.interval) {
        val seconds = props.interval?.takeIf { it.isFinite() && it > 0 } ?: 2.0
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                delay(seconds.seconds)
                scope.fire(props.action, auto = true)
            }
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(Space.s5)) {
        StepHeading(props.title, scope)
        Row(horizontalArrangement = Arrangement.spacedBy(Space.s3), verticalAlignment = Alignment.CenterVertically) {
            CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
            Text(props.message, Modifier.semantics { liveRegion = LiveRegionMode.Polite })
        }
        Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) { scope.Children() }
        scope.RenderProp("cancel")
    }
}

/** Notice 1: a message with a tone, inline or as a whole step, with an optional action. */
@Composable
internal fun AtlasNotice(props: NoticeProps, scope: RenderScope) {
    val tone = props.tone.colors()
    val shape = RoundedCornerShape(Space.radius)
    Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min).background(tone.background, shape)) {
        Box(Modifier.width(4.dp).fillMaxHeight().background(tone.foreground, RoundedCornerShape(topStart = Space.radius, bottomStart = Space.radius)))
        Column(Modifier.padding(Space.s4), verticalArrangement = Arrangement.spacedBy(Space.s3)) {
            Text(props.message)
            scope.RenderProp("action")
        }
    }
}

/**
 * QrCode 1: a QR code for another device to scan. Its value is a context path, so the code changes
 * when a waiting step is updated in place. Drawn with ZXing, one square per module.
 */
@Composable
internal fun AtlasQrCode(props: QrCodeProps, scope: RenderScope) {
    val value = (scope.valueAt(props.value) as? JsonPrimitive)?.contentOrNull.orEmpty()
    val matrix = remember(value) { qrMatrix(value) }
    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        Box(
            Modifier
                .background(Color.White, RoundedCornerShape(Space.radius))
                .border(Space.border, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(Space.radius))
                .padding(Space.s3)
                .semantics {
                    contentDescription = props.label
                    role = Role.Image
                },
        ) {
            Canvas(Modifier.size(220.dp)) {
                if (matrix == null) return@Canvas
                val cell = size.width / matrix.width
                for (y in 0 until matrix.height) for (x in 0 until matrix.width) {
                    if (matrix[x, y]) drawRect(Color.Black, Offset(x * cell, y * cell), Size(cell + 0.5f, cell + 0.5f))
                }
            }
        }
    }
}

internal fun qrMatrix(value: String): BitMatrix? {
    if (value.isEmpty()) return null
    val hints = mapOf(EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.M, EncodeHintType.MARGIN to 0)
    return runCatching { QRCodeWriter().encode(value, BarcodeFormat.QR_CODE, 0, 0, hints) }.getOrNull()
}

/** SummaryList 2: label and value pairs, each a SummaryItem, as one bordered group. */
@Composable
internal fun AtlasSummaryList(scope: RenderScope) {
    val shape = RoundedCornerShape(Space.radiusLarge)
    Column(
        Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surfaceVariant, shape)
            .border(Space.border, MaterialTheme.colorScheme.outlineVariant, shape)
            .padding(horizontal = Space.s4),
    ) {
        scope.node.children.forEachIndexed { index, child ->
            if (index > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            scope.Render(child)
        }
    }
}

/** SummaryItem 1: one label and its value from the context, formatted for the step's language. */
@Composable
internal fun AtlasSummaryItem(props: SummaryItemProps, scope: RenderScope) {
    val value = scope.formatted(props.value, ValueFormat.of(props.format?.name), props.currency)
    Row(
        Modifier.fillMaxWidth().padding(vertical = Space.s3).semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(Space.s4),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(props.label, Modifier.weight(1f), color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(value, Modifier.weight(1f), fontWeight = FontWeight.Medium, textAlign = TextAlign.End)
        props.action?.props?.let { action ->
            if (scope.offers(action.action)) TextButton({ scope.fire(action.action) }, Modifier.control()) { Text(action.label) }
        }
    }
}
