package dev.dsh.remote.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val LightScheme = lightColorScheme(
    primary = Color(0xFF0369A1),
    onPrimary = Color.White,
    primaryContainer = Color(0xFFD6ECFB),
    onPrimaryContainer = Color(0xFF06263A),
    secondary = Color(0xFF3F6212),
    onSecondary = Color.White,
    secondaryContainer = Color(0xFFE5F4D0),
    onSecondaryContainer = Color(0xFF1B2A08),
    tertiary = Color(0xFF7C3AED),
    tertiaryContainer = Color(0xFFEDE4FF),
    onTertiaryContainer = Color(0xFF24103F),
    background = Color(0xFFF6F8FA),
    onBackground = Color(0xFF171C22),
    surface = Color(0xFFFFFFFF),
    onSurface = Color(0xFF171C22),
    surfaceVariant = Color(0xFFE6EAF0),
    onSurfaceVariant = Color(0xFF46515E),
    outline = Color(0xFF75808D),
    error = Color(0xFFB3261E),
    onError = Color.White,
    errorContainer = Color(0xFFF9DEDC),
    onErrorContainer = Color(0xFF410E0B),
)

private val DarkScheme = darkColorScheme(
    primary = Color(0xFF7DD3FC),
    onPrimary = Color(0xFF04263B),
    primaryContainer = Color(0xFF0B3A54),
    onPrimaryContainer = Color(0xFFD6ECFB),
    secondary = Color(0xFFB8D98C),
    onSecondary = Color(0xFF1B2A08),
    secondaryContainer = Color(0xFF2C3D14),
    onSecondaryContainer = Color(0xFFE5F4D0),
    tertiary = Color(0xFFC9B4FA),
    tertiaryContainer = Color(0xFF392762),
    onTertiaryContainer = Color(0xFFEDE4FF),
    background = Color(0xFF0E1216),
    onBackground = Color(0xFFE3E8EE),
    surface = Color(0xFF151A20),
    onSurface = Color(0xFFE3E8EE),
    surfaceVariant = Color(0xFF27313B),
    onSurfaceVariant = Color(0xFFB6C1CC),
    outline = Color(0xFF7E8A96),
    error = Color(0xFFF2B8B5),
    onError = Color(0xFF601410),
    errorContainer = Color(0xFF8C1D18),
    onErrorContainer = Color(0xFFF9DEDC),
)

@Composable
fun DshTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit,
) {
    MaterialTheme(
        colorScheme = if (darkTheme) DarkScheme else LightScheme,
        content = content,
    )
}
