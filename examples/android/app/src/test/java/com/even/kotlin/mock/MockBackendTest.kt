package com.even.kotlin.mock

import com.even.kotlin.model.MockQuickItem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MockBackendTest {
    @Test
    fun translateUsesSampleDictionaryAndFallback() {
        assertEquals("Hello", MockBackend.translate("Hello", "en"))
        assertEquals("こんにちは", MockBackend.translate("Hello", "ja"))
        assertEquals("[Mock KO] Hello", MockBackend.translate("Hello", "ko"))
        assertTrue(MockBackend.translate("Unknown sentence", "en").startsWith("[Mock EN]"))
        assertEquals("你好", MockBackend.translate("Hello", "zh"))
        assertEquals("今日の天気はどうですか", MockBackend.translate("How is the weather today", "ja"))
        assertEquals("Tell me today's schedule", MockBackend.translate("Tell me today's schedule", "en"))
        assertEquals("", MockBackend.translate("   ", "en"))
    }

    @Test
    fun localAiTranscribeAndConversateWorkWithoutAccount() {
        assertTrue(MockBackend.aiAnswer("How is the weather today").contains("22°C"))
        assertTrue(MockBackend.aiAnswer("How to use translation").contains("Translate"))
        assertEquals("This is a transcription result.", MockBackend.transcribeText("  "))
        assertEquals("test", MockBackend.transcribeText(" test "))
        assertEquals("No conversation yet.", MockBackend.conversateSummary(emptyList()))
        assertTrue(MockBackend.conversateSummary(listOf("a", "b", "c")).contains("b / c"))
        assertTrue(MockBackend.sampleNotes().isNotEmpty())
        assertTrue(MockBackend.sampleQuicklist().isNotEmpty())
    }

    @Test
    fun briefingAndQuicklistFormatting() {
        val weather = MockBackend.weather()
        val events = MockBackend.calendar()
        val briefing = MockBackend.briefingText(weather, events)
        assertTrue(briefing.contains("Seoul"))
        assertTrue(briefing.contains("22°C"))
        assertTrue(briefing.contains("Today's events: 3"))

        val quick = MockBackend.quicklistText(listOf(MockQuickItem(1, "Water", true), MockQuickItem(2, "Walk", false)))
        assertEquals("☑ Water\n☐ Walk", quick)
    }
}
