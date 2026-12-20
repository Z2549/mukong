package com.mukong.remote.feedback

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.tts.TextToSpeech
import java.util.Locale

/**
 * 盲操反馈中心：触觉节奏 + 中文语音播报。
 * 语音可随时开关；引擎尚未就绪时的首条播报会暂存，就绪后补播。
 */
class Feedback(context: Context) {

    private val appContext = context.applicationContext
    private val haptics = Haptics(appContext)
    private val mainHandler = Handler(Looper.getMainLooper())

    @Volatile
    private var speechEnabled: Boolean = true

    private var tts: TextToSpeech? = null
    private var ttsReady: Boolean = false
    private var pendingSpeech: String? = null

    init {
        runCatching {
            tts = TextToSpeech(appContext) { status ->
                if (status == TextToSpeech.SUCCESS) {
                    val engine = tts ?: return@TextToSpeech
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
        }
    }

    fun setSpeechEnabled(enabled: Boolean) {
        speechEnabled = enabled
        if (!enabled) {
            pendingSpeech = null
            mainHandler.post { runCatching { tts?.stop() } }
        }
    }

    /** 播报一条中文提示（打断上一条尚未播完的播报）。 */
    fun speak(text: String) {
        if (!speechEnabled) return
        if (Looper.myLooper() == Looper.getMainLooper()) {
            speakInternal(text)
        } else {
            mainHandler.post { speakInternal(text) }
        }
    }

    private fun speakInternal(text: String) {
        if (!speechEnabled) return
        if (!ttsReady) {
            pendingSpeech = text
            return
        }
        runCatching {
            tts?.speak(text, TextToSpeech.QUEUE_FLUSH, null, "mukong-${SystemClock.elapsedRealtime()}")
        }
    }

    fun press() = haptics.press()
    fun tick() = haptics.tick()
    fun softTick() = haptics.softTick()
    fun dragTick() = haptics.dragTick()
    fun doublePulse() = haptics.doublePulse()
    fun connected() = haptics.connected()
    fun disconnected() = haptics.disconnected()
    fun boundary() = haptics.boundary()
    fun error() = haptics.error()

    fun shutdown() {
        mainHandler.removeCallbacksAndMessages(null)
        runCatching { tts?.stop() }
        runCatching { tts?.shutdown() }
        tts = null
        ttsReady = false
    }
}
