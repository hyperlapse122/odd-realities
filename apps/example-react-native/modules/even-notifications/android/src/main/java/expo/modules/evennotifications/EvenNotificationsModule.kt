package expo.modules.evennotifications

import android.Manifest
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Small Android notification capability: access status, permission request,
 * access settings intent, interruption filter, and captured events.
 * Product filtering, duplicates, and the G2 EFS protocol stay in TypeScript.
 */
class EvenNotificationsModule : Module() {
  private val mainHandler = Handler(Looper.getMainLooper())

  override fun definition() = ModuleDefinition {
    Name("EvenNotifications")
    Events("onCapturedEvent")

    OnCreate {
      instance = this@EvenNotificationsModule
    }

    OnDestroy {
      NotificationEventBridge.captureEnabled = false
      if (instance === this@EvenNotificationsModule) instance = null
    }

    AsyncFunction("getStatus") {
      statusResult()
    }

    AsyncFunction("openAccessSettings") {
      openAccessSettings()
    }

    AsyncFunction("requestPermission") {
      requestNotificationPermission()
    }

    AsyncFunction("getInterruptionFilter") {
      interruptionFilter()
    }

    AsyncFunction("drainEvents") {
      NotificationEventBridge.drain()
    }

    AsyncFunction("ackEvents") { throughSequence: Double ->
      NotificationEventBridge.ack(throughSequence.toLong())
      emptyMap<String, Any?>()
    }

    AsyncFunction("setCaptureEnabled") { enabled: Boolean ->
      NotificationEventBridge.captureEnabled = enabled
      emptyMap<String, Any?>()
    }
  }

  private fun appContextOrNull(): Context? {
    return try {
      appContext.reactContext
    } catch (_: Throwable) {
      null
    }
  }

  private fun accessGranted(context: Context): Boolean {
    return try {
      val enabled = Settings.Secure.getString(
        context.contentResolver,
        "enabled_notification_listeners"
      ) ?: return false
      val packageName = context.packageName
      enabled.split(':').any {
        it == packageName || it.startsWith("$packageName/")
      }
    } catch (_: Throwable) {
      false
    }
  }

  private fun notificationPermissionGranted(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < 33) return true
    return try {
      context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) ==
        PackageManager.PERMISSION_GRANTED
    } catch (_: Throwable) {
      false
    }
  }

  private fun statusResult(extraReason: String? = null): Map<String, Any?> {
    val context = appContextOrNull()
      ?: return mapOf(
        "supported" to true,
        "available" to false,
        "accessGranted" to false,
        "permissionGranted" to false,
        "reason" to (extraReason ?: "context_unavailable")
      )
    return mapOf(
      "supported" to true,
      "available" to true,
      "accessGranted" to accessGranted(context),
      "permissionGranted" to notificationPermissionGranted(context),
      "reason" to extraReason
    )
  }

  private fun openAccessSettings(): Map<String, Any?> {
    val context = appContextOrNull()
      ?: return mapOf("ok" to false, "reason" to "context_unavailable")
    return try {
      val intent = Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      context.startActivity(intent)
      mapOf("ok" to true, "reason" to null)
    } catch (_: Throwable) {
      mapOf("ok" to false, "reason" to "launch_failed")
    }
  }

  private fun requestNotificationPermission(): Map<String, Any?> {
    val context = appContextOrNull()
      ?: return statusResult("context_unavailable") + ("requested" to false)
    if (Build.VERSION.SDK_INT < 33) {
      return statusResult() + ("requested" to false)
    }
    if (notificationPermissionGranted(context)) {
      return statusResult() + ("requested" to false)
    }
    val activity = try {
      appContext.currentActivity
    } catch (_: Throwable) {
      null
    }
    if (activity == null) {
      return statusResult("no_activity") + ("requested" to false)
    }
    try {
      mainHandler.post {
        try {
          activity.requestPermissions(
            arrayOf(Manifest.permission.POST_NOTIFICATIONS),
            NOTIFICATION_PERMISSION_REQUEST_CODE
          )
        } catch (_: Throwable) {
        }
      }
      return statusResult() + ("requested" to true)
    } catch (_: Throwable) {
      return statusResult("request_failed") + ("requested" to false)
    }
  }

  private fun interruptionFilter(): Int? {
    val context = appContextOrNull() ?: return null
    return try {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
      manager?.currentInterruptionFilter
    } catch (_: Throwable) {
      null
    }
  }

  companion object {
    private const val NOTIFICATION_PERMISSION_REQUEST_CODE = 4242

    @Volatile
    private var instance: EvenNotificationsModule? = null

    internal fun emitCaptured(event: Map<String, Any?>) {
      val module = instance ?: return
      Handler(Looper.getMainLooper()).post {
        try {
          module.sendEvent("onCapturedEvent", event)
        } catch (_: Throwable) {
        }
      }
    }
  }
}
