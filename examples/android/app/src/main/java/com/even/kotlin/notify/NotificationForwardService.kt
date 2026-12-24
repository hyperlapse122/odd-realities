package com.even.kotlin.notify

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import com.even.kotlin.EvenApplication

/**
 * Optional Android notification listener. When the user enables notification
 * access and Android forwarding in the Tools tab, posted notifications are
 * bridged to EvenBleController, which shows them on G2 as an EvenHub
 * notification overlay (the official app uses the G2 file service JSON file;
 * we use EvenHub because the efs_transmit layout is not fully analyzed).
 */
class NotificationForwardService : NotificationListenerService() {
    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        val controller = (application as? EvenApplication)?.controller ?: return
        if (!controller.isNotificationListenerEnabled()) return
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
        } catch (_: Exception) {
            sbn.packageName
        }
        controller.forwardAndroidNotification(
            key = sbn.key ?: "${sbn.packageName}:${sbn.id}",
            appId = sbn.packageName,
            appName = appLabel,
            title = title,
            subtitle = subtitle,
            message = message,
            timeMs = sbn.postTime
        )
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification?) {
        if (sbn == null) return
        val controller = (application as? EvenApplication)?.controller ?: return
        controller.dismissForwardedNotification(sbn.key ?: "${sbn.packageName}:${sbn.id}")
    }
}
