package com.mukong.remote

import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.displayCutoutPadding
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.mukong.remote.ui.ConnectedScreen
import com.mukong.remote.ui.ConnectingOverlay
import com.mukong.remote.ui.ExtensionPairScreen
import com.mukong.remote.ui.MuKongTheme
import com.mukong.remote.ui.P
import com.mukong.remote.ui.ReconnectingOverlay
import com.mukong.remote.ui.SetupScreen

/**
 * 幕控 Android 主控端入口：横屏沉浸、保持亮屏、隐藏系统栏，
 * 让整块屏幕都留给巨型盲操按钮。
 */
class MainActivity : ComponentActivity() {

    private val viewModel: RemoteViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        applyImmersive()
        setContent {
            MuKongTheme {
                val state by viewModel.uiState.collectAsStateWithLifecycle()
                MuKongApp(state = state, vm = viewModel)
            }
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) applyImmersive()
    }

    private fun applyImmersive() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.isAppearanceLightStatusBars = false
        controller.isAppearanceLightNavigationBars = false
        controller.hide(WindowInsetsCompat.Type.systemBars())
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }
    }
}

/** 按连接阶段切换页面：设备选择 ↔ 大字遥控，连接中 / 断线重连用全屏覆盖层。 */
@Composable
fun MuKongApp(state: UiState, vm: RemoteViewModel) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(P.Bg)
            .systemBarsPadding()
            .displayCutoutPadding()
    ) {
        when (state.phase) {
            ConnectionPhase.SETUP -> when (state.mode) {
                LinkMode.EXTENSION -> ExtensionPairScreen(state = state, vm = vm, modifier = Modifier.fillMaxSize())
                LinkMode.DESKTOP -> SetupScreen(state = state, vm = vm, modifier = Modifier.fillMaxSize())
            }

            ConnectionPhase.CONNECTING -> {
                SetupScreen(state = state, vm = vm, modifier = Modifier.fillMaxSize())
                ConnectingOverlay(state = state, onCancel = vm::cancelConnecting)
            }

            ConnectionPhase.CONNECTED -> ConnectedScreen(state = state, vm = vm, modifier = Modifier.fillMaxSize())

            ConnectionPhase.RECONNECTING -> {
                ConnectedScreen(state = state, vm = vm, modifier = Modifier.fillMaxSize())
                ReconnectingOverlay(
                    state = state,
                    onReconnectNow = vm::reconnectNow,
                    onDisconnect = vm::disconnectToSetup
                )
            }
        }
    }
}
