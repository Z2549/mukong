package com.mukong.remote

import com.mukong.remote.net.ExtensionServer
import com.mukong.remote.net.ServerEvent
import com.mukong.remote.protocol.Ack
import com.mukong.remote.protocol.MediaState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/**
 * 跨端联调（v2.0.0 纯扩展模式）：
 * 安卓真实服务端（[ExtensionServer]，纯 JVM Socket 实现） ↔ Node 的 `ws` 客户端扮演浏览器扩展
 * （[extension/test/cross-android.mjs]，与 background.js 同一套协议角色，由严格的 RFC 6455 实现检验安卓端帧格式）。
 *
 * 本机没有 node 或未在工程目录内运行时自动跳过（Assume）；运行：
 *   ./gradlew :app:testDebugUnitTest --tests "com.mukong.remote.CrossEndSmokeTest"
 */
class CrossEndSmokeTest {

    @Test
    fun nodeWebSocketExtensionDrivesAndroidServer() {
        val root = findWorkspaceRoot()
        val script = root?.let { File(it, "extension/test/cross-android.mjs") }
        val wsPkg = root?.let { File(it, "desktop/node_modules/ws/package.json") }
        assumeTrue(
            "需要工程内的 extension/test/cross-android.mjs 与 desktop/node_modules/ws",
            script != null && script.isFile && wsPkg != null && wsPkg.isFile
        )
        val node = findNode()
        assumeTrue("需要本机可执行的 node（可用环境变量 MUKONG_NODE 指定）", node != null)

        val events = LinkedBlockingQueue<ServerEvent>()
        val closedReasons = LinkedBlockingQueue<String>()
        val server = ExtensionServer(
            requestedPort = 0,
            phoneName = "跨端测试手机",
            version = "2.0.1",
            now = { System.nanoTime() / 1_000_000 },
            listener = object : ExtensionServer.Listener {
                override fun onEvent(event: ServerEvent) {
                    events.add(event)
                }

                override fun onClosed(reason: String?) {
                    closedReasons.add(reason ?: "")
                }
            }
        )
        assertTrue("安卓端服务应成功监听随机端口", server.start())

        val proc = ProcessBuilder(node!!.absolutePath, script!!.absolutePath, server.port.toString())
            .directory(root)
            .redirectErrorStream(true)
            .start()
        val nodeOut = StringBuilder()
        val reader = Thread {
            proc.inputStream.bufferedReader().useLines { lines ->
                lines.forEach { line ->
                    synchronized(nodeOut) { nodeOut.appendLine(line) }
                    println("[cross-node] $line")
                }
            }
        }.apply {
            isDaemon = true
            start()
        }

        try {
            // 1) 扩展反连手机：hello → welcome（同时服务端回调 Welcome 事件）
            val first = poll(events, 8000, "Welcome 事件（扩展连接）")
            assertTrue("首个事件应为 Welcome，实际 $first", first is ServerEvent.Welcome)
            first as ServerEvent.Welcome
            assertEquals("Node 跨端扩展", first.serverName)
            assertEquals("127.0.0.1", first.remote)

            // 2) 扩展上报首帧 state
            val st0 = awaitState(events, 5000)
            assertEquals("跨端联调视频", st0.title)
            assertEquals("cross.test", st0.detail)
            assertEquals("extension", st0.source)
            assertEquals("浏览器扩展", st0.sourceLabel)
            assertEquals(true, st0.paused)
            assertEquals(100.0, st0.duration, 1e-9)
            assertEquals(40.0, st0.position, 1e-9)
            assertEquals(68, st0.volume)
            assertTrue(st0.supportsSeekRel && st0.supportsSeekAbs && st0.supportsPrevNext && st0.supportsTimeline)
            assertTrue(st0.supportsVolume)

            // 3) 播放/暂停
            assertTrue(server.sendPlayPause())
            var (ack, st) = awaitAckAndState(events)
            assertEquals("play_pause", ack.action)
            assertTrue(ack.ok)
            assertFalse(ack.boundary)
            assertEquals("extension", ack.via)
            assertEquals(false, st.paused)

            // 4) 相对快退 10.5 秒：40 → 29.5
            assertTrue(server.sendSeekRelative(-10.5))
            var pair = awaitAckAndState(events)
            assertTrue(pair.first.ok)
            assertFalse(pair.first.boundary)
            assertEquals("seek_rel", pair.first.action)
            assertEquals(29.5, pair.second.position, 1e-6)
            assertEquals(false, pair.second.paused)

            // 5) 大幅快进：夹到结尾前 99.95，不算边界
            assertTrue(server.sendSeekRelative(500.0))
            pair = awaitAckAndState(events)
            assertTrue(pair.first.ok)
            assertFalse(pair.first.boundary)
            assertEquals(99.95, pair.second.position, 1e-6)

            // 6) 再快进 5 秒 → 命中结尾边界：位置不变，ack.boundary=true + 提示
            assertTrue(server.sendSeekRelative(5.0))
            pair = awaitAckAndState(events)
            assertTrue(pair.first.ok)
            assertTrue("再次快进应命中边界", pair.first.boundary)
            assertEquals("已经到结尾了", pair.first.message)
            assertEquals(99.95, pair.second.position, 1e-6)

            // 7) 绝对定位到 12 秒
            assertTrue(server.sendSeekAbsolute(12.0))
            pair = awaitAckAndState(events)
            assertTrue(pair.first.ok)
            assertFalse(pair.first.boundary)
            assertEquals("seek_abs", pair.first.action)
            assertEquals(12.0, pair.second.position, 1e-6)

            // 7b) 音量条：绝对设置（四舍五入 / 夹紧 0–100）
            assertTrue(server.sendVolumeAbsolute(35.6))
            pair = awaitAckAndState(events)
            assertTrue(pair.first.ok)
            assertEquals("volume_abs", pair.first.action)
            assertEquals(36, pair.second.volume)

            assertTrue(server.sendVolumeAbsolute(150.0))
            pair = awaitAckAndState(events)
            assertEquals(100, pair.second.volume)
            assertTrue(server.sendVolumeAbsolute(-5.0))
            pair = awaitAckAndState(events)
            assertEquals(0, pair.second.volume)

            // 8) 上一集：页面没有上一集按钮 → ok:false + 明确提示，且不回推 state
            assertTrue(server.sendPrev())
            val prevAck = awaitAck(events)
            assertEquals("prev", prevAck.action)
            assertFalse(prevAck.ok)
            assertTrue("提示应说明没找到上一集：${prevAck.message}", prevAck.message.contains("上一集"))

            // 9) 下一集：页面切换成功 → ack ok + 新标题 state
            assertTrue(server.sendNext())
            pair = awaitAckAndState(events)
            assertEquals("next", pair.first.action)
            assertTrue(pair.first.ok)
            assertFalse(pair.first.boundary)
            assertTrue("标题应变为第 2 集：${pair.second.title}", pair.second.title.startsWith("第 2 集"))
            assertEquals(0.0, pair.second.position, 1e-9)

            // 10) Node 侧校验完全部交互后输出 CROSS_OK 并正常退出
            assertTrue("Node 跨端脚本未在 8 秒内退出", proc.waitFor(8, TimeUnit.SECONDS))
            reader.join(800)
            val output = synchronized(nodeOut) { nodeOut.toString() }
            assertTrue("Node 脚本退出码应为 0，输出：\n$output", proc.exitValue() == 0)
            assertTrue("应输出 CROSS_OK 摘要，输出：\n$output", output.contains("CROSS_OK"))

            // 11) 扩展正常关闭连接 → 手机端收到 onClosed（用于界面切到“等待重连”）
            val reason = closedReasons.poll(4000, TimeUnit.MILLISECONDS)
            assertNotNull("扩展断开后应回调 onClosed", reason)
        } finally {
            runCatching { proc.destroyForcibly() }
            server.stop()
        }
    }

    private fun <T> poll(queue: LinkedBlockingQueue<T>, timeoutMs: Long, what: String): T =
        queue.poll(timeoutMs, TimeUnit.MILLISECONDS) ?: throw AssertionError("等待${what}超时")

    private fun awaitAck(events: LinkedBlockingQueue<ServerEvent>, timeoutMs: Long = 5000): Ack {
        val ev = poll(events, timeoutMs, "AckEvent")
        assertTrue("应收到 AckEvent，实际 $ev", ev is ServerEvent.AckEvent)
        return (ev as ServerEvent.AckEvent).ack
    }

    private fun awaitState(events: LinkedBlockingQueue<ServerEvent>, timeoutMs: Long): MediaState {
        val ev = poll(events, timeoutMs, "State 事件")
        assertTrue("应收到 State 事件，实际 $ev", ev is ServerEvent.State)
        return (ev as ServerEvent.State).state
    }

    private fun awaitAckAndState(events: LinkedBlockingQueue<ServerEvent>): Pair<Ack, MediaState> =
        awaitAck(events) to awaitState(events, 5000)

    /** 从测试工作目录（android/app）或当前目录向上找含 extension/test/cross-android.mjs 的工程根目录。 */
    private fun findWorkspaceRoot(): File? {
        val explicit = System.getProperty("mukong.root") ?: System.getenv("MUKONG_ROOT")
        val starts = listOfNotNull(explicit?.let(::File), File(System.getProperty("user.dir") ?: ".").absoluteFile)
        for (start in starts) {
            var dir: File? = start
            repeat(6) {
                val d = dir ?: return@repeat
                if (File(d, "extension/test/cross-android.mjs").isFile) return d
                dir = d.parentFile
            }
        }
        return null
    }

    private fun findNode(): File? {
        val candidates = listOfNotNull(
            System.getenv("MUKONG_NODE"),
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/usr/bin/node",
            System.getProperty("user.home")?.let { "$it/.nvm/versions/node" }
        )
        for (c in candidates) {
            val f = File(c)
            if (f.isFile && f.canExecute()) return f
        }
        // 退路：PATH 里的 node（用 sh 解析路径）
        return runCatching {
            val p = ProcessBuilder("sh", "-c", "command -v node").redirectErrorStream(true).start()
            val line = p.inputStream.bufferedReader().readLine()?.trim().orEmpty()
            p.waitFor(3, TimeUnit.SECONDS)
            if (line.isNotEmpty() && File(line).canExecute()) File(line) else null
        }.getOrNull()
    }
}
