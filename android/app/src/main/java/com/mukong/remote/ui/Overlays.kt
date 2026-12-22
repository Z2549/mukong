package com.mukong.remote.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import com.mukong.remote.LinkMode
import com.mukong.remote.UiState
import com.mukong.remote.protocol.Protocol

/** 正在连接电脑时的全屏覆盖层。 */
@Composable
fun ConnectingOverlay(state: UiState, onCancel: () -> Unit, modifier: Modifier = Modifier) {
    Box(
        modifier = modifier.fillMaxSize().background(P.Bg.copy(alpha = 0.94f)).blockTouches(),
        contentAlignment = Alignment.Center
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            RadarPulse(size = 90.dp, color = P.Amber, active = true)
            Spacer(Modifier.width(28.dp))
            Column(Modifier.widthIn(max = 430.dp)) {
                Text(
                    text = "正在连接…",
                    color = P.AmberBright,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.ExtraBold,
                    letterSpacing = 0.14.em
                )
                Spacer(Modifier.height(4.dp))
                Text(
                    text = state.connectingName.ifBlank { state.connectingAddress.ifBlank { "电脑" } },
                    color = P.TextPrimary,
                    fontSize = 36.sp,
                    fontWeight = FontWeight.Black,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Spacer(Modifier.height(2.dp))
                Text(
                    text = state.connectingAddress,
                    color = P.TextSecondary,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.SemiBold
                )
                Spacer(Modifier.height(16.dp))
                PillButton(
                    text = "取消",
                    onClick = onCancel,
                    style = PillStyle.Ghost,
                    height = 48.dp,
                    fontSize = 18.sp,
                    minWidth = 160.dp,
                    desc = "取消连接"
                )
            }
        }
    }
}

/** 连接意外断开、正在自动重连时的全屏覆盖层。 */
@Composable
fun ReconnectingOverlay(
    state: UiState,
    onReconnectNow: () -> Unit,
    onDisconnect: () -> Unit,
    modifier: Modifier = Modifier
) {
    val ext = state.mode == LinkMode.EXTENSION
    val name = state.connectedName.ifBlank { if (ext) "浏览器扩展" else state.connectedHost.ifBlank { "电脑" } }
    Box(
        modifier = modifier.fillMaxSize().background(P.Bg.copy(alpha = 0.955f)).blockTouches(),
        contentAlignment = Alignment.Center
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                RadarPulse(size = 52.dp, color = P.Amber, active = true)
                Spacer(Modifier.width(14.dp))
                Text(
                    text = if (ext) "与浏览器的连接已断开" else "连接已断开",
                    color = P.TextPrimary,
                    fontSize = 32.sp,
                    fontWeight = FontWeight.Black
                )
            }
            Spacer(Modifier.height(8.dp))
            Text(
                text = if (ext) "正在等待浏览器扩展自动重连「$name」…" else "正在自动重连「$name」…",
                color = P.TextSecondary,
                fontSize = 16.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.widthIn(max = 460.dp)
            )
            Spacer(Modifier.height(8.dp))
            if (ext) {
                Text(
                    text = "手机仍在监听 ${Protocol.HTTP_PORT} 端口，扩展连上后自动恢复",
                    color = P.TextMuted,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.widthIn(max = 460.dp)
                )
                Spacer(Modifier.height(14.dp))
            } else {
                Spacer(Modifier.height(18.dp))
            }
            Row(
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                PillButton(
                    text = "立即重试",
                    onClick = onReconnectNow,
                    style = PillStyle.Primary,
                    height = 52.dp,
                    fontSize = 19.sp,
                    minWidth = 170.dp,
                    desc = if (ext) "让浏览器扩展立即重新连接" else "立即重新连接电脑"
                )
                PillButton(
                    text = if (ext) "停止等待" else "断开连接",
                    onClick = onDisconnect,
                    style = PillStyle.Ghost,
                    height = 52.dp,
                    fontSize = 19.sp,
                    minWidth = 150.dp,
                    desc = if (ext) "停止等待并回到扩展配对页" else "断开并回到设备选择"
                )
            }
        }
    }
}
