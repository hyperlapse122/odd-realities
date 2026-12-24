package com.even.kotlin.mock

import com.even.kotlin.model.MockCalendarEvent
import com.even.kotlin.model.MockNote
import com.even.kotlin.model.MockQuickItem
import com.even.kotlin.model.MockWeather

/**
 * Local stand-ins for external services (translate, weather, calendar, notes,
 * quicklist, AI/ASR). Everything here runs offline without any account, login or
 * token; devices and UI treat this as the local backend.
 */
object MockBackend {
    private val enToEn = mapOf(
        "hello" to "Hello",
        "thank you" to "Thank you",
        "how is the weather today" to "How is the weather today?",
        "what time is it now" to "What time is it now?",
        "tell me today's schedule" to "Tell me today's schedule",
        "restroom" to "Restroom",
        "station" to "Station"
    )
    private val enToJa = mapOf(
        "hello" to "こんにちは",
        "thank you" to "ありがとうございます",
        "how is the weather today" to "今日の天気はどうですか",
        "what time is it now" to "今何時ですか",
        "tell me today's schedule" to "今日の予定を教えて",
        "restroom" to "トイレ",
        "station" to "駅"
    )
    private val enToZh = mapOf(
        "hello" to "你好",
        "thank you" to "谢谢",
        "how is the weather today" to "今天天气怎么样",
        "restroom" to "洗手间"
    )

    fun translate(text: String, targetLang: String): String {
        val t = text.trim()
        if (t.isEmpty()) return ""
        val normalized = t.trimEnd('?', '.', '!').lowercase()
        return when (targetLang.lowercase()) {
            "en" -> enToEn[normalized] ?: "[Mock EN] $t"
            "ja", "jp" -> enToJa[normalized] ?: "[Mock JA] $t"
            "zh", "cn" -> enToZh[normalized] ?: "[Mock ZH] $t"
            "ko", "kr" -> "[Mock KO] $t"
            else -> "[Mock $targetLang] $t"
        }
    }

    fun weather(): MockWeather = MockWeather(
        city = "Seoul",
        tempC = 22,
        condition = "Sunny",
        icon = 1
    )

    fun calendar(): List<MockCalendarEvent> = listOf(
        MockCalendarEvent("Design review", "10:00-11:00", "Meeting room A"),
        MockCalendarEvent("Lunch walk", "12:30-13:00", "Park"),
        MockCalendarEvent("Development meeting", "15:00-16:00", "Online")
    )

    fun sampleNotes(): List<MockNote> = listOf(
        MockNote(1L, "Welcome", "This is a sample note from Even Kotlin. You can send it to the glasses screen.")
    )

    fun sampleQuicklist(): List<MockQuickItem> = listOf(
        MockQuickItem(1L, "Drink water", done = false),
        MockQuickItem(2L, "Bring an umbrella", done = true)
    )

    fun briefingText(weather: MockWeather, events: List<MockCalendarEvent>): String = buildString {
        append("${weather.city} ${weather.condition} ${weather.tempC}°C\n")
        if (events.isEmpty()) {
            append("No events today.")
        } else {
            append("Today's events: ${events.size}\n")
            events.forEach { append("• ${it.time} ${it.title}\n") }
        }
    }

    fun quicklistText(items: List<MockQuickItem>): String = buildString {
        if (items.isEmpty()) append("No tasks.")
        items.forEach { append(if (it.done) "☑ " else "☐ ").append(it.text).append('\n') }
    }.trimEnd()

    fun aiAnswer(question: String, context: String = ""): String {
        val q = question.trim()
        val time = java.text.SimpleDateFormat("HH:mm", java.util.Locale.ENGLISH).format(java.util.Date())
        val today = java.text.SimpleDateFormat("MMM d, EEE", java.util.Locale.ENGLISH).format(java.util.Date())
        val lower = q.lowercase()
        return when {
            lower.contains("weather") ->
                "It is sunny and 22°C today. Low chance of rain. (Local mock AI)"
            lower.contains("time") ->
                "It is $time now. (Local mock AI)"
            lower.contains("schedule") || lower.contains("calendar") ->
                "Today ($today) has 3 events: Design review, Lunch walk, Development meeting. (Local mock AI)"
            lower.contains("translate") || lower.contains("translation") ->
                "Open the Translate (0x05) mini app for real-time translation. (Local mock AI)"
            lower.contains("ring") || lower.contains("r1") || lower.contains("heart") ->
                "You can check heart rate, steps, SpO2, temperature, and HRV status from the R1 ring. (Local mock AI)"
            lower.contains("help") -> context.ifBlank {
                "You can use G2 settings, EvenHub screens, translation, notes, quicklist, teleprompter, and Even AI. (Local mock AI)"
            }
            q.isEmpty() -> "How can I help? (Local mock AI)"
            else -> "This is a local mock AI response to \"$q\". It answers inside the app without a cloud account."
        }
    }

    fun transcribeText(utterance: String): String =
        utterance.trim().ifEmpty { "This is a transcription result." }

    fun conversateSummary(turns: List<String>): String =
        if (turns.isEmpty()) "No conversation yet."
        else "Conversation summary: " + turns.takeLast(3).joinToString(" / ")
}
