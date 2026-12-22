package com.mukong.remote.feedback

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.speech.tts.TextToSpeech
import java.util.Locale

/**
 * 盲操反馈中心：触觉节奏 + 中文语音播报。
 * 语音可随时开关；引擎尚未就绪时的首条播报会暂存，就绪后补播。
 *
 * 所有语音（TextToSpeech 绑定 / speak）与震动调用都在独立后台线程执行，
 * 公开方法只做入队，绝不在调用线程（通常是主线程）上做同步 binder 调用。
 * 个别机器/TTS 引擎的 speak、bindService 可能卡住数秒，若放在主线程会直接卡死输入与指令下发
 * （Android 输入事件约 5 秒不响应就会丢事件）。
 */
class Feedback(context: Context) {

    private val appContext = context.applicationContext

    private val voiceThread = HandlerThread("mukong-voice").apply { start() }
    private val voiceHandler = Handler(voiceThread.looper)
    private val hapticThread = HandlerThread("mukong-haptic").apply { start() }
    private val hapticHandler = Handler(hapticThread.looper)

    @Volatile
    private var speechEnabled: Boolean = true

    // 以下语音相关字段只在 voiceThread 上读写
    private var tts: TextToSpeech? = null
    private var ttsReady: Boolean = false
    private var pendingSpeech: String? = null
    private var released: Boolean = false

    private val vibrator: Vibrator? = runCatching {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val manager = context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
            manager?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }
    }.getOrNull()

    private val hasVibrator: Boolean = runCatching { vibrator?.hasVibrator() == true }.getOrDefault(false)

    init {
        voiceHandler.post { initTts() }
    }

    private fun initTts() {
        if (released) return
        runCatching {
            tts = TextToSpeech(appContext) { status ->
                // 回调线程由系统决定，统一切回语音线程处理
                voiceHandler.post { onTtsInit(status) }
            }
        }
    }

    private fun onTtsInit(status: Int) {
        if (released) {
            runCatching { tts?.shutdown() }
            tts = null
            return
        }
        if (status == TextToSpeech.SUCCESS) {
            val engine = tts ?: return
            val chinese = runCatching { engine.setLanguage(Locale.SIMPLIFIED_CHINESE) }
                .getOrDefault(TextToSpeech.LANG_NOT_SUPPORTED)
            if (chinese == TextToSpeech.LANG_MISSING_DATA || chinese == TextToSpeech.LANG_NOT_SUPPORTED) {
                runCatching { engine.setLanguage(Locale.CHINA) }
            }
            runCatching { engine.setSpeechRate(1.18f) }
            runCatching { engine.setPitch(1.0f) }
            ttsReady = true
            val pending = pendingSpeech
            pendingSpeech = null
            if (pending != null && speechEnabled) speakInternal(pending)
        }
    }

    fun setSpeechEnabled(enabled: Boolean) {
        speechEnabled = enabled
        if (!enabled) {
            voiceHandler.post {
                pendingSpeech = null
                runCatching { tts?.stop() }
            }
        }
    }

    /** 播报一条中文提示（打断上一条尚未播完的播报）。立即返回，不阻塞调用线程。 */
    fun speak(text: String) {
        if (!speechEnabled) return
        voiceHandler.post { speakInternal(text) }
    }

    private fun speakInternal(text: String) {
        if (released || !speechEnabled) return
        if (!ttsReady) {
            pendingSpeech = text
            return
        }
        runCatching {
            tts?.speak(text, TextToSpeech.QUEUE_FLUSH, null, "mukong-${SystemClock.elapsedRealtime()}")
        }
    }

    private fun play(timings: LongArray, amplitudes: IntArray) {
        if (!hasVibrator) return
        hapticHandler.post {
            val v = vibrator ?: return@post
            runCatching {
                val effect = if (v.hasAmplitudeControl()) {
                    VibrationEffect.createWaveform(timings, amplitudes, -1)
                } else {
                    VibrationEffect.createWaveform(timings, -1)
                }
                v.vibrate(effect)
            }
        }
    }

    /** 极轻的按钮触摸确认。 */
    fun softTick() = play(longArrayOf(0, 7), intArrayOf(0, 80))

    /** 一般点击 / 步长切换。 */
    fun tick() = play(longArrayOf(0, 10), intArrayOf(0, 120))

    /** 主要动作按下：快退、快进、播放暂停。 */
    fun press() = play(longArrayOf(0, 24), intArrayOf(0, 235))

    /** 长按连续快进快退时每次重复的轻脉冲。 */
    fun dragTick() = play(longArrayOf(0, 7), intArrayOf(0, 95))

    /** 上一集 / 下一集：两下清晰脉冲。 */
    fun doublePulse() = play(longArrayOf(0, 22, 55, 28), intArrayOf(0, 210, 0, 240))

    /** 连接成功：三下渐强。 */
    fun connected() = play(longArrayOf(0, 18, 45, 18, 45, 48), intArrayOf(0, 160, 0, 190, 0, 250))

    /** 连接断开：两下长震。 */
    fun disconnected() = play(longArrayOf(0, 130, 70, 140), intArrayOf(0, 245, 0, 245))

    /** 到达开头/结尾或无法继续：三下急促重脉冲。 */
    fun boundary() = play(longArrayOf(0, 42, 58, 42, 58, 110), intArrayOf(0, 255, 0, 255, 0, 255))

    /** 失败提示。 */
    fun error() = play(longArrayOf(0, 30, 45, 30, 45, 30, 45, 60), intArrayOf(0, 220, 0, 220, 0, 220, 0, 220))

    fun shutdown() {
        released = true
        speechEnabled = false
        runCatching {
            voiceHandler.post {
                runCatching { tts?.stop() }
                runCatching { tts?.shutdown() }
                tts = null
                ttsReady = false
                pendingSpeech = null
                voiceThread.quitSafely()
            }
        }
        runCatching { hapticHandler.post { hapticThread.quitSafely() } }
    }
}
