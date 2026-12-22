package com.mukong.remote.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.mukong.remote.RemoteViewModel
import com.mukong.remote.UiState
import com.mukong.remote.protocol.DiscoveredDevice
import com.mukong.remote.protocol.ManualAddress
import com.mukong.remote.protocol.parseManualAddress
import kotlinx.coroutines.delay

/**
 * 设备选择页（横屏）：左侧是大字电脑列表，右侧是连接指引与重新搜索。
 * 连接过程中不切换页面，由 [ConnectingOverlay] 覆盖在上层。
 */
@Composable
fun SetupScreen(state: UiState, vm: RemoteViewModel, modifier: Modifier = Modifier) {
    var showManual by rememberSaveable { mutableStateOf(false) }
    val connecting = state.phase == com.mukong.remote.ConnectionPhase.CONNECTING

    Box(
        modifier = modifier.background(
            Brush.verticalGradient(listOf(Color(0xFF0D1626), P.Bg, P.Bg))
        )
    ) {
        Column(Modifier.fillMaxSize().padding(horizontal = 20.dp, vertical = 10.dp)) {
            // ── 顶部：品牌 + 搜索状态 + 手动连接 ──
            Row(
                modifier = Modifier.fillMaxWidth().height(48.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(Modifier.weight(1f)) {
                    Text(
                        text = "幕控",
                        color = P.Amber,
                        fontSize = 28.sp,
                        fontWeight = FontWeight.Black,
                        letterSpacing = 0.14.em,
                        lineHeight = 28.sp
                    )
                    Text(
                        text = "手机控电脑视频 · 大字盲操",
                        color = P.TextSecondary,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        letterSpacing = 0.04.em
                    )
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    RadarPulse(
                        size = 20.dp,
                        color = if (state.scanning) P.Teal else P.TextMuted,
                        active = state.scanning && !connecting
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(
                        text = when {
                            state.scanning && state.devices.isNotEmpty() -> "持续搜索中 · 已发现 ${state.devices.size} 台"
                            state.scanning -> "正在搜索局域网…"
                            else -> "搜索已暂停"
                        },
                        color = if (state.scanning) P.Teal else P.TextMuted,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1
                    )
                }
                Spacer(Modifier.width(14.dp))
                LinkModeSwitch(current = state.mode, onSelect = vm::setMode)
                Spacer(Modifier.width(10.dp))
                PillButton(
                    text = "手动连接",
                    onClick = { showManual = true },
                    style = PillStyle.Primary,
                    height = 42.dp,
                    fontSize = 16.sp,
                    desc = "手动输入电脑 IP 地址连接"
                )
            }
            Spacer(Modifier.height(8.dp))

            // ── 连接失败提示 ──
            val err = state.connectError
            if (err != null) {
                Row(
                    modifier = Modifier.fillMaxWidth()
                        .clip(RoundedCornerShape(15.dp))
                        .background(P.DangerDim)
                        .border(1.dp, P.Danger.copy(alpha = 0.55f), RoundedCornerShape(15.dp))
                        .padding(start = 14.dp, end = 6.dp, top = 5.dp, bottom = 5.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = err,
                        color = Color(0xFFFFDCDC),
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        lineHeight = 17.sp,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f)
                    )
                    Spacer(Modifier.width(8.dp))
                    PillButton(
                        text = "知道了",
                        onClick = vm::clearConnectError,
                        style = PillStyle.Ghost,
                        height = 34.dp,
                        fontSize = 14.sp,
                        desc = "关闭错误提示"
                    )
                }
                Spacer(Modifier.height(8.dp))
            }

            // ── 主体：左列表 + 右指引 ──
            Row(
                modifier = Modifier.fillMaxWidth().weight(1f),
                horizontalArrangement = Arrangement.spacedBy(14.dp)
            ) {
                LazyColumn(
                    modifier = Modifier.weight(0.6f).fillMaxHeight(),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                    contentPadding = PaddingValues(bottom = 2.dp)
                ) {
                    if (state.devices.isEmpty()) {
                        item(key = "empty") {
                            EmptyDevicesCard(scanning = state.scanning && !connecting)
                        }
                    } else {
                        items(state.devices, key = { it.key }) { device ->
                            DeviceCard(device = device, onClick = { vm.connectToDevice(device) })
                        }
                    }
                    item(key = "manual") {
                        ManualEntryCard(onClick = { showManual = true })
                    }
                }
                GuideCard(
                    scanning = state.scanning && !connecting,
                    count = state.devices.size,
                    onRescan = vm::restartScan,
                    modifier = Modifier.weight(0.4f).fillMaxHeight()
                )
            }
        }
    }

    if (showManual) {
        ManualAddressDialog(
            onDismiss = { showManual = false },
            onConnect = { addr ->
                showManual = false
                vm.connectManual(addr)
            }
        )
    }
}

/** 单台电脑的大字卡片：点按即连接。 */
@Composable
private fun DeviceCard(device: DiscoveredDevice, onClick: () -> Unit) {
    val shape = RoundedCornerShape(20.dp)
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(66.dp)
            .graphicsLayer {
                val s = if (pressed) 0.975f else 1f
                scaleX = s
                scaleY = s
            }
            .clip(shape)
            .background(
                Brush.verticalGradient(
                    listOf(if (pressed) P.NeutralTop else P.Card, P.BgElevated)
                )
            )
            .border(
                width = if (pressed) 1.6.dp else 1.dp,
                color = if (pressed) P.Amber.copy(alpha = 0.85f) else P.CardBorder,
                shape = shape
            )
            .clickable(
                interactionSource = interaction,
                indication = null,
                role = Role.Button,
                onClickLabel = "连接 ${device.name}",
                onClick = onClick
            )
            .semantics {
                contentDescription =
                    "电脑 ${device.name}，${device.platformLabel}，地址 ${device.addressLabel}，点按连接"
            }
            .padding(start = 14.dp, end = 12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            modifier = Modifier.size(42.dp).background(P.NeutralBottom, RoundedCornerShape(13.dp)),
            contentAlignment = Alignment.Center
        ) {
            MonitorGlyph(size = 24.dp, color = P.AmberBright)
        }
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(
                text = device.name,
                color = P.TextPrimary,
                fontSize = 21.sp,
                fontWeight = FontWeight.ExtraBold,
                lineHeight = 24.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Spacer(Modifier.height(2.dp))
            Text(
                text = "${device.platformLabel} · ${device.addressLabel}",
                color = P.TextSecondary,
                fontSize = 13.sp,
                fontWeight = FontWeight.Medium,
                letterSpacing = 0.02.em,
                maxLines = 1
            )
        }
        Spacer(Modifier.width(8.dp))
        ChevronGlyph(directionRight = true, size = 20.dp, color = P.TextMuted)
    }
}

/** 尚未发现电脑时的占位卡片。 */
@Composable
private fun EmptyDevicesCard(scanning: Boolean) {
    val shape = RoundedCornerShape(20.dp)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(122.dp)
            .background(P.Card, shape)
            .border(1.dp, P.CardBorder, shape)
            .padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        RadarPulse(size = 62.dp, color = P.Teal, active = scanning)
        Spacer(Modifier.width(16.dp))
        Column(Modifier.weight(1f)) {
            Text(
                text = if (scanning) "正在搜索局域网内的电脑…" else "还没有发现电脑",
                color = P.TextPrimary,
                fontSize = 19.sp,
                fontWeight = FontWeight.ExtraBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Spacer(Modifier.height(4.dp))
            Text(
                text = "请确认电脑端「幕控」已打开，并且手机和电脑连接同一个 Wi-Fi。通常 1 秒内就会出现。",
                color = P.TextSecondary,
                fontSize = 13.sp,
                lineHeight = 18.sp
            )
        }
    }
}

/** 没有广播发现时的手动入口。 */
@Composable
private fun ManualEntryCard(onClick: () -> Unit) {
    val shape = RoundedCornerShape(16.dp)
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(46.dp)
            .clip(shape)
            .background(if (pressed) P.NeutralTop else P.Card.copy(alpha = 0.6f), shape)
            .border(1.dp, if (pressed) P.Teal.copy(alpha = 0.7f) else P.CardBorder, shape)
            .clickable(
                interactionSource = interaction,
                indication = null,
                role = Role.Button,
                onClickLabel = "手动输入 IP 地址连接",
                onClick = onClick
            )
            .padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            modifier = Modifier.size(28.dp).background(P.TimelineTrack, RoundedCornerShape(8.dp)),
            contentAlignment = Alignment.Center
        ) {
            Text("IP", color = P.TealBright, fontSize = 11.sp, fontWeight = FontWeight.Black)
        }
        Spacer(Modifier.width(10.dp))
        Text(
            text = "手动输入 IP 地址连接",
            color = P.TextPrimary,
            fontSize = 16.sp,
            fontWeight = FontWeight.Bold,
            modifier = Modifier.weight(1f),
            maxLines = 1
        )
        ChevronGlyph(directionRight = true, size = 16.dp, color = P.TextMuted)
    }
}

@Composable
private fun GuideStep(index: Int, text: String) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(bottom = 7.dp),
        verticalAlignment = Alignment.Top
    ) {
        Box(
            modifier = Modifier.size(20.dp).background(P.TimelineTrack, CircleShape),
            contentAlignment = Alignment.Center
        ) {
            Text("$index", color = P.TealBright, fontSize = 12.sp, fontWeight = FontWeight.Black)
        }
        Spacer(Modifier.width(9.dp))
        Text(
            text = text,
            color = P.TextSecondary,
            fontSize = 13.sp,
            fontWeight = FontWeight.Medium,
            lineHeight = 18.sp,
            modifier = Modifier.weight(1f)
        )
    }
}

/** 右侧连接指引卡片。 */
@Composable
private fun GuideCard(scanning: Boolean, count: Int, onRescan: () -> Unit, modifier: Modifier = Modifier) {
    val shape = RoundedCornerShape(20.dp)
    Column(
        modifier = modifier
            .background(P.Card, shape)
            .border(1.dp, P.CardBorder, shape)
            .padding(horizontal = 16.dp, vertical = 12.dp)
    ) {
        Text("怎么连？", color = P.TextPrimary, fontSize = 18.sp, fontWeight = FontWeight.ExtraBold)
        Spacer(Modifier.height(8.dp))
        GuideStep(1, "电脑打开「幕控」桌面端（Windows 或 Mac）")
        GuideStep(2, "手机和电脑连接同一个 Wi-Fi")
        GuideStep(3, "点左边出现的电脑名，自动播报并进入大字遥控")
        Spacer(Modifier.weight(1f))
        Row(verticalAlignment = Alignment.CenterVertically) {
            RadarPulse(size = 16.dp, color = P.Teal, active = scanning)
            Spacer(Modifier.width(8.dp))
            Text(
                text = when {
                    count > 0 -> "已发现 $count 台 · 持续搜索中"
                    scanning -> "正在搜索，约 1 秒"
                    else -> "搜索已暂停"
                },
                color = P.TextSecondary,
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f)
            )
            Spacer(Modifier.width(8.dp))
            PillButton(
                text = "重新搜索",
                onClick = onRescan,
                style = PillStyle.Soft,
                height = 40.dp,
                fontSize = 15.sp,
                desc = "重新搜索局域网内的电脑"
            )
        }
    }
}

/** 手动输入电脑地址的弹窗。 */
@Composable
private fun ManualAddressDialog(onDismiss: () -> Unit, onConnect: (ManualAddress) -> Unit) {
    var input by rememberSaveable { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var focused by remember { mutableStateOf(false) }
    val focusRequester = remember { FocusRequester() }

    val submit: () -> Unit = {
        val parsed = parseManualAddress(input)
        if (parsed == null) {
            error = "地址格式不对，例如 192.168.1.23 或 192.168.1.23:8765"
        } else {
            onConnect(parsed)
        }
    }

    LaunchedEffect(Unit) {
        delay(240)
        runCatching { focusRequester.requestFocus() }
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)
    ) {
        Box(
            modifier = Modifier.fillMaxSize().padding(horizontal = 24.dp).imePadding(),
            contentAlignment = Alignment.Center
        ) {
            Column(
                modifier = Modifier
                    .widthIn(min = 300.dp, max = 520.dp)
                    .fillMaxWidth(0.62f)
                    .background(P.BgElevated, RoundedCornerShape(26.dp))
                    .border(1.dp, P.CardBorder, RoundedCornerShape(26.dp))
                    .padding(horizontal = 22.dp, vertical = 16.dp)
                    .verticalScroll(rememberScrollState())
            ) {
                Text("手动连接电脑", color = P.TextPrimary, fontSize = 22.sp, fontWeight = FontWeight.ExtraBold)
                Spacer(Modifier.height(4.dp))
                Text(
                    text = "输入电脑端「幕控」窗口里显示的地址，端口不写默认 8765",
                    color = P.TextSecondary,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium,
                    lineHeight = 17.sp
                )
                Spacer(Modifier.height(12.dp))

                val borderColor = when {
                    error != null -> P.Danger
                    focused -> P.Amber
                    else -> P.CardBorder
                }
                BasicTextField(
                    value = input,
                    onValueChange = { input = it.take(64); error = null },
                    singleLine = true,
                    textStyle = TextStyle(color = P.TextPrimary, fontSize = 24.sp, fontWeight = FontWeight.Bold),
                    cursorBrush = SolidColor(P.Amber),
                    keyboardOptions = KeyboardOptions(
                        keyboardType = KeyboardType.Uri,
                        imeAction = ImeAction.Done,
                        autoCorrectEnabled = false
                    ),
                    keyboardActions = KeyboardActions(onDone = { submit() }),
                    modifier = Modifier
                        .fillMaxWidth()
                        .focusRequester(focusRequester)
                        .onFocusChanged { focused = it.isFocused },
                    decorationBox = { innerTextField ->
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(54.dp)
                                .background(P.Card, RoundedCornerShape(14.dp))
                                .border(1.5.dp, borderColor, RoundedCornerShape(14.dp))
                                .padding(horizontal = 14.dp),
                            contentAlignment = Alignment.CenterStart
                        ) {
                            if (input.isEmpty()) {
                                Text(
                                    text = "192.168.1.23:8765",
                                    color = P.TextMuted.copy(alpha = 0.55f),
                                    fontSize = 24.sp,
                                    fontWeight = FontWeight.Bold
                                )
                            }
                            innerTextField()
                        }
                    }
                )
                val errText = error
                if (errText != null) {
                    Spacer(Modifier.height(6.dp))
                    Text(errText, color = P.Danger, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                }
                Spacer(Modifier.height(14.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.End),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    PillButton(
                        text = "取消",
                        onClick = onDismiss,
                        style = PillStyle.Ghost,
                        height = 48.dp,
                        fontSize = 17.sp
                    )
                    PillButton(
                        text = "连接",
                        onClick = submit,
                        style = PillStyle.Primary,
                        height = 48.dp,
                        fontSize = 17.sp,
                        minWidth = 112.dp,
                        enabled = input.isNotBlank(),
                        desc = "连接这台电脑"
                    )
                }
            }
        }
    }
}
