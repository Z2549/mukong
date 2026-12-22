package com.mukong.remote.ui

import android.os.SystemClock
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import com.mukong.remote.LinkMode
import com.mukong.remote.RemoteViewModel
import com.mukong.remote.UiState
import com.mukong.remote.protocol.MediaState
import com.mukong.remote.protocol.formatSignedSeconds
import com.mukong.remote.protocol.formatTime
import kotlinx.coroutines.delay
import kotlin.math.abs

/** 时间轴未知（键盘模式）时，横向滑满整条轨道对应的相对快进/快退秒数。 */
private const val SCRUB_FULL_SWEEP_SECONDS = 90.0

/** 盲拖时每累计这么多秒就向电脑发送一次相对快进/快退。 */
private const val SCRUB_STEP_SECONDS = 0.8

/** 进度条 / 音量条拖动中的预览值：已知时间轴为绝对位置，未知时间轴为相对增量。 */
private data class TimelinePreview(
    val position: Double? = null,
    val delta: Double? = null
)

/**
 * 连接成功后的主控界面（竖向三层，大按钮适合盲操）：
 * 顶部信息条不变；第一行四个大按钮「上一集 / 快退 / 快进 / 下一集」（无播放暂停键）；
 * 第二行矮音量条；音量条与第三行进度条之间是小号进度信息。
 */
@Composable
fun ConnectedScreen(state: UiState, vm: RemoteViewModel, modifier: Modifier = Modifier) {
    val media = state.media
    var confirmDisconnect by remember { mutableStateOf(false) }
    var timelinePreview by remember { mutableStateOf<TimelinePreview?>(null) }
    val step = state.stepSeconds

    BoxWithConstraints(modifier.fillMaxSize().background(P.Bg)) {
        val compact = maxHeight < 330.dp
        val gap = if (compact) 8.dp else 10.dp
        val outerH = if (compact) 8.dp else 12.dp
        val outerV = if (compact) 5.dp else 8.dp
        val rowGap = if (compact) 5.dp else 7.dp
        val volumeH = if (compact) 24.dp else 30.dp
        val readoutH = if (compact) 22.dp else 28.dp
        val timelineH = if (compact) 58.dp else 76.dp

        Column(Modifier.fillMaxSize().padding(horizontal = outerH, vertical = outerV)) {
            // 顶部不变
            TopBar(
                state = state,
                onStep = vm::cycleStep,
                onSpeech = vm::toggleSpeech,
                onDisconnect = { confirmDisconnect = true }
            )
            Spacer(Modifier.height(gap))

            // ── 第一行：上一集 / 快退 / 快进 / 下一集（不要播放暂停键）──
            Row(
                modifier = Modifier.fillMaxWidth().weight(1f),
                horizontalArrangement = Arrangement.spacedBy(gap)
            ) {
                val btnShape = RoundedCornerShape(if (compact) 22.dp else 26.dp)
                val btnTitle = if (compact) 18.sp else 22.sp
                val btnSub = if (compact) 10.sp else 12.sp
                val seekGlyph = if (compact) 30.dp else 38.dp
                val epGlyph = if (compact) 26.dp else 32.dp
                val epTitle = if (compact) 17.sp else 21.sp

                ActionButton(
                    glyph = Glyph.PREV,
                    title = "上一集",
                    modifier = Modifier.weight(1f).fillMaxHeight(),
                    contentDescription = "上一集",
                    topColor = P.NeutralTop,
                    bottomColor = P.NeutralBottom,
                    foreground = P.Violet,
                    glyphSize = epGlyph,
                    titleSize = epTitle,
                    shape = btnShape,
                    onClick = vm::prevEpisode
                )
                ActionButton(
                    glyph = Glyph.REWIND,
                    title = "快退",
                    subtitle = "每次 $step 秒",
                    modifier = Modifier.weight(1f).fillMaxHeight(),
                    contentDescription = "快退 $step 秒，按住连续快退",
                    topColor = P.RewindTop,
                    bottomColor = P.RewindBottom,
                    foreground = P.RewindFg,
                    glyphSize = seekGlyph,
                    titleSize = btnTitle,
                    subtitleSize = btnSub,
                    shape = btnShape,
                    onClick = { vm.seekBy(-step.toDouble()) },
                    onHold = { vm.seekBy(-step.toDouble(), repeat = true) }
                )
                ActionButton(
                    glyph = Glyph.FORWARD,
                    title = "快进",
                    subtitle = "每次 $step 秒",
                    modifier = Modifier.weight(1f).fillMaxHeight(),
                    contentDescription = "快进 $step 秒，按住连续快进",
                    topColor = P.ForwardTop,
                    bottomColor = P.ForwardBottom,
                    foreground = P.ForwardFg,
                    glyphSize = seekGlyph,
                    titleSize = btnTitle,
                    subtitleSize = btnSub,
                    shape = btnShape,
                    onClick = { vm.seekBy(step.toDouble()) },
                    onHold = { vm.seekBy(step.toDouble(), repeat = true) }
                )
                ActionButton(
                    glyph = Glyph.NEXT,
                    title = "下一集",
                    modifier = Modifier.weight(1f).fillMaxHeight(),
                    contentDescription = "下一集",
                    topColor = P.NeutralTop,
                    bottomColor = P.NeutralBottom,
                    foreground = P.Violet,
                    glyphSize = epGlyph,
                    titleSize = epTitle,
                    shape = btnShape,
                    onClick = vm::nextEpisode
                )
            }

            Spacer(Modifier.height(rowGap))
            // ── 第二行：音量调整条（很矮的一行）──
            VolumeBar(
                volume = media.volume,
                enabled = media.hasMedia && media.supportsVolume && media.volume != null,
                compact = compact,
                onChange = { vm.setVolume(it) },
                modifier = Modifier.fillMaxWidth().height(volumeH)
            )
            Spacer(Modifier.height(rowGap))
            // ── 进度信息：音量条与进度条之间，字号不大 ──
            TimeReadout(
                media = media,
                preview = timelinePreview,
                timeSize = if (compact) 17.sp else 20.sp,
                totalSize = if (compact) 10.sp else 12.sp,
                modifier = Modifier.fillMaxWidth().height(readoutH)
            )
            Spacer(Modifier.height(rowGap))
            // ── 第三行：进度条 ──
            TimelineBar(
                media = media,
                compact = compact,
                onDragStart = vm::dragStart,
                onDragTick = vm::dragTick,
                onScrubRelative = vm::scrubRelative,
                onFinishRelative = vm::finishScrubRelative,
                onSeekAbsolute = { pos -> vm.seekAbsolute(pos, true) },
                onPreview = { timelinePreview = it },
                modifier = Modifier.fillMaxWidth().height(timelineH)
            )
        }
    }

    if (confirmDisconnect) {
        val ext = state.mode == LinkMode.EXTENSION
        ConfirmDialog(
            title = if (ext) "断开浏览器扩展？" else "断开连接？",
            message = if (ext) {
                "将断开与「${state.connectedName.ifBlank { "浏览器扩展" }}」的连接，并回到扩展配对页继续等待连接。"
            } else {
                "将断开与「${state.connectedName.ifBlank { state.connectedHost }}」的连接，并回到设备选择页。"
            },
            confirmText = "断开",
            cancelText = "取消",
            danger = true,
            onConfirm = {
                confirmDisconnect = false
                vm.disconnectToSetup()
            },
            onDismiss = { confirmDisconnect = false }
        )
    }
}

/** 顶部信息条：连接信息与受控目标 + 步长 / 语音 / 断开。 */
@Composable
private fun TopBar(
    state: UiState,
    onStep: () -> Unit,
    onSpeech: () -> Unit,
    onDisconnect: () -> Unit,
    modifier: Modifier = Modifier
) {
    val media = state.media
    Row(
        modifier = modifier.fillMaxWidth().height(38.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Row(
            modifier = Modifier
                .weight(1f)
                .fillMaxHeight()
                .background(P.Card, RoundedCornerShape(13.dp))
                .border(1.dp, P.CardBorder, RoundedCornerShape(13.dp))
                .padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(Modifier.size(9.dp).background(P.Green, CircleShape))
            Spacer(Modifier.width(8.dp))
            Text(
                text = state.connectedName.ifBlank { "已连接" },
                color = P.TextPrimary,
                fontSize = 16.sp,
                fontWeight = FontWeight.ExtraBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Spacer(Modifier.width(8.dp))
            Text(
                text = state.connectedHost,
                color = P.TextMuted,
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1
            )
            Spacer(Modifier.width(10.dp))
            Box(Modifier.width(1.dp).height(14.dp).background(P.CardBorder))
            Spacer(Modifier.width(10.dp))
            if (media.hasMedia) {
                Box(
                    Modifier.size(7.dp).background(
                        if (media.paused == true) P.Amber else P.Teal,
                        CircleShape
                    )
                )
                Spacer(Modifier.width(6.dp))
                Text(
                    text = "受控：${media.sourceLabel.ifBlank { media.source }}",
                    color = P.Teal,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false)
                )
            } else {
                Text(
                    text = "等待播放视频…",
                    color = P.TextMuted,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1
                )
            }
        }
        Spacer(Modifier.width(8.dp))
        TopChip(
            text = "步长 ${state.stepSeconds} 秒",
            onClick = onStep,
            desc = "快进快退步长，当前 ${state.stepSeconds} 秒，点按切换",
            tint = P.AmberBright
        )
        Spacer(Modifier.width(8.dp))
        TopChip(
            text = if (state.speechEnabled) "语音 开" else "语音 关",
            onClick = onSpeech,
            desc = if (state.speechEnabled) "语音播报已开启，点按关闭" else "语音播报已关闭，点按开启",
            tint = if (state.speechEnabled) P.Teal else P.TextMuted,
            icon = {
                SpeakerGlyph(
                    on = state.speechEnabled,
                    size = 17.dp,
                    color = if (state.speechEnabled) P.Teal else P.TextMuted
                )
            }
        )
        Spacer(Modifier.width(8.dp))
        TopChip(
            text = "断开",
            onClick = onDisconnect,
            desc = if (state.mode == LinkMode.EXTENSION) "断开与浏览器扩展的连接" else "断开与电脑的连接",
            tint = P.Danger
        )
    }
}

@Composable
private fun TopChip(
    text: String,
    onClick: () -> Unit,
    desc: String,
    tint: Color,
    modifier: Modifier = Modifier,
    icon: (@Composable () -> Unit)? = null
) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val shape = RoundedCornerShape(13.dp)
    Row(
        modifier = modifier
            .height(38.dp)
            .graphicsLayer {
                val s = if (pressed) 0.95f else 1f
                scaleX = s
                scaleY = s
            }
            .clip(shape)
            .background(if (pressed) P.NeutralTop else P.Card, shape)
            .border(1.dp, if (pressed) tint.copy(alpha = 0.7f) else P.CardBorder, shape)
            .clickable(
                interactionSource = interaction,
                indication = null,
                role = Role.Button,
                onClick = onClick
            )
            .semantics { contentDescription = desc }
            .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        if (icon != null) {
            icon()
            Spacer(Modifier.width(5.dp))
        }
        Text(
            text = text,
            color = tint,
            fontSize = 14.sp,
            fontWeight = FontWeight.ExtraBold,
            maxLines = 1
        )
    }
}

/**
 * 第二行音量调节条：很矮的一行。左右滑动/点按按轨道比例设 0–100%，
 * 拖动中显示百分比预览，松手才真正下发（并播报）。
 */
@Composable
private fun VolumeBar(
    volume: Int?,
    enabled: Boolean,
    compact: Boolean,
    onChange: (Double) -> Unit,
    modifier: Modifier = Modifier
) {
    var previewPct by remember { mutableStateOf<Int?>(null) }
    val enabledS by rememberUpdatedState(enabled)
    val onChangeS by rememberUpdatedState(onChange)
    val shown = previewPct ?: volume?.coerceIn(0, 100)
    val active = enabled || previewPct != null
    val tint = if (active) P.Teal else P.TextMuted
    val barH = if (compact) 6.dp else 8.dp
    val knobR = if (compact) 7.dp else 9.dp
    val shape = RoundedCornerShape(if (compact) 10.dp else 13.dp)
    val desc = when {
        shown == null -> "音量调节条，当前不可用"
        enabled -> "音量调节条，当前 $shown%，左右滑动调节"
        else -> "音量调节条，当前 $shown%，当前受控方式不支持调节"
    }

    Row(
        modifier = modifier
            .clip(shape)
            .background(P.TimelineCard)
            .border(1.dp, if (previewPct != null) P.Teal.copy(alpha = 0.65f) else P.CardBorder, shape)
            .padding(horizontal = if (compact) 10.dp else 12.dp)
            .semantics { contentDescription = desc },
        verticalAlignment = Alignment.CenterVertically
    ) {
        SpeakerGlyph(
            on = active && (shown ?: 0) > 0,
            size = if (compact) 14.dp else 16.dp,
            color = tint
        )
        Spacer(Modifier.width(6.dp))
        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxHeight()
                .pointerInput(Unit) {
                    val insetPx = 10.dp.toPx()
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false)
                        down.consume()
                        val width = size.width.toFloat()
                        val trackW = (width - insetPx * 2f).coerceAtLeast(1f)
                        fun pctAt(x: Float): Int =
                            (((x - insetPx) / trackW).coerceIn(0f, 1f) * 100f).toInt().coerceIn(0, 100)
                        val allowPreview = enabledS
                        if (allowPreview) previewPct = pctAt(down.position.x)
                        try {
                            while (true) {
                                val ev = awaitPointerEvent()
                                val ch = ev.changes.firstOrNull { it.id == down.id } ?: break
                                val downNow = ch.pressed
                                val x = ch.position.x
                                ch.consume()
                                if (!downNow) {
                                    val pct = pctAt(x)
                                    previewPct = null
                                    onChangeS(pct.toDouble())
                                    break
                                }
                                if (allowPreview) previewPct = pctAt(x)
                            }
                        } finally {
                            previewPct = null
                        }
                    }
                }
        ) {
            Canvas(Modifier.fillMaxSize()) {
                val w = size.width
                val h = size.height
                val cy = h / 2f
                val inset = 10.dp.toPx()
                val trackW = (w - inset * 2f).coerceAtLeast(1f)
                val bh = barH.toPx()
                val radius = CornerRadius(bh / 2f, bh / 2f)
                val top = cy - bh / 2f
                drawRoundRect(
                    color = P.TimelineTrack,
                    topLeft = Offset(inset, top),
                    size = Size(trackW, bh),
                    cornerRadius = radius
                )
                val value = shown
                if (value != null) {
                    val frac = value.coerceIn(0, 100) / 100f
                    val fillW = trackW * frac
                    val cx = inset + fillW
                    if (enabled) {
                        if (fillW > 0.5f) {
                            drawRoundRect(
                                brush = Brush.horizontalGradient(
                                    colors = listOf(P.Teal, P.Amber),
                                    startX = inset,
                                    endX = inset + trackW
                                ),
                                topLeft = Offset(inset, top),
                                size = Size(fillW.coerceAtLeast(bh), bh),
                                cornerRadius = radius
                            )
                        }
                        val hot = previewPct != null
                        if (hot) {
                            drawCircle(P.Teal.copy(alpha = 0.30f), radius = 15.dp.toPx(), center = Offset(cx, cy))
                        }
                        drawCircle(
                            color = Color.White,
                            radius = if (hot) knobR.toPx() + 1.5.dp.toPx() else knobR.toPx(),
                            center = Offset(cx, cy)
                        )
                        drawCircle(P.Ink, radius = (knobR / 2f).toPx(), center = Offset(cx, cy))
                    } else {
                        // 不可用：只留一个淡灰圆点示意当前位置
                        drawCircle(P.TextMuted.copy(alpha = 0.55f), radius = (knobR * 0.7f).toPx(), center = Offset(cx, cy))
                    }
                }
            }
        }
        Spacer(Modifier.width(6.dp))
        Text(
            text = when {
                previewPct != null -> "${previewPct}%"
                volume != null -> "$volume%"
                else -> "--"
            },
            color = if (previewPct != null) P.TealBright else if (active) P.TextSecondary else P.TextMuted,
            fontSize = if (compact) 11.sp else 13.sp,
            fontWeight = FontWeight.ExtraBold,
            style = TextStyle(fontFeatureSettings = "tnum"),
            maxLines = 1,
            textAlign = TextAlign.End,
            modifier = Modifier.width(if (compact) 32.dp else 38.dp)
        )
    }
}

/**
 * 进度信息（小号）：当前时间 / 总时长。播放中按本地单调时钟平滑推进；
 * 时间轴已知时拖动进度条会预览目标时间，未知时可预览盲拖增量。
 */
@Composable
private fun TimeReadout(
    media: MediaState,
    preview: TimelinePreview?,
    timeSize: TextUnit,
    totalSize: TextUnit,
    modifier: Modifier = Modifier
) {
    var now by remember { mutableLongStateOf(SystemClock.elapsedRealtime()) }
    LaunchedEffect(
        media.timelineKnown,
        media.paused,
        media.position,
        media.receivedAtElapsedMs,
        media.duration
    ) {
        while (true) {
            now = SystemClock.elapsedRealtime()
            delay(if (media.timelineKnown && media.paused == false) 150L else 500L)
        }
    }
    val known = media.timelineKnown
    val current: String
    val total: String
    val currentColor: Color
    val totalColor: Color
    var emphasizeCurrent = false
    when {
        known -> {
            val target = preview?.position
            current = formatTime(target ?: media.effectivePosition(now))
            total = "/ ${formatTime(media.duration)}"
            emphasizeCurrent = target != null
            currentColor = if (target != null) P.TealBright else P.TextPrimary
            totalColor = P.TextSecondary
        }
        media.hasMedia -> {
            val d = preview?.delta
            if (d != null) {
                current = formatSignedSeconds(d)
                total = "松手确认"
                currentColor = if (d >= 0) P.AmberBright else P.TealBright
                totalColor = P.TextMuted
                emphasizeCurrent = true
            } else {
                current = "盲拖"
                total = "时间轴未知"
                currentColor = P.TextSecondary
                totalColor = P.TextMuted
            }
        }
        else -> {
            current = "--:--"
            total = "/ --:--"
            currentColor = P.TextSecondary
            totalColor = P.TextMuted
        }
    }
    val bigSize = if (known || emphasizeCurrent) timeSize else timeSize * 0.85f
    Row(
        modifier = modifier,
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.Bottom
    ) {
        Text(
            text = current,
            color = currentColor,
            fontSize = bigSize,
            fontWeight = FontWeight.Black,
            style = TextStyle(fontFeatureSettings = "tnum"),
            letterSpacing = if (known || emphasizeCurrent) 0.em else 0.05.em,
            maxLines = 1,
            modifier = Modifier.alignByBaseline()
        )
        Spacer(Modifier.width(6.dp))
        Text(
            text = total,
            color = totalColor,
            fontSize = totalSize,
            fontWeight = FontWeight.Bold,
            maxLines = 1,
            modifier = Modifier.alignByBaseline()
        )
    }
}

/**
 * 第三行进度条：
 * - 时间轴已知（浏览器扩展 / CDP / mpv / VLC）：整条轨道是绝对进度条，可点击定位、可拖动圆点，
 *   松手时播报目标时间并发送 seek_abs。
 * - 时间轴未知（键盘/媒体键回退）：变成“盲拖”区域，左右滑动按比例映射成相对快进/快退秒数，
 *   滑满整条轨道约 90 秒，松手播报总位移，途中按 0.8 秒为粒度发送 seek_rel。
 */
@Composable
private fun TimelineBar(
    media: MediaState,
    compact: Boolean,
    onDragStart: () -> Unit,
    onDragTick: () -> Unit,
    onScrubRelative: (Double) -> Unit,
    onFinishRelative: (Double) -> Unit,
    onSeekAbsolute: (Double) -> Unit,
    onPreview: (TimelinePreview?) -> Unit,
    modifier: Modifier = Modifier
) {
    val known = media.timelineKnown
    val duration = media.duration
    val hasMedia = media.hasMedia
    val shape = RoundedCornerShape(if (compact) 16.dp else 20.dp)
    val barH = if (compact) 12.dp else 16.dp
    val knobR = if (compact) 9.dp else 11.dp

    var now by remember { mutableLongStateOf(SystemClock.elapsedRealtime()) }
    LaunchedEffect(known, media.paused, media.position, media.receivedAtElapsedMs) {
        while (true) {
            now = SystemClock.elapsedRealtime()
            delay(if (known && media.paused == false) 100L else 400L)
        }
    }
    val position = if (known) media.effectivePosition(now) else 0.0

    var previewPos by remember { mutableStateOf<Double?>(null) }
    var previewDelta by remember { mutableStateOf<Double?>(null) }

    // 供 pointerInput(Unit) 读取的最新值，避免手势中途因状态变化被重建
    val knownS by rememberUpdatedState(known)
    val durationS by rememberUpdatedState(duration)
    val hasMediaS by rememberUpdatedState(hasMedia)
    val cbDragStart by rememberUpdatedState(onDragStart)
    val cbDragTick by rememberUpdatedState(onDragTick)
    val cbScrubRelative by rememberUpdatedState(onScrubRelative)
    val cbFinishRelative by rememberUpdatedState(onFinishRelative)
    val cbSeekAbsolute by rememberUpdatedState(onSeekAbsolute)
    val cbPreview by rememberUpdatedState(onPreview)

    val dragging = previewPos != null || previewDelta != null

    Box(
        modifier = modifier
            .clip(shape)
            .background(P.TimelineCard)
            .border(1.dp, if (dragging) P.Teal.copy(alpha = 0.65f) else P.CardBorder, shape)
    ) {
        Canvas(Modifier.fillMaxSize()) {
            val w = size.width
            val h = size.height
            val cy = h / 2f
            val inset = 14.dp.toPx()
            val trackW = (w - inset * 2f).coerceAtLeast(1f)
            val bh = barH.toPx()
            val radius = CornerRadius(bh / 2f, bh / 2f)
            val top = cy - bh / 2f

            // 底轨
            drawRoundRect(
                color = P.TimelineTrack,
                topLeft = Offset(inset, top),
                size = Size(trackW, bh),
                cornerRadius = radius
            )

            if (known && duration > 0.0) {
                val shown = previewPos ?: position
                val frac = (shown / duration).coerceIn(0.0, 1.0).toFloat()
                val played = trackW * frac
                if (played > 0.5f) {
                    drawRoundRect(
                        brush = Brush.horizontalGradient(
                            colors = listOf(P.Teal, P.Amber),
                            startX = inset,
                            endX = inset + trackW
                        ),
                        topLeft = Offset(inset, top),
                        size = Size(played.coerceAtLeast(bh), bh),
                        cornerRadius = radius
                    )
                }
                val tx = inset + played
                val hot = previewPos != null
                if (hot) {
                    drawCircle(P.Teal.copy(alpha = 0.30f), radius = (knobR + 11.dp).toPx(), center = Offset(tx, cy))
                }
                drawCircle(
                    color = Color.Black.copy(alpha = 0.35f),
                    radius = (knobR + 2.dp).toPx(),
                    center = Offset(tx, cy + 2.dp.toPx())
                )
                drawCircle(
                    color = Color.White,
                    radius = if (hot) (knobR + 2.dp).toPx() else knobR.toPx(),
                    center = Offset(tx, cy)
                )
                drawCircle(
                    color = P.Ink,
                    radius = if (hot) (knobR * 0.55f).toPx() else (knobR * 0.46f).toPx(),
                    center = Offset(tx, cy)
                )
            } else if (known) {
                // 已知时间轴类型但暂时没有时长：只显示空轨与起点
                drawCircle(Color.White, radius = knobR.toPx(), center = Offset(inset, cy))
                drawCircle(P.Ink, radius = (knobR * 0.46f).toPx(), center = Offset(inset, cy))
            } else {
                // 盲拖模式：以轨道中心为基准，向左右延伸表示快进/快退
                val centerX = w / 2f
                val d = previewDelta
                if (d == null) {
                    val hint = P.TextMuted.copy(alpha = 0.75f)
                    drawCircle(hint, radius = 5.dp.toPx(), center = Offset(centerX, cy))
                    val sw = 2.6.dp.toPx()
                    val wing = 7.dp.toPx()
                    val head = 8.dp.toPx()
                    val tipL = centerX - 34.dp.toPx()
                    val tipR = centerX + 34.dp.toPx()
                    // 向左箭头：←
                    drawLine(hint, Offset(tipL + head, cy - wing), Offset(tipL, cy), sw, StrokeCap.Round)
                    drawLine(hint, Offset(tipL + head, cy + wing), Offset(tipL, cy), sw, StrokeCap.Round)
                    drawLine(hint, Offset(tipL, cy), Offset(tipL - 20.dp.toPx(), cy), sw, StrokeCap.Round)
                    // 向右箭头：→
                    drawLine(hint, Offset(tipR - head, cy - wing), Offset(tipR, cy), sw, StrokeCap.Round)
                    drawLine(hint, Offset(tipR - head, cy + wing), Offset(tipR, cy), sw, StrokeCap.Round)
                    drawLine(hint, Offset(tipR, cy), Offset(tipR + 20.dp.toPx(), cy), sw, StrokeCap.Round)
                } else {
                    val col = if (d >= 0) P.Amber else P.Teal
                    val dx = ((d / SCRUB_FULL_SWEEP_SECONDS).coerceIn(-0.5, 0.5) * trackW).toFloat()
                    val left = if (dx < 0f) centerX + dx else centerX
                    val barW = abs(dx)
                    if (barW > 1f) {
                        drawRoundRect(
                            color = col.copy(alpha = 0.88f),
                            topLeft = Offset(left, top),
                            size = Size(barW.coerceAtLeast(bh * 0.5f), bh),
                            cornerRadius = radius
                        )
                    }
                    // 基准点
                    drawCircle(P.TimelineCard, radius = 8.dp.toPx(), center = Offset(centerX, cy))
                    drawCircle(Color.White.copy(alpha = 0.85f), radius = 5.dp.toPx(), center = Offset(centerX, cy))
                    // 位移端点
                    drawCircle(col.copy(alpha = 0.32f), radius = (knobR + 9.dp).toPx(), center = Offset(centerX + dx, cy))
                    drawCircle(Color.White, radius = (knobR + 1.dp).toPx(), center = Offset(centerX + dx, cy))
                    drawCircle(P.Ink, radius = (knobR * 0.5f).toPx(), center = Offset(centerX + dx, cy))
                }
            }
        }
        Box(
            modifier = Modifier
                .fillMaxSize()
                .pointerInput(Unit) {
                    val insetPx = 14.dp.toPx()
                    val slopPx = 6.dp.toPx()
                    val tickPx = 10.dp.toPx()
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false)
                        down.consume()
                        val isKnown = knownS
                        val dur = durationS
                        val mediaPresent = hasMediaS
                        val width = size.width.toFloat()
                        val trackW = (width - insetPx * 2f).coerceAtLeast(1f)
                        fun fracAt(x: Float): Float = ((x - insetPx) / trackW).coerceIn(0f, 1f)

                        if (!mediaPresent) {
                            // 没有受控视频：只等待抬手并给出语音提示
                            while (true) {
                                val ev = awaitPointerEvent()
                                val ch = ev.changes.firstOrNull { it.id == down.id } ?: break
                                val downNow = ch.pressed
                                ch.consume()
                                if (!downNow) break
                            }
                            cbSeekAbsolute(0.0)
                            return@awaitEachGesture
                        }

                        if (isKnown) {
                            var isDragging = false
                            var lastTickX = down.position.x
                            try {
                                while (true) {
                                    val ev = awaitPointerEvent()
                                    val ch = ev.changes.firstOrNull { it.id == down.id } ?: break
                                    val downNow = ch.pressed
                                    val x = ch.position.x
                                    ch.consume()
                                    if (!downNow) {
                                        // 拖动或点按都在抬手时定位并播报
                                        cbSeekAbsolute(fracAt(x).toDouble() * dur)
                                        break
                                    }
                                    if (!isDragging && abs(x - down.position.x) > slopPx) {
                                        isDragging = true
                                        lastTickX = down.position.x
                                        cbDragStart()
                                    }
                                    if (isDragging) {
                                        val pos = fracAt(x).toDouble() * dur
                                        previewPos = pos
                                        cbPreview(TimelinePreview(position = pos))
                                        if (abs(x - lastTickX) > tickPx) {
                                            lastTickX = x
                                            cbDragTick()
                                        }
                                    }
                                }
                            } finally {
                                previewPos = null
                                cbPreview(null)
                            }
                        } else {
                            var isDragging = false
                            var dispatched = 0.0
                            var lastTickX = down.position.x
                            try {
                                while (true) {
                                    val ev = awaitPointerEvent()
                                    val ch = ev.changes.firstOrNull { it.id == down.id } ?: break
                                    val downNow = ch.pressed
                                    val x = ch.position.x
                                    ch.consume()
                                    if (!downNow) {
                                        if (isDragging) cbFinishRelative(dispatched)
                                        else cbDragStart()
                                        break
                                    }
                                    val totalPx = x - down.position.x
                                    if (!isDragging && abs(totalPx) > slopPx) {
                                        isDragging = true
                                        lastTickX = down.position.x
                                        cbDragStart()
                                    }
                                    if (isDragging) {
                                        val totalSec = totalPx / trackW * SCRUB_FULL_SWEEP_SECONDS
                                        previewDelta = totalSec
                                        cbPreview(TimelinePreview(delta = totalSec))
                                        if (abs(totalSec - dispatched) >= SCRUB_STEP_SECONDS) {
                                            cbScrubRelative(totalSec - dispatched)
                                            dispatched = totalSec
                                        }
                                        if (abs(x - lastTickX) > tickPx) {
                                            lastTickX = x
                                            cbDragTick()
                                        }
                                    }
                                }
                            } finally {
                                previewDelta = null
                                cbPreview(null)
                            }
                        }
                    }
                }
        )
    }
}
