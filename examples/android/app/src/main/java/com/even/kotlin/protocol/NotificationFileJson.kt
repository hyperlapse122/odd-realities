package com.even.kotlin.protocol

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * JSON files pushed through the G2 efs_transmit file service.
 *
 * Shapes match the official 2.5.0 app (android_notification_forwarding_service.dart,
 * home_controller.dart, notify_white_list.dart) and the G2CC hardware capture.
 */
object NotificationFileJson {
    data class WhitelistApp(val id: String, val name: String)
    data class Whitelist(
        val calendarEnable: Boolean = true,
        val callEnable: Boolean = true,
        val msgEnable: Boolean = true,
        val iosMailEnable: Boolean = true,
        val appEnable: Boolean = true,
        val apps: List<WhitelistApp> = defaultApps()
    )
    data class AndroidNotification(
        val msgId: Long,
        val appIdentifier: String,
        val title: String,
        val subtitle: String,
        val message: String,
        val timeSec: Long,
        val dateText: String,
        val displayName: String,
        val action: Int = 0
    )

    fun defaultApps(): List<WhitelistApp> = listOf(
        WhitelistApp("com.android.even_calendar", "Calendar"),
        WhitelistApp("com.android.even_phone", "Phone"),
        WhitelistApp("com.android.even_sms", "Messages"),
        WhitelistApp("com.google.android.gm", "Gmail"),
        WhitelistApp("com.kakao.talk", "KakaoTalk"),
        WhitelistApp("com.even.kotlin.sample", "Even Kotlin")
    )

    /** {"calendar_enable":..,"call_enable":..,"msg_enable":..,"ios_mail_enable":..,"app":{"enable":..,"list":[{"id":..,"name":..}]}} */
    fun whitelistJson(w: Whitelist): String = buildString {
        append('{')
        append("\"calendar_enable\":").append(w.calendarEnable)
        append(",\"call_enable\":").append(w.callEnable)
        append(",\"msg_enable\":").append(w.msgEnable)
        append(",\"ios_mail_enable\":").append(w.iosMailEnable)
        append(",\"app\":{\"enable\":").append(w.appEnable).append(",\"list\":[")
        w.apps.forEachIndexed { idx, app ->
            if (idx > 0) append(',')
            append("{\"id\":")
            append(quote(app.id))
            append(",\"name\":")
            append(quote(app.name))
            append('}')
        }
        append("]}}")
    }

    /** {"android_notification":{"msg_id":..,"action":0,"app_identifier":..,"title":..,"subtitle":..,"message":..,"time_s":..,"date":..,"display_name":..}} */
    fun notificationJson(n: AndroidNotification): String = buildString {
        append("{\"android_notification\":{\"msg_id\":").append(n.msgId)
        append(",\"action\":").append(n.action)
        append(",\"app_identifier\":").append(quote(n.appIdentifier))
        append(",\"title\":").append(quote(n.title))
        append(",\"subtitle\":").append(quote(n.subtitle))
        append(",\"message\":").append(quote(n.message))
        append(",\"time_s\":").append(n.timeSec)
        append(",\"date\":").append(quote(n.dateText))
        append(",\"display_name\":").append(quote(n.displayName))
        append("}}")
    }

    fun dateText(timeMs: Long, utc: Boolean = true): String {
        val fmt = SimpleDateFormat("yyyyMMdd'T'HHmmss", Locale.US)
        if (utc) fmt.timeZone = TimeZone.getTimeZone("UTC")
        return fmt.format(Date(timeMs))
    }

    fun parseWhitelistApps(raw: String?): List<WhitelistApp>? {
        if (raw.isNullOrBlank()) return null
        return raw.lineSequence().mapNotNull { line ->
            val parts = line.split('\t')
            if (parts.size >= 2 && parts[0].isNotBlank()) WhitelistApp(parts[0], parts[1])
            else null
        }.toList()
    }

    fun encodeWhitelistApps(apps: List<WhitelistApp>): String =
        apps.take(60).joinToString("\n") { "${it.id}\t${it.name}" }

    fun quote(value: String): String = buildString {
        append('"')
        for (ch in value) {
            when (ch) {
                '"' -> append("\\\"")
                '\\' -> append("\\\\")
                '\n' -> append("\\n")
                '\r' -> append("\\r")
                '\t' -> append("\\t")
                '\b' -> append("\\b")
                '\u000C' -> append("\\f")
                else -> if (ch.code < 0x20) append(String.format("\\u%04x", ch.code)) else append(ch)
            }
        }
        append('"')
    }
}
