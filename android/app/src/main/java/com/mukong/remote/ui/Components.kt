package com.mukong.remote.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Fill
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.withTimeoutOrNull

enum class Glyph { REWIND, FORWARD, PREV, NEXT, PLAY, PAUSE }

/** 自绘的粗线条图标，尺寸随按钮缩放，保证远距离和盲操时轮廓清晰。 */
@Composable
fun GlyphIcon(glyph: Glyph, size: Dp, color: Color, modifier: Modifier = Modifier) {
    Canvas(modifier.size(size)) {
        val w = this.size.width
        val h = this.size.height
        val stroke = Stroke(width = w * 0.105f, join = StrokeJoin.Round, cap = StrokeCap.Round)
        fun tri(points: List<Float>) {
            val path = Path().apply {
                moveTo(points[0] * w, points[1] * h)
                lineTo(points[2] * w, points[3] * h)
                lineTo(points[4] * w, points[5] * h)
                close()
            }
            drawPath(path, color, style = Fill)
            drawPath(path, color, style = stroke)
        }
        fun bar(left: Float, right: Float, top: Float = 0.17f, bottom: Float = 0.83f) {
            drawRoundRect(
                color = color,
                topLeft = Offset(left * w, top * h),
                size = Size((right - left) * w, (bottom - top) * h),
                cornerRadius = CornerRadius((right - left) * w * 0.45f, (right - left) * w * 0.45f)
            )
        }
        when (glyph) {
            Glyph.REWIND -> {
                tri(listOf(0.47f, 0.19f, 0.10f, 0.50f, 0.47f, 0.81f))
                tri(listOf(0.88f, 0.19f, 0.51f, 0.50f, 0.88f, 0.81f))
            }
            Glyph.FORWARD -> {
                tri(listOf(0.53f, 0.19f, 0.90f, 0.50f, 0.53f, 0.81f))
                tri(listOf(0.12f, 0.19f, 0.49f, 0.50f, 0.12f, 0.81f))
            }
            Glyph.PREV -> {
                bar(0.08f, 0.21f)
                tri(listOf(0.90f, 0.19f, 0.36f, 0.50f, 0.90f, 0.81f))
            }
            Glyph.NEXT -> {
                bar(0.79f, 0.92f)
                tri(listOf(0.10f, 0.19f, 0.64f, 0.50f, 0.10f, 0.81f))
            }
            Glyph.PLAY -> tri(listOf(0.29f, 0.13f, 0.91f, 0.50f, 0.29f, 0.87f))
            Glyph.PAUSE -> {
                bar(0.23f, 0.42f, 0.15f, 0.85f)
                bar(0.58f, 0.77f, 0.15f, 0.85f)
            }
        }
    }
}

/** 语音开关的小喇叭图标。 */
@Composable
fun SpeakerGlyph(on: Boolean, size: Dp, color: Color, modifier: Modifier = Modifier) {
    Canvas(modifier.size(size)) {
        val w = this.size.width
        val h = this.size.height
        val body = Path().apply {
            moveTo(0.10f * w, 0.38f * h)
            lineTo(0.26f * w, 0.38f * h)
            lineTo(0.48f * w, 0.20f * h)
            lineTo(0.48f * w, 0.80f * h)
            lineTo(0.26f * w, 0.62f * h)
            lineTo(0.10f * w, 0.62f * h)
            close()
        }
        drawPath(body, color, style = Fill)
        val stroke = Stroke(width = w * 0.09f, cap = StrokeCap.Round, join = StrokeJoin.Round)
        if (on) {
            drawArc(
                color = color,
                startAngle = -48f,
                sweepAngle = 96f,
                useCenter = false,
                topLeft = Offset(0.40f * w, 0.28f * h),
                size = Size(0.36f * w, 0.44f * h),
                style = stroke
            )
            drawArc(
                color = color,
                startAngle = -48f,
                sweepAngle = 96f,
                useCenter = false,
                topLeft = Offset(0.38f * w, 0.12f * h),
                size = Size(0.55f * w, 0.76f * h),
                style = stroke
            )
        } else {
            drawLine(color, Offset(0.60f * w, 0.34f * h), Offset(0.88f * w, 0.66f * h), strokeWidth = w * 0.09f, cap = StrokeCap.Round)
            drawLine(color, Offset(0.88f * w, 0.34f * h), Offset(0.60f * w, 0.66f * h), strokeWidth = w * 0.09f, cap = StrokeCap.Round)
        }
    }
}

@Composable
fun MonitorGlyph(size: Dp, color: Color, modifier: Modifier = Modifier) {
    Canvas(modifier.size(size)) {
        val w = this.size.width
        val h = this.size.height
        val stroke = Stroke(width = w * 0.085f, cap = StrokeCap.Round, join = StrokeJoin.Round)
        drawRoundRect(
            color = color,
            topLeft = Offset(0.10f * w, 0.14f * h),
            size = Size(0.80f * w, 0.56f * h),
            cornerRadius = CornerRadius(0.12f * w, 0.12f * w),
            style = stroke
        )
        drawLine(color, Offset(0.50f * w, 0.70f * h), Offset(0.50f * w, 0.86f * h), strokeWidth = w * 0.085f, cap = StrokeCap.Round)
        drawLine(color, Offset(0.31f * w, 0.86f * h), Offset(0.69f * w, 0.86f * h), strokeWidth = w * 0.085f, cap = StrokeCap.Round)
    }
}

@Composable
fun ChevronGlyph(directionRight: Boolean, size: Dp, color: Color, modifier: Modifier = Modifier) {
    Canvas(modifier.size(size)) {
        val w = this.size.width
        val h = this.size.height
        val stroke = Stroke(width = w * 0.13f, cap = StrokeCap.Round, join = StrokeJoin.Round)
        val path = Path().apply {
            if (directionRight) {
                moveTo(0.34f * w, 0.18f * h)
                lineTo(0.66f * w, 0.50f * h)
                lineTo(0.34f * w, 0.82f * h)
            } else {
                moveTo(0.66f * w, 0.18f * h)
                lineTo(0.34f * w, 0.50f * h)
                lineTo(0.66f * w, 0.82f * h)
            }
        }
        drawPath(path, color, style = stroke)
    }
}

@Composable
fun RefreshGlyph(size: Dp, color: Color, modifier: Modifier = Modifier) {
    Canvas(modifier.size(size)) {
        val w = this.size.width
        val h = this.size.height
        val stroke = Stroke(width = w * 0.11f, cap = StrokeCap.Round, join = StrokeJoin.Round)
        drawArc(
            color = color,
            startAngle = -50f,
            sweepAngle = 290f,
            useCenter = false,
            topLeft = Offset(0.16f * w, 0.16f * h),
            size = Size(0.68f * w, 0.68f * h),
            style = stroke
        )
        val head = Path().apply {
            moveTo(0.68f * w, 0.08f * h)
            lineTo(0.86f * w, 0.24f * h)
            lineTo(0.62f * w, 0.32f * h)
        }
        drawPath(head, color, style = stroke)
    }
}

/** 触控手势：按下即触发主操作；若提供 onHold，按住超过 holdDelayMs 后按节奏连发。 */
private fun Modifier.remotePressGesture(
    enabled: Boolean,
    onClick: () -> Unit,
    onHold: ((Int) -> Unit)?,
    holdDelayMs: Long,
    holdIntervalMs: (Int) -> Long,
    onPressedChange: (Boolean) -> Unit
): Modifier {
    if (!enabled) return this
    return pointerInput(enabled, holdDelayMs) {
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false)
            down.consume()
            onPressedChange(true)
            try {
                onClick()
                val holdAction = onHold
                if (holdAction == null) {
                    while (true) {
                        val event = awaitPointerEvent()
                        val change = event.changes.firstOrNull { it.id == down.id } ?: break
                        if (!change.pressed) {
                            change.consume()
                            break
                        }
                        change.consume()
                    }
                } else {
                    val releasedEarly = withTimeoutOrNull(holdDelayMs) {
                        while (true) {
                            val event = awaitPointerEvent()
                            val change = event.changes.firstOrNull { it.id == down.id } ?: return@withTimeoutOrNull true
                            if (!change.pressed) {
                                change.consume()
                                return@withTimeoutOrNull true
                            }
                            change.consume()
                        }
                        @Suppress("UNREACHABLE_CODE")
                        true
                    }
                    if (releasedEarly == null) {
                        var index = 0
                        while (true) {
                            holdAction(index)
                            val released = withTimeoutOrNull(holdIntervalMs(index).coerceAtLeast(40L)) {
                                while (true) {
                                    val event = awaitPointerEvent()
                                    val change = event.changes.firstOrNull { it.id == down.id } ?: return@withTimeoutOrNull true
                                    if (!change.pressed) {
                                        change.consume()
                                        return@withTimeoutOrNull true
                                    }
                                    change.consume()
                                }
                                @Suppress("UNREACHABLE_CODE")
                                true
                            }
                            index++
                            if (released != null) break
                        }
                    }
                }
            } finally {
                onPressedChange(false)
            }
        }
    }
}

/**
 * 巨型操作按钮：快退 / 快进 / 上一集 / 下一集。
 * 占满父容器，由外层用 weight 决定面积。
 */
@Composable
fun ActionButton(
    glyph: Glyph,
    title: String,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    contentDescription: String,
    topColor: Color,
    bottomColor: Color,
    foreground: Color,
    glyphSize: Dp,
    titleSize: TextUnit,
    subtitleSize: TextUnit = 19.sp,
    horizontal: Boolean = false,
    shape: RoundedCornerShape = RoundedCornerShape(26.dp),
    borderColor: Color = Color.White.copy(alpha = 0.07f),
    onClick: () -> Unit,
    onHold: ((Int) -> Unit)? = null,
    holdDelayMs: Long = 380L,
    holdIntervalMs: (Int) -> Long = { index -> when { index < 4 -> 180L; index < 8 -> 140L; else -> 110L } }
) {
    var pressed by remember { mutableStateOf(false) }
    val click by rememberUpdatedState(onClick)
    val hold by rememberUpdatedState(onHold)
    val desc by rememberUpdatedState(contentDescription)
    val pressColor = Color.White.copy(alpha = 0.10f)
    val top = if (pressed) lerpColor(topColor, pressColor, 0.55f) else topColor
    val bottom = if (pressed) lerpColor(bottomColor, pressColor, 0.45f) else bottomColor

    Box(
        modifier = modifier
            .graphicsLayer {
                val s = if (pressed) 0.972f else 1f
                scaleX = s
                scaleY = s
            }
            .background(Brush.verticalGradient(listOf(top, bottom)), shape)
            .border(
                width = if (pressed) 2.dp else 1.dp,
                color = if (pressed) foreground.copy(alpha = 0.72f) else borderColor,
                shape = shape
            )
            .remotePressGesture(
                enabled = true,
                onClick = { click() },
                onHold = if (onHold != null) ({ index -> hold?.invoke(index) }) else null,
                holdDelayMs = holdDelayMs,
                holdIntervalMs = holdIntervalMs,
                onPressedChange = { pressed = it }
            )
            .semantics {
                role = Role.Button
                this.contentDescription = desc
                onClick {
                    click()
                    true
                }
            },
        contentAlignment = Alignment.Center
    ) {
        if (horizontal) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.Center
            ) {
                GlyphIcon(glyph = glyph, size = glyphSize, color = foreground)
                Spacer(Modifier.width(14.dp))
                Text(
                    text = title,
                    color = foreground,
                    fontSize = titleSize,
                    fontWeight = FontWeight.ExtraBold,
                    letterSpacing = 0.04.em,
                    maxLines = 1,
                    textAlign = TextAlign.Center
                )
            }
        } else {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
                modifier = Modifier.padding(horizontal = 8.dp)
            ) {
                GlyphIcon(glyph = glyph, size = glyphSize, color = foreground)
                Spacer(Modifier.height(4.dp))
                Text(
                    text = title,
                    color = foreground,
                    fontSize = titleSize,
                    fontWeight = FontWeight.ExtraBold,
                    letterSpacing = 0.05.em,
                    maxLines = 1,
                    lineHeight = titleSize * 1.05f
                )
                if (subtitle != null) {
                    Spacer(Modifier.height(1.dp))
                    Text(
                        text = subtitle,
                        color = foreground.copy(alpha = 0.74f),
                        fontSize = subtitleSize,
                        fontWeight = FontWeight.Bold,
                        letterSpacing = 0.06.em,
                        maxLines = 1,
                        lineHeight = subtitleSize * 1.1f
                    )
                }
            }
        }
    }
}

/** 中央播放/暂停键：反色奶油白底，与两侧的彩色区域形成强烈区分。 */
@Composable
fun PlayPauseButton(
    paused: Boolean?,
    modifier: Modifier = Modifier,
    glyphSize: Dp,
    titleSize: TextUnit,
    onClick: () -> Unit
) {
    val showingPause = paused == false
    val title = when (paused) {
        true -> "播放"
        false -> "暂停"
        null -> "播放/暂停"
    }
    val desc = when (paused) {
        true -> "播放"
        false -> "暂停"
        null -> "播放或暂停，当前状态未知"
    }
    var pressed by remember { mutableStateOf(false) }
    val click by rememberUpdatedState(onClick)
    val shape = RoundedCornerShape(30.dp)
    val top = if (pressed) Color.White else P.Paper
    val bottom = if (pressed) P.Paper else P.PaperBottom

    Box(
        modifier = modifier
            .graphicsLayer {
                val s = if (pressed) 0.965f else 1f
                scaleX = s
                scaleY = s
            }
            .background(Brush.verticalGradient(listOf(top, bottom)), shape)
            .border(
                width = if (pressed) 2.dp else 1.dp,
                color = if (pressed) P.Ink.copy(alpha = 0.55f) else Color.White.copy(alpha = 0.55f),
                shape = shape
            )
            .remotePressGesture(
                enabled = true,
                onClick = { click() },
                onHold = null,
                holdDelayMs = 400L,
                holdIntervalMs = { 200L },
                onPressedChange = { pressed = it }
            )
            .semantics {
                role = Role.Button
                contentDescription = desc
                onClick {
                    click()
                    true
                }
            },
        contentAlignment = Alignment.Center
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center
        ) {
            GlyphIcon(
                glyph = if (showingPause) Glyph.PAUSE else Glyph.PLAY,
                size = glyphSize,
                color = P.Ink
            )
            Spacer(Modifier.height(5.dp))
            Text(
                text = title,
                color = P.Ink,
                fontSize = if (paused == null) titleSize * 0.82f else titleSize,
                fontWeight = FontWeight.ExtraBold,
                letterSpacing = 0.08.em,
                maxLines = 1
            )
        }
    }
}

internal fun lerpColor(a: Color, b: Color, t: Float): Color {
    val k = t.coerceIn(0f, 1f)
    return Color(
        red = a.red + (b.red - a.red) * k,
        green = a.green + (b.green - a.green) * k,
        blue = a.blue + (b.blue - a.blue) * k,
        alpha = a.alpha + (b.alpha - a.alpha) * k
    )
}
