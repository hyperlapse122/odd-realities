package com.even.kotlin.debug

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MiniJsonTest {
    @Test
    fun parsesBridgeRequestWithNestedValues() {
        val text = """{"id":7,"cmd":"connect","address":"AA:BB:CC:DD:EE:FF","enable":true,"nested":{"n":-3,"list":[1,2.5,null,"x"]}}"""
        val obj = MiniJson.parse(text) as Map<*, *>
        assertEquals(7L, obj["id"])
        assertEquals("connect", obj["cmd"])
        assertEquals(true, obj["enable"])
        val nested = obj["nested"] as Map<*, *>
        assertEquals(-3L, nested["n"])
        assertEquals(listOf(1L, 2.5, null, "x"), nested["list"])
    }

    @Test
    fun stringifyEscapesAndRoundTrips() {
        val original = mapOf(
            "id" to 1L,
            "ok" to true,
            "result" to mapOf(
                "text" to "line1\n\"quoted\"\\tab\tcafé",
                "list" to listOf(1L, 2L, null, false),
                "empty" to emptyList<Any?>()
            )
        )
        val encoded = MiniJson.stringify(original)
        val decoded = MiniJson.parse(encoded) as Map<*, *>
        assertEquals(1L, decoded["id"])
        assertEquals(true, decoded["ok"])
        val result = decoded["result"] as Map<*, *>
        assertEquals("line1\n\"quoted\"\\tab\tcafé", result["text"])
        assertEquals(listOf(1L, 2L, null, false), result["list"])
        assertTrue(MiniJson.stringify(mapOf("x" to Double.NaN)).contains("null"))
    }

    @Test
    fun rejectsMalformedInput() {
        try {
            MiniJson.parse("{bad}")
            throw AssertionError("expected parse failure")
        } catch (e: IllegalArgumentException) {
            assertTrue(e.message!!.contains("expected"))
        }
        assertNull(MiniJson.parse("null"))
        assertEquals(mapOf("a" to 1L), MiniJson.parse("{\"a\":1}"))
    }
}
