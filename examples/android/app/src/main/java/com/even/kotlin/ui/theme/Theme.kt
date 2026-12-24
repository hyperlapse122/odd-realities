package com.even.kotlin.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

val Obsidian = Color(0xFF080A0D)
val Panel = Color(0xFF11151B)
val PanelHigh = Color(0xFF181E27)
val PanelBorder = Color(0xFF222A35)
val Mint = Color(0xFF7BF0C7)
val MintDeep = Color(0xFF0E2A23)
val TextPrimary = Color(0xFFF1F4F7)
val TextMuted = Color(0xFF8B96A6)
val Amber = Color(0xFFFFC66D)
val Sky = Color(0xFF7CC4FF)
val Danger = Color(0xFFFF7C7C)

private val EvenColors = darkColorScheme(
    primary = Mint,
    onPrimary = Color(0xFF042019),
    primaryContainer = MintDeep,
    onPrimaryContainer = Mint,
    secondary = Sky,
    onSecondary = Color(0xFF04202F),
    tertiary = Amber,
    onTertiary = Color(0xFF2A1B00),
    background = Obsidian,
    onBackground = TextPrimary,
    surface = Panel,
    onSurface = TextPrimary,
    surfaceVariant = PanelHigh,
    onSurfaceVariant = TextMuted,
    surfaceContainer = Panel,
    surfaceContainerHigh = PanelHigh,
    outline = PanelBorder,
    outlineVariant = Color(0xFF1A2029),
    error = Danger,
    onError = Color(0xFF2C0000)
)

private val EvenTypography = Typography(
    headlineMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 26.sp,
        lineHeight = 32.sp,
        letterSpacing = (-0.4).sp
    ),
    titleLarge = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 20.sp,
        lineHeight = 26.sp
    ),
    titleMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 16.sp,
        lineHeight = 22.sp
    ),
    titleSmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 14.sp,
        lineHeight = 20.sp
    ),
    bodyLarge = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontSize = 15.sp,
        lineHeight = 22.sp
    ),
    bodyMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontSize = 13.sp,
        lineHeight = 19.sp
    ),
    bodySmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontSize = 12.sp,
        lineHeight = 17.sp
    ),
    labelLarge = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 13.sp,
        lineHeight = 18.sp
    ),
    labelMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Medium,
        fontSize = 12.sp,
        lineHeight = 16.sp
    ),
    labelSmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Medium,
        fontSize = 11.sp,
        lineHeight = 14.sp
    )
)

@Composable
fun EvenTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = EvenColors,
        typography = EvenTypography,
        content = content
    )
}
