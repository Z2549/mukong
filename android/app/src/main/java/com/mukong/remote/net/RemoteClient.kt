package com.mukong.remote.net

import android.os.SystemClock
import com.mukong.remote.protocol.Ack
import com.mukong.remote.protocol.MediaState
import com.mukong.remote.protocol.Protocol
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

sealed interface ServerEvent {
    data object Opened : ServerEvent
    data class Welcome(
        val serverName: String,
        val platform: String,
        val state: MediaState?,
        /** 被控端来源 IP（扩展模式下是浏览器所在电脑的局域网地址）。 */
        val remote: String = ""
    ) : ServerEvent
    data class State(val state: MediaState) : ServerEvent
    data class AckEvent(val ack: Ack) : ServerEvent
    data class ErrorEvent(val code: String, val message: String) : ServerEvent
}

/**
 * 手机 → 被控端的 WebSocket 客户端。每个连接实例只负责一次连接尝试，
 * 生命周期由 ViewModel 的 attemptToken 管理。
 */
class RemoteClient(
    private val host: String,
    private val port: Int,
    private val listener: Listener
) {

    interface Listener {
        fun onEvent(client: RemoteClient, event: ServerEvent)
        fun onClosed(client: RemoteClient, reason: String?)
    }

    private val socketRef = AtomicReference<WebSocket?>(null)
    private val counter = AtomicInteger(0)
    private val terminalNotified = AtomicBoolean(false)

    @Volatile
    private var closedByUs = false

    val url: String = "ws://$host:$port${Protocol.WS_PATH}"

    fun connect() {
        val request = Request.Builder().url(url).build()
        val ws = sharedClient.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                if (closedByUs) return
                listener.onEvent(this@RemoteClient, ServerEvent.Opened)
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                if (closedByUs) return
                parseAndDispatch(text)?.let { listener.onEvent(this@RemoteClient, it) }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                runCatching { webSocket.close(1000, null) }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                notifyClosed(reason.ifBlank { "连接已关闭" })
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                notifyClosed(t.message ?: "无法连接到电脑")
            }
        })
        socketRef.set(ws)
    }

    private fun notifyClosed(reason: String?) {
        if (closedByUs) return
        if (terminalNotified.compareAndSet(false, true)) {
            listener.onClosed(this, reason)
        }
    }

    private fun parseAndDispatch(text: String): ServerEvent? {
        val obj = runCatching { JSONObject(text) }.getOrNull() ?: return null
        val now = SystemClock.elapsedRealtime()
        return when (obj.optString("type")) {
            "welcome" -> {
                val server = obj.optJSONObject("server")
                val state = obj.optJSONObject("state")?.let { MediaState.parse(it, now) }
                ServerEvent.Welcome(
                    serverName = server?.optString("name", "").orEmpty(),
                    platform = server?.optString("platform", "").orEmpty(),
                    state = state
                )
            }
            "state" -> obj.optJSONObject("state")?.let { ServerEvent.State(MediaState.parse(it, now)) }
            "ack" -> ServerEvent.AckEvent(
                Ack(
                    id = obj.optString("id", ""),
                    ok = obj.optBoolean("ok", false),
                    action = obj.optString("action", ""),
                    via = obj.optString("via", ""),
                    boundary = obj.optBoolean("boundary", false),
                    message = obj.optString("message", "")
                )
            )
            "error" -> ServerEvent.ErrorEvent(obj.optString("code", ""), obj.optString("message", "被控端返回错误"))
            "pong" -> null
            else -> null
        }
    }

    private fun sendRaw(text: String): Boolean {
        if (closedByUs) return false
        val ws = socketRef.get() ?: return false
        return runCatching { ws.send(text) }.getOrDefault(false)
    }

    fun sendHello(deviceName: String): Boolean {
        val msg = JSONObject()
            .put("type", "hello")
            .put("client", "android")
            .put("version", Protocol.APP_VERSION)
            .put("name", deviceName.take(40))
        return sendRaw(msg.toString())
    }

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
        val msg = JSONObject()
            .put("type", "cmd")
            .put("id", "c-${SystemClock.elapsedRealtime()}-${counter.incrementAndGet()}")
            .put("action", action)
        if (delta != null) msg.put("delta", delta)
        if (position != null) msg.put("position", position)
        if (level != null) msg.put("level", level)
        return sendRaw(msg.toString())
    }

    /** 主动关闭，不再回调 onClosed。 */
    fun close() {
        closedByUs = true
        val ws = socketRef.getAndSet(null)
        runCatching { ws?.close(1000, "bye") }
        runCatching { ws?.cancel() }
    }

    companion object {
        private val sharedClient: OkHttpClient by lazy {
            OkHttpClient.Builder()
                .connectTimeout(4, TimeUnit.SECONDS)
                .readTimeout(0, TimeUnit.MILLISECONDS)
                .writeTimeout(5, TimeUnit.SECONDS)
                .pingInterval(10, TimeUnit.SECONDS)
                .retryOnConnectionFailure(false)
                .build()
        }
    }
}
