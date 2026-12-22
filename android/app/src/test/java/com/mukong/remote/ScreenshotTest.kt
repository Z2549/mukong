package com.mukong.remote

import android.app.Application
import android.os.SystemClock
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.test.core.app.ApplicationProvider
import com.github.takahirom.roborazzi.captureRoboImage
import com.mukong.remote.protocol.DiscoveredDevice
import com.mukong.remote.protocol.MediaState
import com.mukong.remote.ui.ConnectedScreen
import com.mukong.remote.ui.ConnectingOverlay
import com.mukong.remote.ui.MuKongTheme
import com.mukong.remote.ui.ReconnectingOverlay
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/**
 * 无需模拟器的界面截图测试：Robolectric 原生图形 + Compose captureToImage。
 * 运行：./gradlew :app:testDebugUnitTest --tests "com.mukong.remote.ScreenshotTest"
 * 图片输出到 app/build/screenshots（可用环境变量 MUKONG_SHOT_DIR 覆盖）。
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w800dp-h360dp-land-xxhdpi")
class ScreenshotTest {

    @get:Rule
    val compose = createComposeRule()

    private val outDir: File by lazy {
        File(System.getenv("MUKONG_SHOT_DIR") ?: System.getProperty("mukong.shot.dir") ?: "build/screenshots").apply { mkdirs() }
    }

    private fun shoot(name: String) {
        // 没有接入 Roborazzi Gradle 插件时，用系统属性显式开启“录制”模式
        System.setProperty("roborazzi.test.record", "true")
        System.setProperty("roborazzi.record", "true")
        compose.waitForIdle()
        compose.onRoot().captureRoboImage(File(outDir, "$name.png"))
    }

    /** 截图只渲染传入的 UiState：不启动监听/扫描，避免测试间抢占端口与遗留线程。 */
    private fun vm(): RemoteViewModel =
        RemoteViewModel(ApplicationProvider.getApplicationContext<Application>(), autoStart = false)

    private fun setScreen(content: @Composable () -> Unit) {
        compose.setContent {
            MuKongTheme {
                Box(Modifier.fillMaxSize()) { content() }
            }
        }
    }

    private fun playingBrowser(): MediaState = MediaState(
        source = "browser",
        sourceLabel = "浏览器 (Chrome)",
        title = "【幕后纪录】第 12 集 大结局",
        detail = "www.bilibili.com",
        hasMedia = true,
        paused = false,
        duration = 2712.0,
        position = 962.0,
        supportsSeekRel = true,
        supportsSeekAbs = true,
        supportsPrevNext = false,
        supportsTimeline = true,
        volume = 62,
        supportsVolume = true,
        receivedAtElapsedMs = SystemClock.elapsedRealtime(),
        rev = 12
    )

    private val devices = listOf(
        DiscoveredDevice("mac-01", "客厅的 MacBook Pro", "macos", "192.168.31.22", 8765),
        DiscoveredDevice("win-02", "书房台式机", "windows", "192.168.31.40", 8765),
        DiscoveredDevice("mac-03", "卧室 Mac mini", "macos", "192.168.31.57", 8765)
    )

    // ── 设备选择页 ─────────────────────────────

    @Test
    fun setupWithDevices() {
        val model = vm()
        val state = UiState(
            phase = ConnectionPhase.SETUP,
            devices = devices,
            scanning = true,
            stepSeconds = 10,
            speechEnabled = true
        )
        setScreen { MuKongApp(state = state, vm = model) }
        shoot("01-setup-devices")
    }

    @Test
    fun setupEmpty() {
        val model = vm()
        val state = UiState(phase = ConnectionPhase.SETUP, scanning = true)
        setScreen { MuKongApp(state = state, vm = model) }
        shoot("02-setup-empty")
    }

    @Test
    fun setupConnectError() {
        val model = vm()
        val state = UiState(
            phase = ConnectionPhase.SETUP,
            devices = devices.take(2),
            scanning = true,
            connectError = "无法连接「客厅的 MacBook Pro」（192.168.31.22:8765）。请确认电脑端幕控已打开、手机与电脑在同一 Wi-Fi，然后重试。"
        )
        setScreen { MuKongApp(state = state, vm = model) }
        shoot("03-setup-error")
    }

    // ── 主控页 ────────────────────────────────

    @Test
    fun connectedPlaying() {
        val model = vm()
        val state = UiState(
            phase = ConnectionPhase.CONNECTED,
            connectedName = "客厅的 MacBook Pro",
            connectedHost = "192.168.31.22",
            media = playingBrowser(),
            stepSeconds = 10,
            speechEnabled = true
        )
        setScreen { MuKongApp(state = state, vm = model) }
        shoot("04-connected-playing")
    }

    @Test
    fun connectedPausedOnSmallPhone() {
        val model = vm()
        val state = UiState(
            phase = ConnectionPhase.CONNECTED,
            connectedName = "书房台式机",
            connectedHost = "192.168.31.40",
            media = playingBrowser().copy(
                paused = true,
                source = "vlc",
                sourceLabel = "VLC 播放器",
                supportsVolume = false,
                volume = 62
            ),
            stepSeconds = 30,
            speechEnabled = true
        )
        setScreen { MuKongApp(state = state, vm = model) }
        shoot("05-connected-paused-step30")
    }

    @Test
    @Config(sdk = [34], qualifiers = "w640dp-h320dp-land-xxhdpi")
    fun connectedCompactScreen() {
        val model = vm()
        val state = UiState(
            phase = ConnectionPhase.CONNECTED,
            connectedName = "客厅的 MacBook Pro",
            connectedHost = "192.168.31.22",
            media = playingBrowser(),
            stepSeconds = 5,
            speechEnabled = false
        )
        setScreen { MuKongApp(state = state, vm = model) }
        shoot("06-connected-compact-640x320")
    }

    @Test
    fun connectedKeyboardFallback() {
        val model = vm()
        val media = MediaState(
            source = "keys",
            sourceLabel = "键盘 / 媒体键",
            title = "通用播放器",
            detail = "PotPlayer",
            hasMedia = true,
            paused = null,
            duration = 0.0,
            position = 0.0,
            supportsSeekRel = true,
            supportsSeekAbs = false,
            supportsPrevNext = true,
            supportsTimeline = false,
            receivedAtElapsedMs = SystemClock.elapsedRealtime()
        )
        val state = UiState(
            phase = ConnectionPhase.CONNECTED,
            connectedName = "书房台式机",
            connectedHost = "192.168.31.40",
            media = media,
            stepSeconds = 10,
            speechEnabled = true
        )
        setScreen { MuKongApp(state = state, vm = model) }
        shoot("07-connected-keys-blind")
    }

    @Test
    fun connectedIdleNoMedia() {
        val model = vm()
        val state = UiState(
            phase = ConnectionPhase.CONNECTED,
            connectedName = "客厅的 MacBook Pro",
            connectedHost = "192.168.31.22",
            media = MediaState.EMPTY,
            stepSeconds = 10,
            speechEnabled = true
        )
        setScreen { MuKongApp(state = state, vm = model) }
        shoot("08-connected-idle")
    }

    // ── 覆盖层 ────────────────────────────────

    @Test
    fun connectingOverlay() {
        val model = vm()
        val state = UiState(
            phase = ConnectionPhase.CONNECTING,
            devices = devices,
            scanning = false,
            connectingName = "客厅的 MacBook Pro",
            connectingAddress = "192.168.31.22:8765"
        )
        setScreen {
            MuKongApp(state = state.copy(phase = ConnectionPhase.SETUP), vm = model)
            ConnectingOverlay(state = state, onCancel = {})
        }
        shoot("09-connecting-overlay")
    }

    // ── 浏览器扩展模式（v2.0.0）────────────────

    @Test
    fun extensionPairReady() {
        val model = vm()
        val state = UiState(
            phase = ConnectionPhase.SETUP,
            mode = LinkMode.EXTENSION,
            extListening = true,
            extAddresses = listOf("192.168.31.22", "10.24.8.5")
        )
        setScreen { MuKongApp(state = state, vm = model) }
        shoot("11-extension-pair-ready")
    }

    @Test
    fun extensionPairNoWifi() {
        val model = vm()
        val state = UiState(
            phase = ConnectionPhase.SETUP,
            mode = LinkMode.EXTENSION,
            extListening = true,
            extAddresses = emptyList()
        )
        setScreen { MuKongApp(state = state, vm = model) }
        shoot("12-extension-pair-no-address")
    }

    @Test
    fun extensionPairListenError() {
        val model = vm()
        val state = UiState(
            phase = ConnectionPhase.SETUP,
            mode = LinkMode.EXTENSION,
            extListening = false,
            extAddresses = emptyList(),
            extError = "无法监听 8765 端口（Address already in use）。请关闭占用该端口的应用后点「开始监听」重试。"
        )
        setScreen { MuKongApp(state = state, vm = model) }
        shoot("13-extension-pair-listen-error")
    }

    @Test
    fun extensionConnected() {
        val model = vm()
        val media = playingBrowser().copy(
            source = "extension",
            sourceLabel = "浏览器扩展",
            title = "【幕后纪录】第 12 集 大结局",
            detail = "www.bilibili.com"
        )
        val state = UiState(
            phase = ConnectionPhase.CONNECTED,
            mode = LinkMode.EXTENSION,
            connectedName = "Chrome 扩展",
            connectedHost = "192.168.31.22:53124",
            media = media,
            stepSeconds = 10,
            speechEnabled = true
        )
        setScreen { MuKongApp(state = state, vm = model) }
        shoot("14-extension-connected")
    }

    @Test
    @Config(sdk = [34], qualifiers = "w640dp-h320dp-land-xxhdpi")
    fun extensionPairCompact() {
        val model = vm()
        val state = UiState(
            phase = ConnectionPhase.SETUP,
            mode = LinkMode.EXTENSION,
            extListening = true,
            extAddresses = listOf("192.168.31.22")
        )
        setScreen { MuKongApp(state = state, vm = model) }
        shoot("15-extension-pair-compact-640x320")
    }

    @Test
    fun extensionReconnecting() {
        val model = vm()
        val media = playingBrowser().copy(source = "extension", sourceLabel = "浏览器扩展")
        val connected = UiState(
            phase = ConnectionPhase.CONNECTED,
            mode = LinkMode.EXTENSION,
            connectedName = "Chrome 扩展",
            connectedHost = "192.168.31.22:53124",
            media = media,
            stepSeconds = 10
        )
        val reconnecting = connected.copy(phase = ConnectionPhase.RECONNECTING)
        setScreen {
            ConnectedScreen(state = connected, vm = model, modifier = Modifier.fillMaxSize())
            ReconnectingOverlay(state = reconnecting, onReconnectNow = {}, onDisconnect = {})
        }
        shoot("16-extension-reconnecting-overlay")
    }

    @Test
    fun reconnectingOverlay() {
        val model = vm()
        val connected = UiState(
            phase = ConnectionPhase.CONNECTED,
            connectedName = "客厅的 MacBook Pro",
            connectedHost = "192.168.31.22",
            media = playingBrowser(),
            stepSeconds = 10
        )
        val reconnecting = connected.copy(phase = ConnectionPhase.RECONNECTING)
        setScreen {
            ConnectedScreen(state = connected, vm = model, modifier = Modifier.fillMaxSize())
            ReconnectingOverlay(state = reconnecting, onReconnectNow = {}, onDisconnect = {})
        }
        shoot("10-reconnecting-overlay")
    }
}
