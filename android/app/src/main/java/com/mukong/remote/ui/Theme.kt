package com.mukong.remote.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

/** 幕控深色配色：高对比、OLED 友好，每个动作区域有独立的色相便于形成肌肉记忆。 */
object P {
    val Bg = Color(0xFF07080C)
    val BgElevated = Color(0xFF0E121B)
    val Card = Color(0xFF10141E)
    val CardBorder = Color(0xFF1D2332)
    val TextPrimary = Color(0xFFF5F2EA)
    val TextSecondary = Color(0xFFA6AFC2)
    val TextMuted = Color(0xFF7D879C)

    val Teal = Color(0xFF62E5FF)
    val TealBright = Color(0xFF9AF2FF)
    val RewindTop = Color(0xFF143744)
    val RewindBottom = Color(0xFF0B2029)
    val RewindFg = Color(0xFF8FEDFF)

    val Amber = Color(0xFFFFB454)
    val AmberBright = Color(0xFFFFD58F)
    val ForwardTop = Color(0xFF3E2A0F)
    val ForwardBottom = Color(0xFF261807)
    val ForwardFg = Color(0xFFFFD18B)

    val Violet = Color(0xFFB7A4FF)
    val NeutralTop = Color(0xFF21263C)
    val NeutralBottom = Color(0xFF161A2A)
    val NeutralFg = Color(0xFFE2E6FF)

    val Paper = Color(0xFFF7F2E6)
    val PaperBottom = Color(0xFFE9E1CF)
    val Ink = Color(0xFF0A0C12)

    val Green = Color(0xFF56E6A0)
    val GreenMark = Color(0xFF14382A)
    val Danger = Color(0xFFFF6F6F)
    val DangerDim = Color(0xFF3A1719)
    val TimelineBg = Color(0xFF0F131C)
    val TimelineCard = Color(0xFF121722)
    val TimelineTrack = Color(0xFF2A3145)
}

@Composable
fun MuKongTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = darkColorScheme(
            primary = P.Amber,
            onPrimary = P.Ink,
            secondary = P.Teal,
            onSecondary = P.Ink,
            background = P.Bg,
            onBackground = P.TextPrimary,
            surface = P.Card,
            onSurface = P.TextPrimary,
            surfaceVariant = P.Card,
            onSurfaceVariant = P.TextSecondary,
            error = P.Danger,
            onError = Color.Black
        ),
        content = content
    )
}
