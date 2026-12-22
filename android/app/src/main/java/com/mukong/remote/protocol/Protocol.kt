package com.mukong.remote.protocol

import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.roundToInt

/** 幕控协议常量与纯 Kotlin 解析逻辑（可被 JVM 单元测试覆盖）。 */
object Protocol {
    const val APP_VERSION = "2.0.0"
    const val HTTP_PORT = 8765
    const val DISCOVERY_PORT = 8766
    const val WS_PATH = "/ws"
    const val DISCOVER_REQUEST = """{"mukong":1,"type":"discover"}"""

    const val ACTION_PLAY_PAUSE = "play_pause"
    const val ACTION_SEEK_REL = "seek_rel"
    const val ACTION_SEEK_ABS = "seek_abs"
    const val ACTION_PREV = "prev"
    const val ACTION_NEXT = "next"
    const val ACTION_VOLUME_ABS = "volume_abs"

    /** 音量取值范围（百分比 0–100）。 */
    const val VOLUME_MIN = 0
    const val VOLUME_MAX = 100

    val STEPS = intArrayOf(5, 10, 30)
    const val DEFAULT_STEP = 10
}

data class DiscoveredDevice(
    val id: String,
    val name: String,
    val platform: String,
    val host: String,
    val port: Int,
    val version: String = Protocol.APP_VERSION
) {
    val platformLabel: String
        get() = when (platform.lowercase()) {
            "windows" -> "Windows"
            "macos" -> "macOS"
            "linux" -> "Linux"
            else -> platform.ifBlank { "电脑" }
        }
    val addressLabel: String get() = "$host:$port"
    val key: String get() = "$id@$host:$port"
}

data class ManualAddress(val host: String, val port: Int)

data class MediaState(
    val source: String = "none",
    val sourceLabel: String = "等待受控目标",
    val title: String = "",
    val detail: String = "",
    val hasMedia: Boolean = false,
    val paused: Boolean? = null,
    val duration: Double = 0.0,
    val position: Double = 0.0,
    val supportsSeekRel: Boolean = false,
    val supportsSeekAbs: Boolean = false,
    val supportsPrevNext: Boolean = false,
    val supportsTimeline: Boolean = false,
    /** 被控端音量百分比 0–100；未知或不支持调节时为 null。 */
    val volume: Int? = null,
    /** 被控端是否支持音量调节（支持时手机端显示并启用音量条）。 */
    val supportsVolume: Boolean = false,
    val receivedAtElapsedMs: Long = 0L,
    val rev: Long = 0L
) {
    val timelineKnown: Boolean get() = hasMedia && supportsTimeline && duration > 0.0

    /**
     * 播放中按本地单调时钟平滑外推位置；暂停或时间轴未知时返回服务端位置。
     * 位置永远不会超过时长。
     */
    fun effectivePosition(nowElapsedMs: Long): Double {
        if (!timelineKnown) return position.coerceAtLeast(0.0)
        var p = position
        if (paused == false) {
            val elapsed = (nowElapsedMs - receivedAtElapsedMs).coerceAtLeast(0L) / 1000.0
            p += elapsed
        }
        return p.coerceIn(0.0, duration)
    }

    companion object {
        val EMPTY = MediaState()

        fun parse(obj: JSONObject, elapsedNow: Long): MediaState {
            val supports = obj.optJSONObject("supports")
            val paused: Boolean? = when {
                !obj.has("paused") -> null
                obj.isNull("paused") -> null
                else -> obj.optBoolean("paused", false)
            }
            val volume: Int? = when {
                !obj.has("volume") || obj.isNull("volume") -> null
                else -> {
                    val raw = obj.optDouble("volume", Double.NaN)
                    if (raw.isFinite()) {
                        raw.coerceIn(Protocol.VOLUME_MIN.toDouble(), Protocol.VOLUME_MAX.toDouble()).roundToInt()
                    } else null
                }
            }
            return MediaState(
                source = obj.optString("source", "none"),
                sourceLabel = obj.optString("sourceLabel", ""),
                title = obj.optString("title", ""),
                detail = obj.optString("detail", ""),
                hasMedia = obj.optBoolean("hasMedia", false),
                paused = paused,
                duration = sanitize(obj.optDouble("duration", 0.0)),
                position = sanitize(obj.optDouble("position", 0.0)),
                supportsSeekRel = supports?.optBoolean("seekRel", false) ?: false,
                supportsSeekAbs = supports?.optBoolean("seekAbs", false) ?: false,
                supportsPrevNext = supports?.optBoolean("prevNext", false) ?: false,
                supportsTimeline = supports?.optBoolean("timeline", false) ?: false,
                volume = volume,
                supportsVolume = supports?.optBoolean("volume", false) ?: false,
                receivedAtElapsedMs = elapsedNow,
                rev = obj.optLong("rev", 0L)
            )
        }

        private fun sanitize(v: Double): Double = if (v.isFinite() && v > 0.0) v else 0.0
    }
}

data class Ack(
    val id: String,
    val ok: Boolean,
    val action: String,
    val via: String,
    val boundary: Boolean,
    val message: String
)

/** 解析设备发现应答。host 取 UDP 包的源地址，而不是报文内容。 */
fun parseDeviceReply(raw: String, host: String): DiscoveredDevice? {
    if (host.isBlank()) return null
    return try {
        val obj = JSONObject(raw)
        if (obj.optInt("mukong", -1) != 1 || obj.optString("type") != "device") return null
        val port = obj.optInt("port", 0)
        if (port !in 1..65535) return null
        val id = obj.optString("id", "").ifBlank { host }
        val name = obj.optString("name", "").ifBlank { "电脑" }
        DiscoveredDevice(
            id = id,
            name = name,
            platform = obj.optString("platform", ""),
            host = host,
            port = port,
            version = obj.optString("version", "")
        )
    } catch (_: Exception) {
        null
    }
}

/**
 * 解析手动输入的地址：`192.168.1.23`、`192.168.1.23:8765`、`my-pc.local`、`http://192.168.1.23:8765/`。
 * 不合法返回 null。
 */
fun parseManualAddress(raw: String): ManualAddress? {
    var s = raw.trim()
    if (s.isEmpty() || s.length > 280) return null
    s = s.replace(Regex("^[a-zA-Z][a-zA-Z0-9+.-]*://"), "")
    s = s.substringBefore('/')
    if (s.isEmpty()) return null
    if (s.startsWith("[")) return null // 不支持 IPv6 字面量

    var host = s
    var port = Protocol.HTTP_PORT
    val colons = s.count { it == ':' }
    if (colons == 1) {
        host = s.substringBefore(':')
        val portPart = s.substringAfter(':')
        port = portPart.toIntOrNull() ?: return null
        if (port !in 1..65535) return null
    } else if (colons > 1) {
        return null
    }
    if (host.isEmpty() || host.length > 253) return null

    val ipv4 = host.split('.')
    if (ipv4.size == 4 && ipv4.all { part -> part.isNotEmpty() && part.length <= 3 && part.all { it.isDigit() } }) {
        val valid = ipv4.all { part ->
            val n = part.toIntOrNull() ?: return@all false
            n in 0..255 && (part == "0" || !part.startsWith("0"))
        }
        return if (valid) ManualAddress(host, port) else null
    }

    val labelRe = Regex("^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$")
    val labels = host.split('.')
    if (!labels.all { labelRe.matches(it) }) return null
    return ManualAddress(host, port)
}

/** 秒 → mm:ss 或 h:mm:ss；非法或负数返回 --:--。 */
fun formatTime(seconds: Double): String {
    if (!seconds.isFinite() || seconds < 0.0) return "--:--"
    val total = floor(seconds + 1e-6).toLong()
    val h = total / 3600
    val m = (total % 3600) / 60
    val s = total % 60
    return if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%02d:%02d".format(m, s)
}

/** 带符号的秒数，用于盲拖进度时的实时提示：+00:20 / -00:10。 */
fun formatSignedSeconds(seconds: Double): String {
    if (!seconds.isFinite()) return "00:00"
    val total = floor(abs(seconds) + 1e-6).toLong()
    val h = total / 3600
    val m = (total % 3600) / 60
    val s = total % 60
    val sign = if (seconds < 0) "-" else "+"
    return if (h > 0) "%s%d:%02d:%02d".format(sign, h, m, s) else "%s%02d:%02d".format(sign, m, s)
}

/** 语音播报用的时间文本：1 小时 2 分、2 分 15 秒、45 秒。 */
fun speakTime(seconds: Double): String {
    if (!seconds.isFinite() || seconds < 0.0) return "未知时间"
    val total = floor(seconds + 1e-6).toLong()
    val h = total / 3600
    val m = (total % 3600) / 60
    val s = total % 60
    return when {
        h > 0 && m > 0 -> "$h 小时 $m 分"
        h > 0 -> "$h 小时"
        m > 0 && s > 0 -> "$m 分 $s 秒"
        m > 0 -> "$m 分"
        else -> "$s 秒"
    }
}

/** 数字转语音友好的中文秒数，例如 10 → “10 秒”。 */
fun speakSeconds(seconds: Double): String = "${abs(seconds).toInt()} 秒"
