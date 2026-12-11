package journeyatlas.designsystem

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import journeyatlas.designsystem.generated.AtlasTokens
import journeyatlas.designsystem.generated.ColorToken
import journeyatlas.designsystem.generated.NoticeProps

/** The token's colour in the system's light or dark theme. */
@Composable
@ReadOnlyComposable
public fun ColorToken.color(dark: Boolean = isSystemInDarkTheme()): Color = Color(if (dark) this.dark else light)

/**
 * The design system's theme: Material 3 with the tokens' colours, light or dark as the system is.
 * Put it around a journey, or around the whole app.
 */
@Composable
public fun AtlasTheme(content: @Composable () -> Unit) {
    val dark = isSystemInDarkTheme()
    fun c(token: ColorToken) = Color(if (dark) token.dark else token.light)
    val t = AtlasTokens
    val scheme = (if (dark) darkColorScheme() else lightColorScheme()).copy(
        primary = c(t.colorAccent),
        onPrimary = c(t.colorOnAccent),
        primaryContainer = c(t.colorAccentSubtle),
        onPrimaryContainer = c(t.colorText),
        secondary = c(t.colorAccent),
        onSecondary = c(t.colorOnAccent),
        secondaryContainer = c(t.colorInfoSubtle),
        onSecondaryContainer = c(t.colorText),
        tertiaryContainer = c(t.colorWarningSubtle),
        onTertiaryContainer = c(t.colorText),
        background = c(t.colorBackground),
        onBackground = c(t.colorText),
        surface = c(t.colorBackground),
        onSurface = c(t.colorText),
        surfaceVariant = c(t.colorSurface),
        onSurfaceVariant = c(t.colorTextMuted),
        surfaceContainerHighest = c(t.colorSurface),
        outline = c(t.colorBorderStrong),
        outlineVariant = c(t.colorBorder),
        error = c(t.colorCritical),
        onError = c(t.colorBackground),
        errorContainer = c(t.colorCriticalSubtle),
        onErrorContainer = c(t.colorText),
    )
    MaterialTheme(colorScheme = scheme) {
        // Text outside a Surface takes the theme's text colour, in dark as in light.
        CompositionLocalProvider(LocalContentColor provides scheme.onBackground, content = content)
    }
}

/** Spacing and sizes from the tokens. */
internal object Space {
    val s1 = AtlasTokens.space1.dp
    val s2 = AtlasTokens.space2.dp
    val s3 = AtlasTokens.space3.dp
    val s4 = AtlasTokens.space4.dp
    val s5 = AtlasTokens.space5.dp
    val s6 = AtlasTokens.space6.dp
    val radius = AtlasTokens.radiusMd.dp
    val radiusLarge = AtlasTokens.radiusLg.dp
    val border = AtlasTokens.borderWidth.dp
    val control = AtlasTokens.controlHeight.dp
}

/** At least the control height, so every control is a comfortable target. */
internal fun Modifier.control(): Modifier = heightIn(min = Space.control)

/** A tone's colours: a subtle background and a strong foreground. */
internal data class ToneColors(val background: Color, val foreground: Color)

@Composable
@ReadOnlyComposable
internal fun NoticeProps.Tone.colors(): ToneColors = when (this) {
    NoticeProps.Tone.Info -> ToneColors(AtlasTokens.colorInfoSubtle.color(), AtlasTokens.colorInfo.color())
    NoticeProps.Tone.Success -> ToneColors(AtlasTokens.colorSuccessSubtle.color(), AtlasTokens.colorSuccess.color())
    NoticeProps.Tone.Warning -> ToneColors(AtlasTokens.colorWarningSubtle.color(), AtlasTokens.colorWarning.color())
    NoticeProps.Tone.Critical -> ToneColors(AtlasTokens.colorCriticalSubtle.color(), AtlasTokens.colorCritical.color())
}

/** Set by a Form whose submit found a required field empty, so its fields say so. */
internal val LocalShowMissing = compositionLocalOf { false }
