package com.even.kotlin.debug

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.even.kotlin.EvenApplication

/**
 * Controls the adb BLE bridge without touching the UI:
 *
 *   adb shell am broadcast -n com.even.kotlin/.debug.BleBridgeControlReceiver \\
 *       -a com.even.kotlin.DEBUG_BLE_BRIDGE_START --ei port 8765
 *   adb shell am broadcast -n com.even.kotlin/.debug.BleBridgeControlReceiver \\
 *       -a com.even.kotlin.DEBUG_BLE_BRIDGE_STOP
 */
class BleBridgeControlReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val controller = (context.applicationContext as? EvenApplication)?.controller ?: return
        when (intent?.action) {
            ACTION_START -> {
                val port = intent.getIntExtra(EXTRA_PORT, 8765).coerceIn(1024, 65535)
                controller.startBleBridge(port)
            }
            ACTION_STOP -> controller.stopBleBridge()
        }
    }

    companion object {
        const val ACTION_START = "com.even.kotlin.DEBUG_BLE_BRIDGE_START"
        const val ACTION_STOP = "com.even.kotlin.DEBUG_BLE_BRIDGE_STOP"
        const val EXTRA_PORT = "port"
    }
}
