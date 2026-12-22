package com.mukong.remote.net

import com.mukong.remote.protocol.Ack
import com.mukong.remote.protocol.MediaState
import com.mukong.remote.protocol.Protocol
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * 纯扩展模式的手机端传输层：手机在本机监听 WebSocket 端口，浏览器扩展作为客户端反向连入。
 *
 * 协议与电脑面板模式完全同构，只是方向反过来：
 *  - 扩展 → 手机：`hello`（浏览器名）、`state`（视频状态）、`ack`（指令结果）、`pong`；
 *  - 手机 → 扩展：`welcome`（手机信息）、`cmd`（指令）、`pong`；
 *  - 对扩展侧产出的 [ServerEvent] 与 [RemoteClient] 相同，供 ViewModel 复用同一套状态机。
 *
 * 单活动会话：新的 `hello` 连接会替换旧连接（旧连接收到 4001 关闭）；`stop()` 不会回调 onClosed。
 */
class ExtensionServer(
    requestedPort: Int,
    private val phoneName: String,
    private val version: String,
    private val now: () -> Long,
    private val listener: Listener
) {
    interface Listener {
        fun onEvent(event: ServerEvent)
        fun onClosed(reason: String?)
    }

    private val ws = WsServer(
        requestedPort = requestedPort,
        healthJson = {
            JSONObject()
                .put("ok", true)
                .put("app", "mukong-android")
                .put("mode", "extension")
                .put("version", version)
                .put("port", port)
                .toString()
        },
        listener = object : WsServer.Listener {
            override fun onOpen(session: WsServer.Session) = Unit
            override fun onMessage(session: WsServer.Session, text: String) = handleMessage(session, text)
            override fun onClosed(session: WsServer.Session, reason: String?) = handleClosed(session, reason)
        }
    )

    private val sessionId: String = "s-" + UUID.randomUUID().toString().replace("-", "").take(8)
    private val counter = AtomicInteger(0)

    @Volatile
    private var active: WsServer.Session? = null

    @Volatile
    private var activeName: String = ""

    private var pinger: ScheduledExecutorService? = null

    /**
     * 指令发送专用单线程：ViewModel 在主线程调用 send*，socket 写入与 flush 全部转移到本线程，
     * 避免 Wi-Fi/TCP 发送缓冲阻塞时把手机主线程（输入、动画）一起卡住；单线程保证指令顺序。
     */
    @Volatile
    private var sender: ExecutorService? = null

    @Volatile
    var listening: Boolean = false
        private set

    val port: Int get() = ws.port
    val lastError: String? get() = ws.lastError
    val activeNameForTest: String get() = activeName

    fun start(): Boolean {
        if (!ws.start()) {
            listening = false
            return false
        }
        listening = true
        val ex = Executors.newSingleThreadScheduledExecutor { r ->
            Thread(r, "mk-ext-ping").apply { isDaemon = true }
        }
        ex.scheduleWithFixedDelay(
            { runCatching { active?.ping() } },
            PING_INTERVAL_MS,
            PING_INTERVAL_MS,
            TimeUnit.MILLISECONDS
        )
        pinger = ex
        sender = Executors.newSingleThreadExecutor { r ->
            Thread(r, "mk-ext-send").apply { isDaemon = true }
        }
        return true
    }

    fun stop() {
        listening = false
        pinger?.shutdownNow()
        pinger = null
        sender?.shutdownNow()
        sender = null
        val s = active
        active = null
        activeName = ""
        runCatching { s?.close(1001, "服务停止") }
        ws.stop()
    }

    /* ── 发送指令（给 ViewModel 调用） ───────────────────── */

    fun sendPlayPause(): Boolean = sendCommand(Protocol.ACTION_PLAY_PAUSE)

    fun sendSeekRelative(deltaSeconds: Double): Boolean =
        sendCommand(Protocol.ACTION_SEEK_REL, delta = deltaSeconds)

    fun sendSeekAbsolute(positionSeconds: Double): Boolean =
        sendCommand(Protocol.ACTION_SEEK_ABS, position = positionSeconds)

    fun sendPrev(): Boolean = sendCommand(Protocol.ACTION_PREV)

    fun sendNext(): Boolean = sendCommand(Protocol.ACTION_NEXT)

    /** 设置音量（百分比 0–100，超出范围夹紧）。 */
    fun sendVolumeAbsolute(level: Double): Boolean =
        sendCommand(
            Protocol.ACTION_VOLUME_ABS,
            level = level.coerceIn(Protocol.VOLUME_MIN.toDouble(), Protocol.VOLUME_MAX.toDouble())
        )

    private fun sendCommand(
        action: String,
        delta: Double? = null,
        position: Double? = null,
        level: Double? = null
    ): Boolean {
        val s = active ?: return false
        if (!s.isOpen) return false
        return try {
            val msg = JSONObject()
                .put("type", "cmd")
                .put("id", "c-${now()}-${counter.incrementAndGet()}")
                .put("action", action)
            if (delta != null) msg.put("delta", delta)
            if (position != null) msg.put("position", position)
            if (level != null) msg.put("level", level)
            val text = msg.toString()
            val ex = sender
            if (ex == null) {
                return s.send(text)
            }
            // 入队即返回；写 socket / flush 在发送线程完成
            ex.execute { if (s.isOpen) runCatching { s.send(text) } }
            true
        } catch (_: Exception) {
            false
        }
    }

    /* ── 接收扩展消息 ───────────────────────────────────── */

    private fun handleMessage(session: WsServer.Session, text: String) {
        val obj = try {
            JSONObject(text)
        } catch (_: Exception) {
            return
        }
        when (obj.optString("type")) {
            "hello" -> onHello(session, obj)
            "state" -> {
                if (session !== active) return
                val stObj = obj.optJSONObject("state") ?: return
                val parsed = runCatching { MediaState.parse(stObj, now()) }.getOrNull() ?: return
                listener.onEvent(ServerEvent.State(parsed))
            }
            "ack" -> {
                if (session !== active) return
                val ack = Ack(
                    id = obj.optString("id", ""),
                    ok = obj.optBoolean("ok", false),
                    action = obj.optString("action", ""),
                    via = obj.optString("via", ""),
                    boundary = obj.optBoolean("boundary", false),
                    message = obj.optString("message", "").take(120)
                )
                listener.onEvent(ServerEvent.AckEvent(ack))
            }
            "ping" -> {
                if (session === active) {
                    runCatching {
                        session.send(JSONObject().put("type", "pong").put("t", obj.opt("t") ?: 0L).toString())
                    }
                }
            }
            else -> Unit
        }
    }

    private fun onHello(session: WsServer.Session, obj: JSONObject) {
        val previous = active
        val isNew = previous !== session
        if (previous != null && previous !== session) {
            active = null
            runCatching { previous.close(4001, "被新连接替换") }
        }
        active = session
        val name = sanitizeName(obj.optString("name", ""))
        activeName = name
        val platform = obj.optString("platform", "").take(20)

        val welcome = JSONObject()
            .put("type", "welcome")
            .put("session", sessionId)
            .put(
                "server",
                JSONObject()
                    .put("name", phoneName)
                    .put("platform", "android")
                    .put("version", version)
            )
        runCatching { session.send(welcome.toString()) }

        if (isNew) {
            listener.onEvent(
                ServerEvent.Welcome(
                    serverName = name,
                    platform = platform,
                    state = null,
                    remote = session.remote
                )
            )
        }
    }

    private fun handleClosed(session: WsServer.Session, reason: String?) {
        if (session === active) {
            active = null
            listener.onClosed(reason ?: "连接已断开")
        }
    }

    private fun sanitizeName(raw: String): String {
        val cleaned = raw.replace(Regex("[\\r\\n\\t]"), " ").trim().take(40)
        return cleaned.ifBlank { "浏览器扩展" }
    }

    companion object {
        private const val PING_INTERVAL_MS = 12_000L
    }
}
