package com.mukong.remote

import android.app.Application
import android.content.Context
import android.os.Build
import android.os.SystemClock
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.mukong.remote.feedback.Feedback
import com.mukong.remote.net.DeviceDiscovery
import com.mukong.remote.net.RemoteClient
import com.mukong.remote.net.ServerEvent
import com.mukong.remote.protocol.DiscoveredDevice
import com.mukong.remote.protocol.ManualAddress
import com.mukong.remote.protocol.MediaState
import com.mukong.remote.protocol.Protocol
import com.mukong.remote.protocol.speakSeconds
import com.mukong.remote.protocol.speakTime
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlin.math.abs

enum class ConnectionPhase { SETUP, CONNECTING, CONNECTED, RECONNECTING }

data class UiState(
    val phase: ConnectionPhase = ConnectionPhase.SETUP,
    val devices: List<DiscoveredDevice> = emptyList(),
    val scanning: Boolean = false,
    val connectingName: String = "",
    val connectingAddress: String = "",
    val connectedName: String = "",
    val connectedHost: String = "",
    val connectError: String? = null,
    val media: MediaState = MediaState.EMPTY,
    val stepSeconds: Int = Protocol.DEFAULT_STEP,
    val speechEnabled: Boolean = true
)

class RemoteViewModel(application: Application) : AndroidViewModel(application) {

    private val prefs = application.getSharedPreferences("mukong_prefs", Context.MODE_PRIVATE)
    private val feedback = Feedback(application)
    private val discovery = DeviceDiscovery(application)

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    private var client: RemoteClient? = null
    private var attemptToken = 0
    private var targetHost: String? = null
    private var targetPort: Int = Protocol.HTTP_PORT
    private var targetName: String = ""
    private var scanJob: Job? = null
    private var reconnectJob: Job? = null
    private var lastBoundaryNotifyAt = 0L
    private var lastBoundaryWasBackward = true
    private var optimisticPausedUntil = 0L
    private var optimisticPositionUntil = 0L

    private val deviceName: String =
        (Build.MODEL ?: "安卓手机").trim().ifBlank { "安卓手机" }.take(40)

    init {
        val savedStep = prefs.getInt("step", Protocol.DEFAULT_STEP).let { if (it in Protocol.STEPS) it else Protocol.DEFAULT_STEP }
        val savedSpeech = prefs.getBoolean("speech", true)
        feedback.setSpeechEnabled(savedSpeech)
        _uiState.value = UiState(stepSeconds = savedStep, speechEnabled = savedSpeech)

        val savedHost = prefs.getString("host", "").orEmpty()
        val savedPort = prefs.getInt("port", Protocol.HTTP_PORT)
        val savedName = prefs.getString("name", "").orEmpty()
        if (savedHost.isNotBlank() && savedPort in 1..65535) {
            // 自动连接上次的电脑；失败后回到设备选择页并自动扫描
            targetHost = savedHost
            targetPort = savedPort
            targetName = savedName.ifBlank { savedHost }
            _uiState.update {
                it.copy(
                    phase = ConnectionPhase.CONNECTING,
                    connectingName = targetName,
                    connectingAddress = "$savedHost:$savedPort"
                )
            }
            openSocket()
        } else {
            startScanning(clear = true)
        }
    }

    /* ── 扫描与连接管理 ─────────────────── */

    private fun startScanning(clear: Boolean) {
        scanJob?.cancel()
        scanJob = null
        _uiState.update {
            it.copy(scanning = true, devices = if (clear) emptyList() else it.devices)
        }
        scanJob = viewModelScope.launch {
            while (isActive) {
                val found = discovery.scanOnce(1500L)
                if (found.isNotEmpty()) {
                    _uiState.update { st ->
                        val merged = LinkedHashMap<String, DiscoveredDevice>()
                        found.forEach { merged[it.key] = it }
                        st.devices.forEach { old -> if (!merged.containsKey(old.key)) merged[old.key] = old }
                        st.copy(
                            scanning = true,
                            devices = merged.values.sortedWith(
                                compareBy<DiscoveredDevice> { it.name.lowercase() }.thenBy { it.host }
                            )
                        )
                    }
                } else {
                    _uiState.update { it.copy(scanning = true) }
                }
                delay(250)
            }
        }
    }

    private fun stopScanning() {
        scanJob?.cancel()
        scanJob = null
        _uiState.update { it.copy(scanning = false) }
    }

    private fun openSocket() {
        val host = targetHost ?: return
        val port = targetPort
        val token = ++attemptToken
        client?.close()
        val socket = RemoteClient(host, port, object : RemoteClient.Listener {
            override fun onEvent(c: RemoteClient, event: ServerEvent) {
                viewModelScope.launch(Dispatchers.Main.immediate) {
                    if (token != attemptToken) return@launch
                    handleEvent(event)
                }
            }

            override fun onClosed(c: RemoteClient, reason: String?) {
                viewModelScope.launch(Dispatchers.Main.immediate) {
                    if (token != attemptToken) return@launch
                    handleSocketClosed(reason)
                }
            }
        })
        client = socket
        socket.connect()
    }

    private fun handleEvent(event: ServerEvent) {
        when (event) {
            is ServerEvent.Opened -> {
                client?.sendHello(deviceName)
            }

            is ServerEvent.Welcome -> {
                val previous = _uiState.value.phase
                if (previous != ConnectionPhase.CONNECTED) {
                    val host = targetHost.orEmpty()
                    val name = event.serverName.ifBlank { targetName.ifBlank { host } }
                    reconnectJob?.cancel()
                    reconnectJob = null
                    prefs.edit()
                        .putString("host", host)
                        .putInt("port", targetPort)
                        .putString("name", name)
                        .apply()
                    stopScanning()
                    optimisticPausedUntil = 0L
                    optimisticPositionUntil = 0L
                    _uiState.update {
                        it.copy(
                            phase = ConnectionPhase.CONNECTED,
                            connectedName = name,
                            connectedHost = host,
                            connectingName = "",
                            connectingAddress = "",
                            connectError = null,
                            media = event.state ?: it.media
                        )
                    }
                    feedback.connected()
                    feedback.speak(if (previous == ConnectionPhase.RECONNECTING) "已重新连接" else "已连接 $name")
                } else if (event.state != null) {
                    _uiState.update { it.copy(media = mergeIncoming(it.media, event.state)) }
                }
            }

            is ServerEvent.State -> {
                _uiState.update { st ->
                    if (st.phase == ConnectionPhase.CONNECTED) st.copy(media = mergeIncoming(st.media, event.state)) else st
                }
            }

            is ServerEvent.AckEvent -> handleAck(event)
            is ServerEvent.ErrorEvent -> {
                // 协议级错误：静默忽略，下一次状态推送会纠正界面
            }
        }
    }

    /**
     * 合并服务端状态与本地乐观更新：在乐观窗口内保留本地的暂停/位置，
     * 避免刚按下按钮时被在途的旧状态回拉造成进度条或图标闪动。
     */
    private fun mergeIncoming(previous: MediaState, incoming: MediaState): MediaState {
        val now = SystemClock.elapsedRealtime()
        val holdPaused = now < optimisticPausedUntil && previous.paused != null
        val holdPosition = now < optimisticPositionUntil && previous.timelineKnown && incoming.timelineKnown
        if (!holdPaused && !holdPosition) return incoming
        var merged = incoming
        if (holdPaused) merged = merged.copy(paused = previous.paused)
        if (holdPosition) {
            merged = merged.copy(position = previous.position, receivedAtElapsedMs = previous.receivedAtElapsedMs)
        }
        return merged
    }

    private fun handleAck(event: ServerEvent.AckEvent) {
        if (_uiState.value.phase != ConnectionPhase.CONNECTED) return
        val ack = event.ack
        when {
            ack.boundary -> {
                feedback.boundary()
                val fallback = when (ack.action) {
                    Protocol.ACTION_SEEK_REL, Protocol.ACTION_SEEK_ABS -> if (lastBoundaryWasBackward) "已经到开头了" else "已经到结尾了"
                    Protocol.ACTION_PREV -> "已经是第一个了"
                    Protocol.ACTION_NEXT -> "已经是最后一个了"
                    else -> "已经到边界了"
                }
                feedback.speak(ack.message.ifBlank { fallback })
            }
            !ack.ok -> {
                feedback.error()
                feedback.speak(ack.message.ifBlank { "操作失败" }.take(48))
            }
        }
    }

    private fun handleSocketClosed(reason: String?) {
        val phase = _uiState.value.phase
        client = null
        when (phase) {
            ConnectionPhase.CONNECTED -> {
                _uiState.update { it.copy(phase = ConnectionPhase.RECONNECTING) }
                feedback.disconnected()
                feedback.speak("连接已断开，正在重连")
                scheduleReconnect(350)
            }

            ConnectionPhase.CONNECTING -> {
                val name = targetName.ifBlank { targetHost.orEmpty() }
                val message = "无法连接「$name」（${targetHost.orEmpty()}:$targetPort）。请确认电脑端幕控已打开、手机与电脑在同一 Wi-Fi，然后重试。"
                _uiState.update {
                    it.copy(
                        phase = ConnectionPhase.SETUP,
                        connectingName = "",
                        connectingAddress = "",
                        connectError = message,
                        media = MediaState.EMPTY
                    )
                }
                feedback.error()
                feedback.speak("连接失败")
                startScanning(clear = false)
            }

            ConnectionPhase.RECONNECTING -> {
                scheduleReconnect(1500)
            }

            ConnectionPhase.SETUP -> Unit
        }
    }

    private fun scheduleReconnect(delayMs: Long) {
        reconnectJob?.cancel()
        reconnectJob = viewModelScope.launch {
            delay(delayMs)
            if (_uiState.value.phase == ConnectionPhase.RECONNECTING) {
                openSocket()
            }
        }
    }

    // 设备选择页

    fun connectToDevice(device: DiscoveredDevice) {
        if (_uiState.value.phase != ConnectionPhase.SETUP) return
        feedback.tick()
        connectToAddress(device.host, device.port, device.name)
    }

    fun connectManual(address: ManualAddress) {
        if (_uiState.value.phase != ConnectionPhase.SETUP) return
        feedback.tick()
        connectToAddress(address.host, address.port, address.host)
    }

    private fun connectToAddress(host: String, port: Int, name: String) {
        stopScanning()
        targetHost = host
        targetPort = port
        targetName = name
        _uiState.update {
            it.copy(
                phase = ConnectionPhase.CONNECTING,
                connectingName = name,
                connectingAddress = "$host:$port",
                connectError = null,
                media = MediaState.EMPTY
            )
        }
        openSocket()
    }

    fun cancelConnecting() {
        if (_uiState.value.phase != ConnectionPhase.CONNECTING) return
        attemptToken++
        client?.close()
        client = null
        reconnectJob?.cancel()
        reconnectJob = null
        feedback.tick()
        _uiState.update {
            it.copy(
                phase = ConnectionPhase.SETUP,
                connectingName = "",
                connectingAddress = "",
                media = MediaState.EMPTY,
                scanning = false
            )
        }
        startScanning(clear = true)
    }

    fun restartScan() {
        if (_uiState.value.phase != ConnectionPhase.SETUP) return
        feedback.tick()
        _uiState.update { it.copy(devices = emptyList(), scanning = true, connectError = null) }
        startScanning(clear = true)
    }

    fun clearConnectError() {
        _uiState.update { it.copy(connectError = null) }
    }

    // 断线覆盖层 / 主动断开

    fun reconnectNow() {
        if (_uiState.value.phase != ConnectionPhase.RECONNECTING) return
        feedback.tick()
        reconnectJob?.cancel()
        reconnectJob = null
        openSocket()
    }

    fun disconnectToSetup() {
        attemptToken++
        reconnectJob?.cancel()
        reconnectJob = null
        client?.close()
        client = null
        _uiState.update {
            it.copy(
                phase = ConnectionPhase.SETUP,
                connectingName = "",
                connectingAddress = "",
                connectError = null,
                media = MediaState.EMPTY,
                scanning = false
            )
        }
        feedback.tick()
        startScanning(clear = true)
    }

    // 设置

    fun cycleStep() {
        val steps = Protocol.STEPS
        val current = _uiState.value.stepSeconds
        val index = steps.indexOf(current).let { if (it < 0) 1 else it }
        val next = steps[(index + 1) % steps.size]
        prefs.edit().putInt("step", next).apply()
        _uiState.update { it.copy(stepSeconds = next) }
        feedback.tick()
        feedback.speak("步长 $next 秒")
    }

    fun toggleSpeech() {
        val next = !_uiState.value.speechEnabled
        prefs.edit().putBoolean("speech", next).apply()
        _uiState.update { it.copy(speechEnabled = next) }
        if (next) {
            feedback.setSpeechEnabled(true)
            feedback.tick()
            feedback.speak("语音提示已开启")
        } else {
            feedback.setSpeechEnabled(false)
            feedback.doublePulse()
        }
    }

    /* ── 盲操指令 ───────────────────────── */

    fun playPause() {
        val st = _uiState.value
        if (st.phase != ConnectionPhase.CONNECTED) return
        val m = st.media
        if (!m.hasMedia) {
            feedback.boundary()
            feedback.speak("还无法控制视频")
            return
        }
        // paused=true 表示当前暂停 → 按下后播放；false 或 null（未知，按正在播放处理）→ 按下后暂停
        val targetPaused = m.paused != true
        val now = SystemClock.elapsedRealtime()
        optimisticPausedUntil = now + 700
        optimisticPositionUntil = now + 700
        _uiState.update { it.copy(media = m.copy(paused = targetPaused, receivedAtElapsedMs = now)) }
        feedback.press()
        feedback.speak(if (targetPaused) "暂停" else "播放")
        client?.sendPlayPause()
    }

    /**
     * 快退 / 快进固定步长。
     * @param repeat 长按连发时为 true，只给轻触觉，不重复播报
     */
    fun seekBy(deltaSeconds: Double, repeat: Boolean = false) {
        val st = _uiState.value
        if (st.phase != ConnectionPhase.CONNECTED) return
        val m = st.media
        if (!m.hasMedia || !m.supportsSeekRel) {
            if (!repeat) {
                feedback.boundary()
                feedback.speak("还无法控制视频")
            }
            return
        }
        val now = SystemClock.elapsedRealtime()
        if (m.timelineKnown) {
            val current = m.effectivePosition(now)
            val limit = (m.duration - 0.05).coerceAtLeast(0.0)
            val target = (current + deltaSeconds).coerceIn(0.0, limit)
            if (abs(target - current) < 0.03) {
                optimisticPositionUntil = now + 450
                _uiState.update { it.copy(media = m.copy(position = target, receivedAtElapsedMs = now)) }
                notifyBoundary(backward = deltaSeconds < 0, repeat = repeat, now = now)
                return
            }
            optimisticPositionUntil = now + 650
            _uiState.update { it.copy(media = m.copy(position = target, receivedAtElapsedMs = now)) }
        }
        if (repeat) {
            feedback.dragTick()
        } else {
            feedback.press()
            feedback.speak(
                if (deltaSeconds < 0) "快退 ${speakSeconds(deltaSeconds)}" else "快进 ${speakSeconds(deltaSeconds)}"
            )
        }
        client?.sendSeekRelative(deltaSeconds)
    }

    /** 时间轴绝对定位（已知时长）。announce=true 用于松手/点击落点，false 用于拖动预览。 */
    fun seekAbsolute(positionSeconds: Double, announce: Boolean) {
        val st = _uiState.value
        if (st.phase != ConnectionPhase.CONNECTED) return
        val m = st.media
        if (!m.hasMedia || !m.supportsTimeline || !m.timelineKnown) {
            if (announce) {
                feedback.boundary()
                feedback.speak(if (!m.hasMedia) "还无法控制视频" else "当前无法定位进度")
            }
            return
        }
        val limit = (m.duration - 0.05).coerceAtLeast(0.0)
        val target = positionSeconds.coerceIn(0.0, limit)
        val now = SystemClock.elapsedRealtime()
        optimisticPositionUntil = now + 650
        _uiState.update { it.copy(media = m.copy(position = target, receivedAtElapsedMs = now)) }
        if (announce) {
            feedback.press()
            feedback.speak("定位到 ${speakTime(target)}")
        }
        client?.sendSeekAbsolute(target)
    }

    /** 时间轴未知（键盘模式）时，盲拖产生的相对快进/快退增量。 */
    fun scrubRelative(deltaSeconds: Double) {
        val st = _uiState.value
        if (st.phase != ConnectionPhase.CONNECTED) return
        val m = st.media
        if (!m.hasMedia || !m.supportsSeekRel) return
        if (abs(deltaSeconds) < 0.05) return
        client?.sendSeekRelative(deltaSeconds)
    }

    /** 相对盲拖松手后的总结果播报。 */
    fun finishScrubRelative(totalDeltaSeconds: Double) {
        if (_uiState.value.phase != ConnectionPhase.CONNECTED) return
        if (abs(totalDeltaSeconds) >= 0.5) {
            feedback.tick()
            feedback.speak(
                if (totalDeltaSeconds > 0) "已快进 ${speakSeconds(totalDeltaSeconds)}"
                else "已快退 ${speakSeconds(totalDeltaSeconds)}"
            )
        } else {
            feedback.softTick()
        }
    }

    fun prevEpisode() = stepEpisode(previous = true)

    fun nextEpisode() = stepEpisode(previous = false)

    private fun stepEpisode(previous: Boolean) {
        val st = _uiState.value
        if (st.phase != ConnectionPhase.CONNECTED) return
        if (!st.media.hasMedia) {
            feedback.boundary()
            feedback.speak("还无法控制视频")
            return
        }
        feedback.doublePulse()
        feedback.speak(if (previous) "上一集" else "下一集")
        if (previous) client?.sendPrev() else client?.sendNext()
    }

    fun dragStart() = feedback.softTick()

    fun dragTick() = feedback.dragTick()

    private fun notifyBoundary(backward: Boolean, repeat: Boolean, now: Long) {
        if (repeat && now - lastBoundaryNotifyAt < 900) return
        lastBoundaryNotifyAt = now
        lastBoundaryWasBackward = backward
        feedback.boundary()
        feedback.speak(if (backward) "已经到开头了" else "已经到结尾了")
    }

    override fun onCleared() {
        super.onCleared()
        attemptToken++
        reconnectJob?.cancel()
        scanJob?.cancel()
        client?.close()
        client = null
        feedback.shutdown()
    }
}
