package expo.modules.evennotifications

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification

/**
 * Android notification access binding only. It extracts the visible fields of
 * posted/removed notifications and hands raw events to JS through
 * NotificationEventBridge; it never forwards to G2 itself.
 */
class EvenNotificationListenerService : NotificationListenerService() {
  override fun onNotificationPosted(sbn: StatusBarNotification?) {
    if (sbn == null || !NotificationEventBridge.captureEnabled) return
    val notification = sbn.notification ?: return
    if (notification.flags and Notification.FLAG_GROUP_SUMMARY != 0) return
    val extras = notification.extras ?: return
    val title = (
      extras.getCharSequence(Notification.EXTRA_TITLE_BIG)?.toString()
        ?: extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()
      ).orEmpty().trim()
    val big = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()
    val lines = extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)
      ?.joinToString("\n") { it.toString() }?.trim()
    val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim().orEmpty()
    val message = listOf(big, lines, text).firstOrNull { !it.isNullOrBlank() }.orEmpty()
    if (title.isBlank() && message.isBlank()) return
    val subtitle = extras.getCharSequence(Notification.EXTRA_SUB_TEXT)?.toString().orEmpty()
    val appLabel = try {
      val info = packageManager.getApplicationInfo(sbn.packageName, 0)
      packageManager.getApplicationLabel(info).toString()
    } catch (_: Throwable) {
      sbn.packageName
    }
    NotificationEventBridge.capture(
      mapOf(
        "type" to "posted",
        "key" to (sbn.key ?: "${sbn.packageName}:${sbn.id}"),
        "packageName" to sbn.packageName,
        "appName" to appLabel,
        "title" to title,
        "subtitle" to subtitle,
        "message" to message,
        "timeMs" to sbn.postTime
      )
    )
  }

  override fun onNotificationRemoved(sbn: StatusBarNotification?) {
    if (sbn == null || !NotificationEventBridge.captureEnabled) return
    NotificationEventBridge.capture(
      mapOf(
        "type" to "removed",
        "key" to (sbn.key ?: "${sbn.packageName}:${sbn.id}"),
        "packageName" to sbn.packageName,
        "appName" to sbn.packageName,
        "title" to "",
        "subtitle" to "",
        "message" to "",
        "timeMs" to System.currentTimeMillis()
      )
    )
  }
}
