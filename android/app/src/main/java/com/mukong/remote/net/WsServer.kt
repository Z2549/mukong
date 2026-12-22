package com.mukong.remote.net

import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 极简 WebSocket 服务端（RFC 6455，仅文本帧），用于纯扩展模式：手机监听端口，浏览器扩展反向连入。
 * 只实现协议所需部分：GET /ws 握手、GET /health、文本消息（含分片重组）、Ping/Pong、Close。
 * 纯 JDK Socket 实现，不依赖 Android 类，可在 JVM 单元测试与真实浏览器间直接联调。
 */
class WsServer(
    private val requestedPort: Int,
    private val healthJson: () -> String,
    private val listener: Listener
) {
    interface Listener {
        fun onOpen(session: Session)
        fun onMessage(session: Session, text: String)
        fun onClosed(session: Session, reason: String?)
    }

    inner class Session internal constructor(
        private val socket: Socket,
        private val output: OutputStream
    ) {
        val remote: String = runCatching { socket.inetAddress?.hostAddress ?: "" }.getOrDefault("")
        @Volatile
        var closed: Boolean = false
            private set
        private val writeLock = Any()
        private val notified = AtomicBoolean(false)
        private val closeFrameSent = AtomicBoolean(false)

        val isOpen: Boolean get() = !closed

        fun send(text: String): Boolean = writeFrame(OP_TEXT, text.toByteArray(StandardCharsets.UTF_8))

        fun ping(payload: ByteArray = ByteArray(0)): Boolean = writeFrame(OP_PING, payload)

        /** 主动关闭：尝试发送 Close 帧，然后关闭底层 socket（读线程会随之退出）。 */
        fun close(code: Int = 1000, reason: String = "") {
            if (closed) return
            closed = true
            if (closeFrameSent.compareAndSet(false, true)) {
                val r = reason.toByteArray(StandardCharsets.UTF_8)
                val n = minOf(r.size, 120)
                val p = ByteArray(2 + n)
                p[0] = ((code shr 8) and 0xFF).toByte()
                p[1] = (code and 0xFF).toByte()
                System.arraycopy(r, 0, p, 2, n)
                rawWrite(OP_CLOSE, p)
            }
            runCatching { socket.close() }
        }

        internal fun markNotified(): Boolean = notified.compareAndSet(false, true)

        internal fun markTerminated() {
            closed = true
        }

        private fun writeFrame(opcode: Int, payload: ByteArray): Boolean {
            if (closed) return false
            return rawWrite(opcode, payload)
        }

        internal fun rawWrite(opcode: Int, payload: ByteArray): Boolean {
            synchronized(writeLock) {
                return try {
                    val out = output
                    out.write(0x80 or opcode)
                    val len = payload.size
                    when {
                        len < 126 -> out.write(len)
                        len <= 0xFFFF -> {
                            out.write(126)
                            out.write((len shr 8) and 0xFF)
                            out.write(len and 0xFF)
                        }
                        else -> {
                            out.write(127)
                            var v = len.toLong()
                            for (i in 7 downTo 0) out.write(((v shr (8 * i)) and 0xFF).toInt())
                        }
                    }
                    out.write(payload)
                    out.flush()
                    true
                } catch (_: IOException) {
                    false
                }
            }
        }
    }

    @Volatile
    var listening: Boolean = false
        private set

    @Volatile
    var port: Int = requestedPort
        private set

    @Volatile
    var lastError: String? = null
        private set

    private var serverSocket: ServerSocket? = null
    private val sessions = ConcurrentHashMap.newKeySet<Session>()

    @Synchronized
    fun start(): Boolean {
        if (listening) return true
        lastError = null
        return try {
            val srv = ServerSocket()
            srv.reuseAddress = true
            srv.bind(InetSocketAddress("0.0.0.0", requestedPort), 16)
            serverSocket = srv
            port = srv.localPort
            listening = true
            val t = Thread({ acceptLoop(srv) }, "mk-ws-accept")
            t.isDaemon = true
            t.start()
            true
        } catch (e: Exception) {
            lastError = e.message ?: e.javaClass.simpleName
            runCatching { serverSocket?.close() }
            serverSocket = null
            listening = false
            false
        }
    }

    @Synchronized
    fun stop() {
        if (!listening && serverSocket == null) return
        listening = false
        runCatching { serverSocket?.close() }
        serverSocket = null
        // 用 toTypedArray 取快照：客户端线程随时会从 sessions 里移除自己，
        // 直接迭代 ConcurrentHashMap 的 keySet 在并发删除时可能抛 NoSuchElementException
        for (s in sessions.toTypedArray()) {
            runCatching { s.close(1001, "服务停止") }
        }
        sessions.clear()
    }

    private fun acceptLoop(srv: ServerSocket) {
        while (listening && !srv.isClosed) {
            val sock = try {
                srv.accept()
            } catch (_: Exception) {
                if (!listening || srv.isClosed) break else continue
            }
            val t = Thread({ handleClient(sock) }, "mk-ws-client")
            t.isDaemon = true
            t.start()
        }
    }

    private fun handleClient(socket: Socket) {
        var session: Session? = null
        var closeReason: String? = null
        try {
            socket.tcpNoDelay = true
            socket.soTimeout = HANDSHAKE_TIMEOUT_MS
            val input = BufferedInputStream(socket.getInputStream())
            val output = BufferedOutputStream(socket.getOutputStream())
            val header = readHeaders(input) ?: return
            val lines = header.split("\r\n")
            val requestLine = lines.firstOrNull()?.split(" ") ?: return
            val method = requestLine.getOrNull(0).orEmpty()
            val path = requestLine.getOrNull(1).orEmpty().substringBefore('?')
            val headers = HashMap<String, String>()
            for (i in 1 until lines.size) {
                val idx = lines[i].indexOf(':')
                if (idx > 0) {
                    headers[lines[i].substring(0, idx).trim().lowercase()] = lines[i].substring(idx + 1).trim()
                }
            }

            if (method == "GET" && path == "/health") {
                val body = healthJson().toByteArray(StandardCharsets.UTF_8)
                val resp = "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8\r\n" +
                    "Content-Length: ${body.size}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
                output.write(resp.toByteArray(StandardCharsets.ISO_8859_1))
                output.write(body)
                output.flush()
                socket.close()
                return
            }

            val key = headers["sec-websocket-key"]
            val upgrade = headers["upgrade"]?.lowercase()?.contains("websocket") == true
            if (method != "GET" || path != "/ws" || key.isNullOrBlank() || !upgrade) {
                val body = "{\"error\":\"not found\"}".toByteArray(StandardCharsets.UTF_8)
                val resp = "HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\n" +
                    "Content-Length: ${body.size}\r\nConnection: close\r\n\r\n"
                output.write(resp.toByteArray(StandardCharsets.ISO_8859_1))
                output.write(body)
                output.flush()
                socket.close()
                return
            }

            val accept = Base64.getEncoder().encodeToString(
                MessageDigest.getInstance("SHA-1")
                    .digest((key + WS_GUID).toByteArray(StandardCharsets.ISO_8859_1))
            )
            val resp = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
                "Sec-WebSocket-Accept: $accept\r\n\r\n"
            output.write(resp.toByteArray(StandardCharsets.ISO_8859_1))
            output.flush()

            socket.soTimeout = READ_TIMEOUT_MS
            val s = Session(socket, output)
            session = s
            sessions.add(s)
            runCatching { listener.onOpen(s) }
            closeReason = readLoop(s, input)
        } catch (e: SocketTimeoutException) {
            closeReason = "心跳超时或无响应"
        } catch (e: Exception) {
            closeReason = if (session != null) "连接中断" else null
        } finally {
            val s = session
            if (s != null) {
                s.markTerminated()
                runCatching { socket.close() }
                sessions.remove(s)
                if (s.markNotified()) {
                    runCatching { listener.onClosed(s, closeReason ?: "连接已关闭") }
                }
            } else {
                runCatching { socket.close() }
            }
        }
    }

    /** 读取并重组帧；返回关闭原因。 */
    private fun readLoop(s: Session, input: InputStream): String? {
        val fragment = ByteArrayOutputStream()
        var fragmenting = false
        while (true) {
            val b0 = input.read()
            val b1 = input.read()
            if (b0 < 0 || b1 < 0) return "对端已关闭"
            val fin = (b0 and 0x80) != 0
            val opcode = b0 and 0x0F
            val masked = (b1 and 0x80) != 0
            var len = (b1 and 0x7F).toLong()
            if (len == 126L) {
                val hi = input.read()
                val lo = input.read()
                if (hi < 0 || lo < 0) return "帧不完整"
                len = ((hi shl 8) or lo).toLong()
            } else if (len == 127L) {
                len = 0
                for (i in 0 until 8) {
                    val x = input.read()
                    if (x < 0) return "帧不完整"
                    len = (len shl 8) or x.toLong()
                }
            }
            if (len < 0 || len > MAX_MESSAGE_BYTES) {
                s.close(1009, "消息过大")
                return "消息过大"
            }
            if (!masked) {
                s.close(1002, "客户端帧必须掩码")
                return "协议错误：未掩码"
            }
            val mask = ByteArray(4)
            readFully(input, mask, 0, 4)
            val payload = ByteArray(len.toInt())
            readFully(input, payload, 0, payload.size)
            for (i in payload.indices) {
                payload[i] = (payload[i].toInt() xor mask[i and 3].toInt()).toByte()
            }
            when (opcode) {
                OP_CLOSE -> {
                    runCatching { s.rawWrite(OP_CLOSE, payload.copyOf(minOf(payload.size, 2))) }
                    return "对端关闭连接"
                }
                OP_PING -> {
                    if (!s.rawWrite(OP_PONG, payload)) return "写入失败"
                }
                OP_PONG -> Unit
                OP_TEXT -> {
                    if (fragmenting) {
                        s.close(1002, "分片状态错误")
                        return "协议错误"
                    }
                    if (fin) {
                        deliver(s, String(payload, StandardCharsets.UTF_8))
                    } else {
                        fragment.reset()
                        fragment.write(payload)
                        fragmenting = true
                    }
                }
                OP_CONT -> {
                    if (!fragmenting) {
                        s.close(1002, "意外的续帧")
                        return "协议错误"
                    }
                    if (fragment.size() + payload.size > MAX_MESSAGE_BYTES) {
                        s.close(1009, "消息过大")
                        return "消息过大"
                    }
                    fragment.write(payload)
                    if (fin) {
                        fragmenting = false
                        val text = String(fragment.toByteArray(), StandardCharsets.UTF_8)
                        fragment.reset()
                        deliver(s, text)
                    }
                }
                OP_BINARY -> Unit // 本协议只用文本帧，二进制帧忽略
                else -> {
                    s.close(1002, "不支持的操作码")
                    return "协议错误"
                }
            }
        }
    }

    private fun deliver(s: Session, text: String) {
        runCatching { listener.onMessage(s, text) }
    }

    private fun readFully(input: InputStream, buf: ByteArray, off: Int, len: Int) {
        var o = off
        val end = off + len
        while (o < end) {
            val n = input.read(buf, o, end - o)
            if (n < 0) throw EOFException("连接提前结束")
            o += n
        }
    }

    private fun readHeaders(input: InputStream): String? {
        val buf = ByteArrayOutputStream()
        var last4 = 0
        while (buf.size() < MAX_HEADER_BYTES) {
            val b = input.read()
            if (b < 0) return null
            buf.write(b)
            last4 = (last4 shl 8) or (b and 0xFF)
            if (last4 == 0x0D0A0D0A) {
                return String(buf.toByteArray(), StandardCharsets.ISO_8859_1).trimEnd('\r', '\n')
            }
        }
        return null
    }

    companion object {
        const val WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
        private const val OP_CONT = 0x0
        private const val OP_TEXT = 0x1
        private const val OP_BINARY = 0x2
        private const val OP_CLOSE = 0x8
        private const val OP_PING = 0x9
        private const val OP_PONG = 0xA
        private const val MAX_HEADER_BYTES = 16 * 1024
        private const val MAX_MESSAGE_BYTES = 512L * 1024
        private const val HANDSHAKE_TIMEOUT_MS = 8000
        private const val READ_TIMEOUT_MS = 45_000
    }
}
