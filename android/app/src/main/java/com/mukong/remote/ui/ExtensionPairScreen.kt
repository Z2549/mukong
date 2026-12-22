package com.mukong.remote.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import com.mukong.remote.LinkMode
import com.mukong.remote.RemoteViewModel
import com.mukong.remote.UiState
import com.mukong.remote.protocol.Protocol
import kotlinx.coroutines.delay

/**
 * 浏览器扩展模式的配对页（横屏）：
 * 左卡用大字显示本机在局域网里的「IP:端口」，供扩展弹窗填写；
 * 右卡是三步指引。连接成功后由 [MuKongApp] 自动切到遥控页。
 */
@Composable
fun ExtensionPairScreen(state: UiState, vm: RemoteViewModel, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    var copied by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(copied) {
        if (copied != null) {
            delay(1600)
            copied = null
        }
    }
    val copy: (String) -> Unit = { ip ->
        val text = "$ip:${Protocol.HTTP_PORT}"
        runCatching {
            val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText("幕控手机地址", text))
        }
        copied = ip
    }

    Box(
        modifier = modifier.background(
            Brush.verticalGradient(listOf(Color(0xFF0D1626), P.Bg, P.Bg))
        )
    ) {
        Column(Modifier.fillMaxSize().padding(horizontal = 20.dp, vertical = 10.dp)) {
            // ── 顶部：品牌 + 模式切换 ──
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
                        text = "浏览器扩展模式 · 手机等待被控端反连",
                        color = P.TextSecondary,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        letterSpacing = 0.04.em
                    )
                }
                LinkModeSwitch(current = state.mode, onSelect = vm::setMode)
            }
            Spacer(Modifier.height(8.dp))

            // ── 监听失败提示 ──
            val err = state.extError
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

            // ── 主体：左地址卡 + 右指引卡 ──
            Row(
                modifier = Modifier.fillMaxWidth().weight(1f),
                horizontalArrangement = Arrangement.spacedBy(14.dp)
            ) {
                PhoneAddressCard(
                    state = state,
                    copied = copied,
                    onCopy = copy,
                    onStart = vm::startExtensionListening,
                    onRefresh = vm::refreshExtAddresses,
                    modifier = Modifier.weight(0.56f).fillMaxHeight()
                )
                ExtensionGuideCard(
                    modifier = Modifier.weight(0.44f).fillMaxHeight()
                )
            }
        }
    }
}

/** 顶部模式切换胶囊：浏览器扩展（纯扩展，手机当服务端） / 电脑面板（旧版桌面被控端）。 */
@Composable
fun LinkModeSwitch(current: LinkMode, onSelect: (LinkMode) -> Unit, modifier: Modifier = Modifier) {
    Row(
        modifier = modifier
            .clip(RoundedCornerShape(14.dp))
            .background(P.Card)
            .border(1.dp, P.CardBorder, RoundedCornerShape(14.dp))
            .padding(3.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        ModeTab(
            text = "浏览器扩展",
            selected = current == LinkMode.EXTENSION,
            desc = "切换到浏览器扩展模式",
            onClick = { if (current != LinkMode.EXTENSION) onSelect(LinkMode.EXTENSION) }
        )
        Spacer(Modifier.width(3.dp))
        ModeTab(
            text = "电脑面板",
            selected = current == LinkMode.DESKTOP,
            desc = "切换到电脑面板模式（Windows 或 Mac 桌面客户端）",
            onClick = { if (current != LinkMode.DESKTOP) onSelect(LinkMode.DESKTOP) }
        )
    }
}

@Composable
private fun ModeTab(text: String, selected: Boolean, desc: String, onClick: () -> Unit) {
    val shape = RoundedCornerShape(11.dp)
    Box(
        modifier = Modifier
            .height(36.dp)
            .clip(shape)
            .background(if (selected) P.Amber else Color.Transparent)
            .clickable(role = Role.Tab, onClickLabel = desc, onClick = onClick)
            .semantics {
                contentDescription = desc
                this.selected = selected
            }
            .padding(horizontal = 14.dp),
        contentAlignment = Alignment.Center
    ) {
        Text(
            text = text,
            color = if (selected) P.Ink else P.TextSecondary,
            fontSize = 14.sp,
            fontWeight = FontWeight.ExtraBold,
            maxLines = 1
        )
    }
}

/** 左卡：监听状态 + 本机地址大字列表 + 复制 / 开始监听 / 刷新。 */
@Composable
private fun PhoneAddressCard(
    state: UiState,
    copied: String?,
    onCopy: (String) -> Unit,
    onStart: () -> Unit,
    onRefresh: () -> Unit,
    modifier: Modifier = Modifier
) {
    val shape = RoundedCornerShape(20.dp)
    val listening = state.extListening
    Column(
        modifier = modifier
            .background(P.Card, shape)
            .border(1.dp, P.CardBorder, shape)
            .padding(horizontal = 16.dp, vertical = 12.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                modifier = Modifier.size(40.dp).background(P.TimelineTrack, RoundedCornerShape(13.dp)),
                contentAlignment = Alignment.Center
            ) {
                RadarPulse(size = 26.dp, color = if (listening) P.Teal else P.TextMuted, active = listening)
            }
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    text = if (listening) "正在等待浏览器扩展连接…" else "监听未开启",
                    color = if (listening) P.TealBright else P.TextPrimary,
                    fontSize = 19.sp,
                    fontWeight = FontWeight.ExtraBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Spacer(Modifier.height(2.dp))
                Text(
                    text = if (listening) {
                        "在电脑扩展弹窗里填下面任意一个 IP"
                    } else {
                        "点右下角「开始监听」重新开启 ${Protocol.HTTP_PORT} 端口"
                    },
                    color = P.TextSecondary,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
        Spacer(Modifier.height(10.dp))

        val addrs = state.extAddresses
        if (addrs.isEmpty()) {
            Column(
                modifier = Modifier.fillMaxWidth().weight(1f),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Text(
                    text = "未找到局域网地址",
                    color = P.TextPrimary,
                    fontSize = 19.sp,
                    fontWeight = FontWeight.ExtraBold
                )
                Spacer(Modifier.height(4.dp))
                Text(
                    text = if (listening) "请先连接 Wi-Fi：手机和电脑要在同一个局域网，地址会自动出现。"
                    else "开启监听并连接 Wi-Fi 后，这里会显示手机地址。",
                    color = P.TextSecondary,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium,
                    lineHeight = 18.sp
                )
            }
        } else {
            Column(
                modifier = Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                addrs.forEachIndexed { index, ip ->
                    AddressRow(
                        ip = ip,
                        primary = index == 0,
                        copied = copied == ip,
                        onCopy = { onCopy(ip) }
                    )
                }
            }
        }
        Spacer(Modifier.height(8.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = "反向连接 · 端口 ${Protocol.HTTP_PORT}",
                color = P.TextMuted,
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                modifier = Modifier.weight(1f)
            )
            Spacer(Modifier.width(8.dp))
            if (listening) {
                PillButton(
                    text = "刷新地址",
                    onClick = onRefresh,
                    style = PillStyle.Ghost,
                    height = 42.dp,
                    fontSize = 15.sp,
                    minWidth = 104.dp,
                    desc = "刷新手机在局域网里的地址"
                )
            } else {
                PillButton(
                    text = "开始监听",
                    onClick = onStart,
                    style = PillStyle.Primary,
                    height = 44.dp,
                    fontSize = 16.sp,
                    minWidth = 124.dp,
                    desc = "开始监听 ${Protocol.HTTP_PORT} 端口，等待浏览器扩展连接"
                )
            }
        }
    }
}

/** 单个手机地址行：大字等宽显示「IP:端口」，整行可点复制。 */
@Composable
private fun AddressRow(ip: String, primary: Boolean, copied: Boolean, onCopy: () -> Unit) {
    val shape = RoundedCornerShape(16.dp)
    // 扩展弹窗里端口可省略（默认 8765），行内只放大写 IP，窄屏也不会被截断
    val addr = "$ip:${Protocol.HTTP_PORT}"
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(62.dp)
            .clip(shape)
            .background(if (primary) P.NeutralBottom else P.TimelineCard)
            .border(
                width = if (primary) 1.5.dp else 1.dp,
                color = if (primary) P.Amber.copy(alpha = 0.8f) else P.CardBorder,
                shape = shape
            )
            .clickable(role = Role.Button, onClickLabel = "复制地址 $addr", onClick = onCopy)
            .padding(start = 14.dp, end = 8.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(Modifier.weight(1f)) {
            Text(
                text = ip,
                color = if (primary) P.AmberBright else P.TextPrimary,
                fontSize = 23.sp,
                fontWeight = FontWeight.Black,
                fontFamily = FontFamily.Monospace,
                letterSpacing = 0.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Spacer(Modifier.height(2.dp))
            Text(
                text = if (primary) "推荐填这个 · 端口默认 ${Protocol.HTTP_PORT}" else "备用地址 · 连不上时换这个",
                color = P.TextMuted,
                fontSize = 11.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
        Spacer(Modifier.width(8.dp))
        PillButton(
            text = if (copied) "已复制" else "复制",
            onClick = onCopy,
            style = PillStyle.Soft,
            height = 40.dp,
            fontSize = 14.sp,
            minWidth = 64.dp,
            desc = if (copied) "已复制地址 $addr" else "复制地址 $addr"
        )
    }
}

/** 右卡：在电脑浏览器上加载扩展的三步指引。 */
@Composable
private fun ExtensionGuideCard(modifier: Modifier = Modifier) {
    val shape = RoundedCornerShape(20.dp)
    Column(
        modifier = modifier
            .background(P.Card, shape)
            .border(1.dp, P.CardBorder, shape)
            .padding(horizontal = 16.dp, vertical = 12.dp)
    ) {
        Text("怎么连？", color = P.TextPrimary, fontSize = 18.sp, fontWeight = FontWeight.ExtraBold)
        Spacer(Modifier.height(8.dp))
        PairStep(1, "Chrome / Edge 打开 chrome://extensions ，开启「开发者模式」")
        PairStep(2, "点「加载已解压的扩展程序」，选择 extension 文件夹")
        PairStep(3, "点工具栏的幕控图标，填入左边的 IP 并保存")
        Spacer(Modifier.weight(1f))
        Row(verticalAlignment = Alignment.Top) {
            Box(
                Modifier.padding(top = 5.dp).size(7.dp).background(P.Green, CircleShape)
            )
            Spacer(Modifier.width(8.dp))
            Text(
                text = "连上后手机自动播报，电脑免安装",
                color = P.TextSecondary,
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium,
                lineHeight = 17.sp,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f)
            )
        }
    }
}

@Composable
private fun PairStep(index: Int, text: String) {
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
