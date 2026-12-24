package expo.modules.evenadbbridge

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * Controls the ADB BLE bridge without touching the UI, with the action names of
 * the Kotlin example:
 *
 *   adb shell am broadcast -n com.oddrealities.example/expo.modules.evenadbbridge.BleBridgeControlReceiver \
 *       -a com.even.kotlin.DEBUG_BLE_BRIDGE_START --ei port 8765
 *   adb shell am broadcast -n com.oddrealities.example/expo.modules.evenadbbridge.BleBridgeControlReceiver \
 *       -a com.even.kotlin.DEBUG_BLE_BRIDGE_STOP
 *
 * Commands run in JS against the app session, so the app must be open.
 */
class BleBridgeControlReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    if (!AdbBleBridgeServer.attached) {
      Log.w("AdbBleBridge", "Ignored ${intent?.action}: open the app first so JS can answer bridge commands")
      return
    }
    when (intent?.action) {
      ACTION_START -> {
        val port = intent.getIntExtra(EXTRA_PORT, AdbBleBridgeServer.DEFAULT_PORT).coerceIn(1024, 65535)
        AdbBleBridgeServer.start(port)
      }
      ACTION_STOP -> AdbBleBridgeServer.stop()
    }
  }

  companion object {
    const val ACTION_START = "com.even.kotlin.DEBUG_BLE_BRIDGE_START"
    const val ACTION_STOP = "com.even.kotlin.DEBUG_BLE_BRIDGE_STOP"
    const val EXTRA_PORT = "port"
  }
}
