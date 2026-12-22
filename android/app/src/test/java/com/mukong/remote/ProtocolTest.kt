package com.mukong.remote.protocol

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ProtocolTest {

    // ── 设备发现应答 ──────────────────────────────

    @Test
    fun deviceReplyParsesValidPayload() {
        val raw = """{"mukong":1,"type":"device","id":"mac-001","name":"客厅电脑","platform":"macos","port":8765,"version":"1.0.0"}"""
        val d = parseDeviceReply(raw, "192.168.1.23")
        assertNotNull(d)
        assertEquals("mac-001", d!!.id)
        assertEquals("客厅电脑", d.name)
        assertEquals("macOS", d.platformLabel)
        assertEquals("192.168.1.23", d.host) // 主机取 UDP 包源地址
        assertEquals(8765, d.port)
        assertEquals("192.168.1.23:8765", d.addressLabel)
    }

    @Test
    fun deviceReplyAppliesDefaults() {
        val raw = """{"mukong":1,"type":"device","port":9000}"""
        val d = parseDeviceReply(raw, "10.0.0.8")
        assertNotNull(d)
        assertEquals("10.0.0.8", d!!.id)
        assertEquals("电脑", d.name)
        assertEquals("电脑", d.platformLabel)
        assertEquals(9000, d.port)
    }

    @Test
    fun deviceReplyRejectsInvalidPayloads() {
        assertNull(parseDeviceReply("""{"mukong":1,"type":"device","port":8765}""", ""))
        assertNull(parseDeviceReply("""{"mukong":2,"type":"device","port":8765}""", "10.0.0.2"))
        assertNull(parseDeviceReply("""{"mukong":1,"type":"welcome","port":8765}""", "10.0.0.2"))
        assertNull(parseDeviceReply("""{"mukong":1,"type":"device","port":0}""", "10.0.0.2"))
        assertNull(parseDeviceReply("""{"mukong":1,"type":"device","port":70000}""", "10.0.0.2"))
        assertNull(parseDeviceReply("""{"mukong":1,"type":"device"}""", "10.0.0.2"))
        assertNull(parseDeviceReply("not json", "10.0.0.2"))
    }

    // ── 手动地址 ──────────────────────────────────

    @Test
    fun manualAddressAcceptsCommonForms() {
        assertEquals(ManualAddress("192.168.1.23", 8765), parseManualAddress("192.168.1.23"))
        assertEquals(ManualAddress("192.168.1.23", 9000), parseManualAddress("192.168.1.23:9000"))
        assertEquals(ManualAddress("192.168.1.23", 8765), parseManualAddress("  http://192.168.1.23:8765/health "))
        assertEquals(ManualAddress("my-pc.local", 8765), parseManualAddress("my-pc.local"))
        assertEquals(ManualAddress("MY-PC", 8765), parseManualAddress("MY-PC"))
        assertEquals(ManualAddress("pc1", 1234), parseManualAddress("pc1:1234"))
    }

    @Test
    fun manualAddressRejectsInvalidInput() {
        assertNull(parseManualAddress(""))
        assertNull(parseManualAddress("   "))
        assertNull(parseManualAddress("http://"))
        assertNull(parseManualAddress("192.168.1.23:abc"))
        assertNull(parseManualAddress("192.168.1.23:0"))
        assertNull(parseManualAddress("192.168.1.23:65536"))
        assertNull(parseManualAddress("192.168.1.23:1:2"))
        assertNull(parseManualAddress("[::1]:8765"))
        assertNull(parseManualAddress("256.1.1.1"))
        assertNull(parseManualAddress("192.168.01.2"))
        assertNull(parseManualAddress("bad host"))
        assertNull(parseManualAddress("-bad.example"))
        assertNull(parseManualAddress("a..b"))
        assertNull(parseManualAddress("a".repeat(260)))
    }

    // ── 时间文本 ──────────────────────────────────

    @Test
    fun formatTimeHandlesRanges() {
        assertEquals("00:00", formatTime(0.0))
        assertEquals("00:59", formatTime(59.9))
        assertEquals("01:00", formatTime(60.0))
        assertEquals("59:59", formatTime(3599.99))
        assertEquals("1:00:00", formatTime(3600.0))
        assertEquals("1:01:01", formatTime(3661.9))
        assertEquals("--:--", formatTime(-1.0))
        assertEquals("--:--", formatTime(Double.NaN))
        assertEquals("--:--", formatTime(Double.POSITIVE_INFINITY))
    }

    @Test
    fun signedSecondsShowsDirection() {
        assertEquals("+00:20", formatSignedSeconds(20.0))
        assertEquals("-00:10", formatSignedSeconds(-10.0))
        assertEquals("+00:00", formatSignedSeconds(0.0))
        assertEquals("-00:01", formatSignedSeconds(-1.2))
        assertEquals("+1:01:01", formatSignedSeconds(3661.0))
        assertEquals("00:00", formatSignedSeconds(Double.NaN))
    }

    @Test
    fun spokenTimeIsNaturalChinese() {
        assertEquals("0 秒", speakTime(0.0))
        assertEquals("45 秒", speakTime(45.6))
        assertEquals("2 分", speakTime(120.0))
        assertEquals("2 分 15 秒", speakTime(135.0))
        assertEquals("1 小时", speakTime(3600.0))
        assertEquals("1 小时 2 分", speakTime(3720.0))
        assertEquals("未知时间", speakTime(-5.0))
        assertEquals("10 秒", speakSeconds(-10.3))
        assertEquals("30 秒", speakSeconds(30.0))
    }

    // ── 播放状态 ──────────────────────────────────

    @Test
    fun mediaStateParsesFieldsAndSupports() {
        val json = JSONObject(
            """{
                "source":"browser","sourceLabel":"浏览器 (Chrome)","title":"测试视频","hasMedia":true,
                "paused":false,"duration":100.0,"position":10.0,"rev":7,
                "supports":{"seekRel":true,"seekAbs":true,"prevNext":false,"timeline":true}
            }"""
        )
        val m = MediaState.parse(json, 1000L)
        assertEquals("browser", m.source)
        assertEquals("浏览器 (Chrome)", m.sourceLabel)
        assertEquals("测试视频", m.title)
        assertTrue(m.hasMedia)
        assertEquals(false, m.paused)
        assertEquals(100.0, m.duration, 0.0001)
        assertEquals(10.0, m.position, 0.0001)
        assertEquals(1000L, m.receivedAtElapsedMs)
        assertEquals(7L, m.rev)
        assertTrue(m.supportsSeekRel)
        assertTrue(m.supportsSeekAbs)
        assertFalse(m.supportsPrevNext)
        assertTrue(m.supportsTimeline)
        assertTrue(m.timelineKnown)
    }

    @Test
    fun mediaStateDistinguishesUnknownPausedFromFalse() {
        val missing = MediaState.parse(JSONObject("""{"hasMedia":true,"paused":null}"""), 0L)
        assertNull(missing.paused)
        val absent = MediaState.parse(JSONObject("""{"hasMedia":true}"""), 0L)
        assertNull(absent.paused)
        val paused = MediaState.parse(JSONObject("""{"hasMedia":true,"paused":true}"""), 0L)
        assertEquals(true, paused.paused)
        val playing = MediaState.parse(JSONObject("""{"hasMedia":true,"paused":false}"""), 0L)
        assertEquals(false, playing.paused)
    }

    @Test
    fun mediaStateParsesVolumeAndSupportsVolume() {
        val full = MediaState.parse(
            JSONObject("""{"hasMedia":true,"volume":63.6,"supports":{"volume":true,"timeline":true}}"""),
            0L
        )
        assertEquals(64, full.volume)
        assertTrue(full.supportsVolume)
        assertTrue(full.supportsTimeline)

        assertEquals(100, MediaState.parse(JSONObject("""{"hasMedia":true,"volume":130}"""), 0L).volume)
        assertEquals(0, MediaState.parse(JSONObject("""{"hasMedia":true,"volume":-5}"""), 0L).volume)
        assertEquals(42, MediaState.parse(JSONObject("""{"hasMedia":true,"volume":"42.4"}"""), 0L).volume)

        // 无 volume（无视频）或显式 null：保持 null；非法数值同样视为未知
        assertNull(MediaState.parse(JSONObject("""{"hasMedia":false,"volume":null}"""), 0L).volume)
        assertNull(MediaState.parse(JSONObject("""{"hasMedia":true}"""), 0L).volume)
        assertNull(MediaState.parse(JSONObject("""{"hasMedia":true,"volume":"abc"}"""), 0L).volume)
        assertFalse(MediaState.parse(JSONObject("""{"hasMedia":true,"volume":50}"""), 0L).supportsVolume)
        // supports.volume=true 但 volume=null（页面暂无视频）：支持标志与数值互相独立
        val supportedOnly = MediaState.parse(JSONObject("""{"hasMedia":false,"volume":null,"supports":{"volume":true}}"""), 0L)
        assertTrue(supportedOnly.supportsVolume)
        assertNull(supportedOnly.volume)
    }

    @Test
    fun mediaStateSanitizesBadNumbersAndDefaults() {
        val m = MediaState.parse(JSONObject("""{"hasMedia":true,"duration":-5,"position":-3,"paused":false}"""), 0L)
        assertEquals(0.0, m.duration, 0.0)
        assertEquals(0.0, m.position, 0.0)
        assertFalse(m.timelineKnown)
        assertFalse(m.supportsSeekRel)
        assertFalse(m.supportsSeekAbs)
        assertFalse(m.supportsPrevNext)
        val empty = MediaState.parse(JSONObject("{}"), 0L)
        assertEquals("none", empty.source)
        assertFalse(empty.hasMedia)
        assertFalse(empty.timelineKnown)
    }

    @Test
    fun effectivePositionExtrapolatesOnlyWhilePlaying() {
        val playing = MediaState(
            hasMedia = true, paused = false, duration = 100.0, position = 10.0,
            supportsTimeline = true, supportsSeekRel = true, receivedAtElapsedMs = 1_000L
        )
        // 播放中：按单调时钟外推
        assertEquals(10.0, playing.effectivePosition(1_000L), 0.0001)
        assertEquals(15.0, playing.effectivePosition(6_000L), 0.0001)
        // 不超过总时长
        assertEquals(100.0, playing.effectivePosition(500_000L), 0.0001)
        // 时间戳早于接收时间时不倒退
        assertEquals(10.0, playing.effectivePosition(500L), 0.0001)

        // 暂停：位置不变
        val paused = playing.copy(paused = true)
        assertEquals(10.0, paused.effectivePosition(60_000L), 0.0001)

        // 时间轴未知（键盘模式）：只返回服务端位置
        val unknown = playing.copy(supportsTimeline = false)
        assertFalse(unknown.timelineKnown)
        assertEquals(10.0, unknown.effectivePosition(60_000L), 0.0001)
    }
}
