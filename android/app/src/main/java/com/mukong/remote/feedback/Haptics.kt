package com.mukong.remote.feedback

import android.content.Context
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager

/**
 * 触觉反馈模式。
 * 每个动作有不同节奏，方便不看屏幕时凭手感区分：轻点、快进快退、切集、边界、连接/断开。
 */
class Haptics(context: Context) {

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

    private fun play(timings: LongArray, amplitudes: IntArray) {
        val v = vibrator ?: return
        if (!hasVibrator) return
        runCatching {
            val effect = if (v.hasAmplitudeControl()) {
                VibrationEffect.createWaveform(timings, amplitudes, -1)
            } else {
                VibrationEffect.createWaveform(timings, -1)
            }
            v.vibrate(effect)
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
}
