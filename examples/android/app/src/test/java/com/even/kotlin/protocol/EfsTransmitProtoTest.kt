package com.even.kotlin.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class EfsTransmitProtoTest {
    @Test
    fun startMetadataMatchesCaptureLayout() {
        val data = "{\"app\":{}}".toByteArray()
        val start = EfsTransmitProto.buildStartPayload(EfsTransmitProto.FileType.NOTIFICATION_JSON_WHITELIST, data)
        assertEquals(93, start.size)
        assertEquals(0, start[0].toInt())
        val size = (start[5].toInt() and 0xFF) or ((start[6].toInt() and 0xFF) shl 8) or
            ((start[7].toInt() and 0xFF) shl 16) or ((start[8].toInt() and 0xFF) shl 24)
        assertEquals(data.size + 2, size)
        val digest = (start[9].toInt() and 0xFF) or ((start[10].toInt() and 0xFF) shl 8) or
            ((start[11].toInt() and 0xFF) shl 16) or ((start[12].toInt() and 0xFF) shl 24)
        assertEquals(EfsTransmitProto.crc32(data), digest)
        assertEquals("user/notify_whitelist.json", String(start, 13, "user/notify_whitelist.json".length, Charsets.US_ASCII))
        assertEquals(0, start[77].toInt())
        assertEquals("01", Hex.encode(EfsTransmitProto.buildSendDataHeader()).lowercase())
        assertEquals("02", Hex.encode(EfsTransmitProto.buildResultCheck()).lowercase())
    }

    @Test
    fun chunksAndResponses() {
        val chunks = EfsTransmitProto.chunks(ByteArray(9000))
        assertEquals(listOf(4096, 4096, 808), chunks.map { it.size })
        val resp = EfsTransmitProto.parseSendResponse(byteArrayOf(0, 7))
        assertTrue(resp != null && !resp.ok && resp.rsp == EfsTransmitProto.Rsp.FAIL)
        val exp = EfsTransmitProto.parseExportResponse(byteArrayOf(1, 0, 0xAA.toByte(), 0xBB.toByte()))
        assertTrue(exp!!.ok && exp.cid == 1 && exp.extra.size == 2)
        assertFalse(EfsTransmitProto.parseSendResponse(byteArrayOf(0)) != null)
    }

    @Test
    fun notificationAndWhitelistJsonShapes() {
        val wl = NotificationFileJson.whitelistJson(NotificationFileJson.Whitelist(
            apps = listOf(NotificationFileJson.WhitelistApp("com.a", "A \"App\""))
        ))
        assertTrue(wl.contains("\"calendar_enable\":true"))
        assertTrue(wl.contains("\"app\":{\"enable\":true,\"list\":[{\"id\":\"com.a\",\"name\":\"A \\\"App\\\"\"}]"))
        assertTrue(EfsTransmitProto.crc32(wl.toByteArray()) != 0)
        val n = NotificationFileJson.AndroidNotification(
            msgId = 123, appIdentifier = "com.a", title = "Title", subtitle = "",
            message = "Line1|Line2", timeSec = 1765000000L,
            dateText = NotificationFileJson.dateText(1765000000_000L, utc = true),
            displayName = "A App"
        )
        val json = NotificationFileJson.notificationJson(n)
        assertTrue(json.startsWith("{\"android_notification\":{\"msg_id\":123,\"action\":0,\"app_identifier\":\"com.a\""))
        assertTrue(json.contains("\"message\":\"Line1|Line2\""))
        assertEquals("20251206T054640", NotificationFileJson.dateText(1765000000_000L, utc = true))
        assertTrue(NotificationFileJson.notificationJson(n).endsWith("}}"))
    }
}
