package com.mukong.remote.ui

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties

/** 搜索 / 连接中的雷达脉冲动画。 */
@Composable
fun RadarPulse(size: Dp, color: Color, active: Boolean, modifier: Modifier = Modifier) {
    val transition = rememberInfiniteTransition(label = "radar")
    val t by transition.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(durationMillis = 1700, easing = LinearEasing), RepeatMode.Restart),
        label = "radarT"
    )
    Canvas(modifier.size(size)) {
        val radius = this.size.minDimension / 2f
        val center = Offset(this.size.width / 2f, this.size.height / 2f)
        drawCircle(color.copy(alpha = 0.12f), radius = radius, center = center)
        if (active) {
            for (i in 0 until 2) {
                val p = (t + i * 0.5f) % 1f
                drawCircle(
                    color = color.copy(alpha = (1f - p) * 0.62f),
                    radius = radius * (0.24f + 0.76f * p),
                    center = center,
                    style = Stroke(width = 2.dp.toPx())
                )
            }
        }
        drawCircle(color, radius = radius * 0.17f, center = center)
    }
}

/** 阻止下层界面继续接收触摸事件（覆盖层用）。 */
fun Modifier.blockTouches(): Modifier = pointerInput(Unit) {
    awaitPointerEventScope {
        while (true) {
            val event = awaitPointerEvent()
            event.changes.forEach { it.consume() }
        }
    }
}

enum class PillStyle { Primary, Ghost, Danger, Soft }

/** 大字号胶囊按钮：用于弹窗、覆盖层、次要操作，触摸热区 ≥ 40dp 高。 */
@Composable
fun PillButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    style: PillStyle = PillStyle.Primary,
    enabled: Boolean = true,
    height: Dp = 48.dp,
    fontSize: TextUnit = 18.sp,
    minWidth: Dp = 0.dp,
    desc: String? = null,
    icon: (@Composable () -> Unit)? = null
) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val shape = RoundedCornerShape(15.dp)
    val bg: Color
    val fg: Color
    val borderColor: Color
    when (style) {
        PillStyle.Primary -> { bg = P.Amber; fg = P.Ink; borderColor = P.AmberBright.copy(alpha = 0.9f) }
        PillStyle.Ghost -> { bg = P.Card; fg = P.TextPrimary; borderColor = P.CardBorder }
        PillStyle.Danger -> { bg = P.Danger; fg = P.Ink; borderColor = Color(0xFFFFC2C2) }
        PillStyle.Soft -> { bg = P.NeutralTop; fg = P.NeutralFg; borderColor = Color.White.copy(alpha = 0.08f) }
    }
    val active = pressed && enabled
    val bgNow = if (active) lerpColor(bg, Color.White, 0.24f) else bg
    val contentAlpha = if (enabled) 1f else 0.36f
    Row(
        modifier = modifier
            .height(height)
            .widthIn(min = minWidth)
            .graphicsLayer {
                val s = if (active) 0.955f else 1f
                scaleX = s
                scaleY = s
                alpha = contentAlpha
            }
            .clip(shape)
            .background(bgNow, shape)
            .border(1.dp, if (active) fg.copy(alpha = 0.55f) else borderColor, shape)
            .clickable(
                interactionSource = interaction,
                indication = null,
                enabled = enabled,
                role = Role.Button,
                onClick = onClick
            )
            .then(if (desc != null) Modifier.semantics { contentDescription = desc } else Modifier)
            .padding(horizontal = 16.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically
    ) {
        if (icon != null) {
            icon()
            Spacer(Modifier.width(6.dp))
        }
        Text(
            text = text,
            color = fg,
            fontSize = fontSize,
            fontWeight = FontWeight.ExtraBold,
            letterSpacing = 0.04.em,
            maxLines = 1
        )
    }
}

/** 二次确认弹窗（断开连接等防误触操作）。 */
@Composable
fun ConfirmDialog(
    title: String,
    message: String,
    confirmText: String,
    cancelText: String = "取消",
    danger: Boolean = false,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit
) {
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Box(
            modifier = Modifier.fillMaxSize().padding(horizontal = 28.dp),
            contentAlignment = Alignment.Center
        ) {
            Column(
                modifier = Modifier
                    .widthIn(min = 300.dp, max = 460.dp)
                    .fillMaxWidth(0.6f)
                    .background(P.BgElevated, RoundedCornerShape(26.dp))
                    .border(1.dp, P.CardBorder, RoundedCornerShape(26.dp))
                    .padding(horizontal = 22.dp, vertical = 18.dp)
            ) {
                Text(title, color = P.TextPrimary, fontSize = 24.sp, fontWeight = FontWeight.Black)
                Spacer(Modifier.height(8.dp))
                Text(
                    text = message,
                    color = P.TextSecondary,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Medium,
                    lineHeight = 21.sp
                )
                Spacer(Modifier.height(18.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.End),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    PillButton(text = cancelText, onClick = onDismiss, style = PillStyle.Ghost, height = 50.dp, fontSize = 18.sp)
                    PillButton(
                        text = confirmText,
                        onClick = onConfirm,
                        style = if (danger) PillStyle.Danger else PillStyle.Primary,
                        height = 50.dp,
                        fontSize = 18.sp,
                        minWidth = 112.dp
                    )
                }
            }
        }
    }
}
