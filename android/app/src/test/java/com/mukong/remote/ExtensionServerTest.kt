package com.mukong.remote

import com.mukong.remote.net.ExtensionServer
import com.mukong.remote.net.ServerEvent
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.EOFException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketTimeoutException
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.Base64
import java.util.Random
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/**
 * 纯扩展模式手机端传输层（WsServer + ExtensionServer）的 JVM 集成测试：
 * 真实监听回环端口，用测试里的原始 WebSocket 客户端按 RFC 6455 收发帧，
 * 覆盖 /health、握手、hello/welcome、state、ack、ping/pong、指令下发、分片、会话替换与停止。
 */
class ExtensionServerTest {

    private val events = LinkedBlockingQueue<ServerEvent>()
    private val closedReasons = LinkedBlockingQueue<String>()
    private val clients = mutableListOf<TestWsClient>()
    private var clock = 5_000_000L
    private lateinit var server: ExtensionServer

    private fun newServer(port: Int = 0): ExtensionServer = ExtensionServer(
        requestedPort = port,
        phoneName = "测试手机",
        version = "2.0.1",
        now = { clock },
        listener = object : ExtensionServer.Listener {
            override fun onEvent(event: ServerEvent) {
                events.add(event)
            }

            override fun onClosed(reason: String?) {
                closedReasons.add(reason ?: "")
            }
        }
    )

    @Before
    fun setUp() {
        server = newServer()
        assertTrue("服务端应成功监听随机端口", server.start())
        assertTrue(server.listening)
        assertTrue(server.port > 0)
    }

    @After
    fun tearDown() {
        clients.forEach { runCatching { it.close() } }
        server.stop()
    }

    private fun connect(port: Int = server.port): TestWsClient {
        val c = TestWsClient(port)
        clients.add(c)
        return c
    }

    private fun hello(client: TestWsClient, name: String = "Chrome 扩展"): JSONObject {
        val msg = JSONObject()
            .put("type", "hello")
            .put("client", "extension")
            .put("version", "2.0.1")
            .put("name", name)
        client.sendText(msg.toString())
        return client.readTextJson()
    }

    private fun stateJson(
        paused: Any? = true,
        title: String = "第 1 集 · 测试视频",
        detail: String = "www.bilibili.com",
        duration: Double = 1440.5,
        position: Double = 120.25,
        rev: Int = 3,
        volume: Int? = 68
    ): String {
        val supports = JSONObject()
            .put("seekRel", true)
            .put("seekAbs", true)
            .put("prevNext", true)
            .put("timeline", true)
            .put("volume", true)
        val st = JSONObject()
            .put("source", "extension")
            .put("sourceLabel", "浏览器扩展")
            .put("title", title)
            .put("detail", detail)
            .put("hasMedia", true)
            .put("paused", paused ?: JSONObject.NULL)
            .put("duration", duration)
            .put("position", position)
            .put("volume", volume ?: JSONObject.NULL)
            .put("supports", supports)
            .put("rev", rev)
            .put("serverTime", 1_700_000_000_000L)
        return JSONObject().put("type", "state").put("state", st).toString()
    }

    private fun nextEvent(timeoutMs: Long = 3000): ServerEvent {
        val ev = events.poll(timeoutMs, TimeUnit.MILLISECONDS)
        assertNotNull("等待事件超时", ev)
        return ev!!
    }

    private fun awaitClosed(timeoutMs: Long = 3000): String {
        val r = closedReasons.poll(timeoutMs, TimeUnit.MILLISECONDS)
        assertNotNull("等待 onClosed 超时", r)
        return r!!
    }

    /* ── HTTP 端点 ─────────────────────────── */

    @Test
    fun healthEndpointReportsExtensionMode() {
        val (status, body) = httpGet(server.port, "/health")
        assertEquals(200, status)
        val json = JSONObject(body)
        assertEquals(true, json.getBoolean("ok"))
        assertEquals("mukong-android", json.getString("app"))
        assertEquals("extension", json.getString("mode"))
        assertEquals("2.0.1", json.getString("version"))
        assertEquals(server.port, json.getInt("port"))
    }

    @Test
    fun unknownPathAndPlainGetOnWsReturn404() {
        val (s1, b1) = httpGet(server.port, "/nope")
        assertEquals(404, s1)
        assertTrue(b1.contains("not found"))

        val (s2, _) = httpGet(server.port, "/ws")
        assertEquals(404, s2)

        // 带 Upgrade 头但路径不对也应是 404（且不会触发 onOpen）
        val (s3, _) = httpGet(
            server.port, "/wrong",
            "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n"
        )
        assertEquals(404, s3)
        assertTrue(events.isEmpty())
    }

    /* ── WebSocket 握手 ───────────────────── */

    @Test
    fun handshakeUsesRfc6455AcceptKey() {
        val c = connect()
        val head = c.handshakeHead
        assertTrue("首行应为 101：$head", head.startsWith("HTTP/1.1 101"))
        val expected = Base64.getEncoder().encodeToString(
            MessageDigest.getInstance("SHA-1")
                .digest((c.wsKey + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray(StandardCharsets.ISO_8859_1))
        )
        assertTrue("Accept 头应为 $expected：$head", head.contains("Sec-WebSocket-Accept: $expected", ignoreCase = true))
        // 标准样例：key=dGhlIHNhbXBsZSBub25jZQ== 时 accept 固定
        assertEquals(
            "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=",
            TestWsClient.acceptFor("dGhlIHNhbXBsZSBub25jZQ==")
        )
    }

    /* ── hello / welcome ───────────────────── */

    @Test
    fun helloYieldsWelcomeAndWelcomeEvent() {
        val c = connect()
        val welcome = hello(c)
        assertEquals("welcome", welcome.getString("type"))
        val session = welcome.getString("session")
        assertTrue("session 应以 s- 开头：$session", session.startsWith("s-") && session.length >= 4)
        val srv = welcome.getJSONObject("server")
        assertEquals("测试手机", srv.getString("name"))
        assertEquals("android", srv.getString("platform"))
        assertEquals("2.0.1", srv.getString("version"))
        // 纯扩展模式：welcome 不再携带 state，由扩展自己上报
        assertFalse(welcome.has("state"))

        val ev = nextEvent()
        assertTrue(ev is ServerEvent.Welcome)
        ev as ServerEvent.Welcome
        assertEquals("Chrome 扩展", ev.serverName)
        assertEquals("", ev.platform) // 扩展的 hello 不带 platform，保持空串
        assertNull(ev.state)
        assertEquals("127.0.0.1", ev.remote)
        assertEquals("Chrome 扩展", server.activeNameForTest)
    }

    @Test
    fun helloNameIsSanitizedAndDefaultsWhenBlank() {
        val c = connect()
        hello(c, "   \n  ")
        val ev = nextEvent() as ServerEvent.Welcome
        assertEquals("浏览器扩展", ev.serverName)
        assertEquals("浏览器扩展", server.activeNameForTest)
    }

    /* ── state / ack / ping ────────────────── */

    @Test
    fun stateMessageBecomesStateEvent() {
        val c = connect()
        hello(c)
        nextEvent() // Welcome
        clock = 5_000_123L
        c.sendText(stateJson(paused = true))
        val ev = nextEvent()
        assertTrue(ev is ServerEvent.State)
        val st = (ev as ServerEvent.State).state
        assertEquals("extension", st.source)
        assertEquals("浏览器扩展", st.sourceLabel)
        assertEquals("第 1 集 · 测试视频", st.title)
        assertEquals("www.bilibili.com", st.detail)
        assertTrue(st.hasMedia)
        assertEquals(true, st.paused)
        assertEquals(1440.5, st.duration, 1e-9)
        assertEquals(120.25, st.position, 1e-9)
        assertTrue(st.supportsSeekRel && st.supportsSeekAbs && st.supportsPrevNext && st.supportsTimeline)
        assertEquals(3, st.rev)
        assertEquals(68, st.volume)
        assertTrue(st.supportsVolume)
        assertEquals(5_000_123L, st.receivedAtElapsedMs)

        // paused 为 null（缓冲/未知）时保持可空语义
        c.sendText(stateJson(paused = null))
        val st2 = (nextEvent() as ServerEvent.State).state
        assertNull(st2.paused)
        // 无视频（volume=null）但仍声明支持音量：两者独立解析
        c.sendText(stateJson(volume = null))
        val st3 = (nextEvent() as ServerEvent.State).state
        assertNull(st3.volume)
        assertTrue(st3.supportsVolume)
    }

    @Test
    fun stateBeforeHelloIsIgnored() {
        val c = connect()
        c.sendText(stateJson())
        // 栅栏：同一个 TCP 连接上随后发 hello，服务端按序处理；若 state 被接受，事件队列里会先出现 State
        hello(c)
        val ev = nextEvent()
        assertTrue("未 hello 的会话不应上报 state，却收到 $ev", ev is ServerEvent.Welcome)
        assertTrue("hello 之前的 state 应被忽略", events.isEmpty())
    }

    @Test
    fun ackMessageBecomesAckEvent() {
        val c = connect()
        hello(c)
        nextEvent()
        val ack = JSONObject()
            .put("type", "ack")
            .put("id", "c-123-1")
            .put("ok", true)
            .put("action", "seek_rel")
            .put("via", "extension")
            .put("boundary", true)
            .put("message", "已经到结尾了")
        c.sendText(ack.toString())
        val ev = nextEvent()
        assertTrue(ev is ServerEvent.AckEvent)
        val a = (ev as ServerEvent.AckEvent).ack
        assertEquals("c-123-1", a.id)
        assertTrue(a.ok)
        assertEquals("seek_rel", a.action)
        assertEquals("extension", a.via)
        assertTrue(a.boundary)
        assertEquals("已经到结尾了", a.message)
    }

    @Test
    fun pingGetsPongAndWsPingGetsPongFrame() {
        val c = connect()
        hello(c)
        nextEvent()
        c.sendText("""{"type":"ping","t":98765}""")
        val pong = c.readTextJson()
        assertEquals("pong", pong.getString("type"))
        assertEquals(98765L, pong.getLong("t"))

        c.sendFrame(OP_PING, "mk-keepalive".toByteArray(StandardCharsets.UTF_8))
        val frame = c.readFrame()
        assertEquals(OP_PONG, frame.opcode)
        assertFalse("服务端帧不应掩码", frame.masked)
        assertEquals("mk-keepalive", String(frame.payload, StandardCharsets.UTF_8))
    }

    @Test
    fun invalidJsonAndUnknownTypesAreIgnored() {
        val c = connect()
        hello(c)
        nextEvent()
        c.sendText("这不是 JSON")
        c.sendText("{broken")
        c.sendText("""{"type":"totally_unknown","x":1}""")
        c.sendText("""{"type":"state"}""") // 缺 state 字段
        c.sendText("""{"type":"state","state":"not-an-object"}""")
        c.sendText(stateJson(title = "仍然正常"))
        val st = (nextEvent() as ServerEvent.State).state
        assertEquals("仍然正常", st.title)
        assertTrue(events.isEmpty())
    }

    @Test
    fun fragmentedTextIsReassembledAndLargePayloadAccepted() {
        val c = connect()
        // hello 拆成三片：TEXT(fin=false) + CONT(fin=false) + CONT(fin=true)
        val payload = JSONObject()
            .put("type", "hello")
            .put("client", "extension")
            .put("name", "分段测试扩展")
            .put("pad", "x".repeat(300)) // 超过 125 字节，触发 16 位长度
            .toString()
        val bytes = payload.toByteArray(StandardCharsets.UTF_8)
        val a = bytes.size / 3
        val b = bytes.size * 2 / 3
        c.sendFrame(OP_TEXT, bytes.copyOfRange(0, a), fin = false)
        c.sendFrame(OP_CONT, bytes.copyOfRange(a, b), fin = false)
        c.sendFrame(OP_CONT, bytes.copyOfRange(b, bytes.size), fin = true)
        val welcome = c.readTextJson()
        assertEquals("welcome", welcome.getString("type"))
        val ev = nextEvent() as ServerEvent.Welcome
        assertEquals("分段测试扩展", ev.serverName)

        // 大 state（> 125 字节，走 16 位长度读取）也能正常解析
        val bigTitle = "长标题".repeat(120) // 360 个汉字 ≈ 1080 字节
        c.sendText(stateJson(title = bigTitle))
        val st = (nextEvent() as ServerEvent.State).state
        assertEquals(bigTitle, st.title)
    }

    @Test
    fun unmaskedClientFrameIsRejectedWithProtocolError() {
        val c = connect()
        c.sendFrame(OP_TEXT, """{"type":"hello","name":"x"}""".toByteArray(StandardCharsets.UTF_8), masked = false)
        val frame = c.readFrame()
        assertEquals(OP_CLOSE, frame.opcode)
        assertTrue(frame.payload.size >= 2)
        val code = ((frame.payload[0].toInt() and 0xFF) shl 8) or (frame.payload[1].toInt() and 0xFF)
        assertEquals(1002, code)
    }

    /* ── 指令下发 ─────────────────────────── */

    @Test
    fun commandsBeforeAnyClientReturnFalse() {
        assertFalse(server.sendPlayPause())
        assertFalse(server.sendSeekRelative(-5.0))
        assertFalse(server.sendSeekAbsolute(12.0))
        assertFalse(server.sendPrev())
        assertFalse(server.sendNext())
        assertFalse(server.sendVolumeAbsolute(50.0))
    }

    @Test
    fun serverSendsCommandsWithIdsAndParams() {
        val c = connect()
        hello(c)
        nextEvent()
        clock = 777

        assertTrue(server.sendPlayPause())
        val m1 = c.readTextJson()
        assertEquals("cmd", m1.getString("type"))
        assertEquals("play_pause", m1.getString("action"))
        assertTrue(m1.getString("id").startsWith("c-777-"))
        assertFalse(m1.has("delta"))
        assertFalse(m1.has("position"))

        assertTrue(server.sendSeekRelative(-5.0))
        val m2 = c.readTextJson()
        assertEquals("seek_rel", m2.getString("action"))
        assertEquals(-5.0, m2.getDouble("delta"), 0.0)
        assertFalse(m2.has("position"))

        assertTrue(server.sendSeekAbsolute(12.5))
        val m3 = c.readTextJson()
        assertEquals("seek_abs", m3.getString("action"))
        assertEquals(12.5, m3.getDouble("position"), 0.0)
        assertFalse(m3.has("delta"))

        assertTrue(server.sendPrev())
        val m4 = c.readTextJson()
        assertEquals("prev", m4.getString("action"))

        assertTrue(server.sendNext())
        val m5 = c.readTextJson()
        assertEquals("next", m5.getString("action"))

        // 音量绝对设置：level 夹紧到 0–100，不带 delta/position
        assertTrue(server.sendVolumeAbsolute(73.5))
        val m6 = c.readTextJson()
        assertEquals("volume_abs", m6.getString("action"))
        assertEquals(73.5, m6.getDouble("level"), 0.0)
        assertFalse(m6.has("delta"))
        assertFalse(m6.has("position"))

        assertTrue(server.sendVolumeAbsolute(120.0))
        assertEquals(100.0, c.readTextJson().getDouble("level"), 0.0)
        assertTrue(server.sendVolumeAbsolute(-8.0))
        assertEquals(0.0, c.readTextJson().getDouble("level"), 0.0)

        val ids = listOf(m1, m2, m3, m4, m5, m6).map { it.getString("id") }
        assertEquals(6, ids.toSet().size)
    }

    /* ── 会话替换 / 关闭 / 停止 ─────────────── */

    @Test
    fun newHelloOnSameConnectionDoesNotReEmitWelcome() {
        val c = connect()
        val w1 = hello(c, "旧名字")
        assertEquals("welcome", w1.getString("type"))
        assertEquals("旧名字", (nextEvent() as ServerEvent.Welcome).serverName)

        val w2 = hello(c, "新名字")
        assertEquals("welcome", w2.getString("type"))
        assertEquals(w1.getString("session"), w2.getString("session"))
        assertEquals("新名字", server.activeNameForTest)
        // 同一会话内重复 hello 不重复触发欢迎事件
        assertTrue(events.isEmpty())
    }

    @Test
    fun secondConnectionReplacesFirstWithoutClosedCallback() {
        val a = connect()
        hello(a, "电脑 A")
        val wa = nextEvent() as ServerEvent.Welcome
        assertEquals("电脑 A", wa.serverName)

        val b = connect()
        hello(b, "电脑 B")
        assertEquals("电脑 B", (nextEvent() as ServerEvent.Welcome).serverName)

        // 旧连接收到 4001 关闭帧
        val closeFrame = a.readFrame()
        assertEquals(OP_CLOSE, closeFrame.opcode)
        val code = ((closeFrame.payload[0].toInt() and 0xFF) shl 8) or (closeFrame.payload[1].toInt() and 0xFF)
        assertEquals(4001, code)

        // 被替换的旧会话不应触发 onClosed（避免界面误报“连接已断开”）
        assertNull(closedReasons.poll(400, TimeUnit.MILLISECONDS))

        // 新会话照常工作
        b.sendText(stateJson(title = "B 的视频"))
        assertEquals("B 的视频", (nextEvent() as ServerEvent.State).state.title)
        assertEquals("电脑 B", server.activeNameForTest)
    }

    @Test
    fun clientDisconnectNotifiesClosedOnce() {
        val c = connect()
        hello(c)
        nextEvent()
        c.close()
        val reason = awaitClosed()
        assertTrue("关闭原因不应为空：$reason", reason.isNotBlank())
        // 之后没有活动会话，指令返回 false
        Thread.sleep(150)
        assertFalse(server.sendPlayPause())
        assertNull(closedReasons.poll(200, TimeUnit.MILLISECONDS))
    }

    @Test
    fun stopClosesClientButDoesNotInvokeClosedCallback() {
        val c = connect()
        hello(c)
        nextEvent()
        server.stop()
        assertFalse(server.listening)
        val closeFrame = c.readFrame()
        assertEquals(OP_CLOSE, closeFrame.opcode)
        val code = ((closeFrame.payload[0].toInt() and 0xFF) shl 8) or (closeFrame.payload[1].toInt() and 0xFF)
        assertEquals(1001, code)
        assertNull("stop() 不应回调 onClosed", closedReasons.poll(400, TimeUnit.MILLISECONDS))
        assertFalse(server.sendPlayPause())
    }

    @Test
    fun secondServerOnSamePortFailsAndRecoversAfterStop() {
        val first = server
        val busy = newServer(first.port)
        assertFalse("同端口重复监听应失败", busy.start())
        assertFalse(busy.listening)
        assertNotNull(busy.lastError)

        first.stop()
        assertTrue("原实例停止后同端口应可再次监听", busy.start())
        assertTrue(busy.listening)
        val (status, body) = httpGet(busy.port, "/health")
        assertEquals(200, status)
        assertEquals(busy.port, JSONObject(body).getInt("port"))
        busy.stop()
    }

    /* ── 测试客户端 / 原始 HTTP ─────────────── */

    private fun httpGet(port: Int, path: String, extraHeaders: String = ""): Pair<Int, String> {
        Socket().use { s ->
            s.soTimeout = 4000
            s.connect(InetSocketAddress("127.0.0.1", port), 3000)
            val req = "GET $path HTTP/1.1\r\nHost: 127.0.0.1:$port\r\n$extraHeaders\r\n"
            val out = s.getOutputStream()
            out.write(req.toByteArray(StandardCharsets.ISO_8859_1))
            out.flush()
            val text = String(s.getInputStream().readBytes(), StandardCharsets.UTF_8)
            val parts = text.split("\r\n\r\n", limit = 2)
            val status = parts[0].lineSequence().first().split(" ")[1].toInt()
            return status to parts.getOrElse(1) { "" }
        }
    }

    private companion object {
        const val OP_CONT = 0x0
        const val OP_TEXT = 0x1
        const val OP_CLOSE = 0x8
        const val OP_PING = 0x9
        const val OP_PONG = 0xA
    }
}

/** 测试用原始 WebSocket 客户端（RFC 6455 客户端帧必须掩码）。 */
private class TestWsClient(port: Int) : Closeable {
    val socket = Socket()
    private val input: BufferedInputStream
    private val output: OutputStream
    val wsKey: String
    val handshakeHead: String

    init {
        socket.tcpNoDelay = true
        socket.soTimeout = 4000
        socket.connect(InetSocketAddress("127.0.0.1", port), 3000)
        input = BufferedInputStream(socket.getInputStream())
        output = socket.getOutputStream()
        val raw = ByteArray(16)
        Random(20261220L).nextBytes(raw)
        wsKey = Base64.getEncoder().encodeToString(raw)
        val req = "GET /ws HTTP/1.1\r\n" +
            "Host: 127.0.0.1:$port\r\n" +
            "Upgrade: websocket\r\n" +
            "Connection: Upgrade\r\n" +
            "Sec-WebSocket-Key: $wsKey\r\n" +
            "Sec-WebSocket-Version: 13\r\n\r\n"
        output.write(req.toByteArray(StandardCharsets.ISO_8859_1))
        output.flush()
        handshakeHead = readHttpHead()
    }

    private fun readHttpHead(): String {
        val buf = ByteArrayOutputStream()
        var last4 = 0
        while (buf.size() < 16 * 1024) {
            val b = input.read()
            if (b < 0) break
            buf.write(b)
            last4 = (last4 shl 8) or (b and 0xFF)
            if (last4 == 0x0D0A0D0A) break
        }
        return String(buf.toByteArray(), StandardCharsets.ISO_8859_1)
    }

    fun sendText(text: String) = sendFrame(0x1, text.toByteArray(StandardCharsets.UTF_8))

    fun sendFrame(opcode: Int, payload: ByteArray, fin: Boolean = true, masked: Boolean = true) {
        val b0 = (if (fin) 0x80 else 0) or (opcode and 0x0F)
        output.write(b0)
        val len = payload.size
        val maskBit = if (masked) 0x80 else 0
        when {
            len < 126 -> output.write(maskBit or len)
            len <= 0xFFFF -> {
                output.write(maskBit or 126)
                output.write((len shr 8) and 0xFF)
                output.write(len and 0xFF)
            }
            else -> {
                output.write(maskBit or 127)
                val v = len.toLong()
                for (i in 7 downTo 0) output.write(((v shr (8 * i)) and 0xFF).toInt())
            }
        }
        if (masked) {
            val key = byteArrayOf(0x37, 0x11, 0x5A, 0x6B)
            output.write(key)
            val data = ByteArray(len)
            for (i in 0 until len) data[i] = (payload[i].toInt() xor key[i and 3].toInt()).toByte()
            output.write(data)
        } else {
            output.write(payload)
        }
        output.flush()
    }

    data class Frame(val fin: Boolean, val opcode: Int, val masked: Boolean, val payload: ByteArray) {
        fun text(): String = String(payload, StandardCharsets.UTF_8)
    }

    fun readFrame(timeoutMs: Int = 4000): Frame {
        socket.soTimeout = timeoutMs
        val b0 = input.read()
        if (b0 < 0) throw EOFException("连接已关闭")
        val b1 = input.read()
        if (b1 < 0) throw EOFException("连接已关闭")
        val fin = (b0 and 0x80) != 0
        val opcode = b0 and 0x0F
        val masked = (b1 and 0x80) != 0
        var len = (b1 and 0x7F).toLong()
        if (len == 126L) {
            val hi = input.read()
            val lo = input.read()
            len = ((hi shl 8) or lo).toLong()
        } else if (len == 127L) {
            len = 0
            repeat(8) { len = (len shl 8) or input.read().toLong() }
        }
        val maskKey = if (masked) {
            val k = ByteArray(4)
            readFully(k)
            k
        } else null
        val payload = ByteArray(len.toInt())
        readFully(payload)
        if (maskKey != null) {
            for (i in payload.indices) payload[i] = (payload[i].toInt() xor maskKey[i and 3].toInt()).toByte()
        }
        return Frame(fin, opcode, masked, payload)
    }

    /** 读取下一条文本消息（跳过 Pong 等控制帧）。 */
    fun readTextJson(timeoutMs: Int = 4000): JSONObject {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (true) {
            val left = (deadline - System.currentTimeMillis()).toInt()
            if (left <= 0) throw SocketTimeoutException("等待文本消息超时")
            val f = readFrame(left)
            if (f.opcode == 0x1) return JSONObject(f.text())
        }
    }

    private fun readFully(buf: ByteArray) {
        var off = 0
        while (off < buf.size) {
            val n = input.read(buf, off, buf.size - off)
            if (n < 0) throw EOFException("连接提前结束")
            off += n
        }
    }

    override fun close() {
        runCatching { socket.close() }
    }

    companion object {
        fun acceptFor(key: String): String = Base64.getEncoder().encodeToString(
            MessageDigest.getInstance("SHA-1")
                .digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray(StandardCharsets.ISO_8859_1))
        )
    }
}
