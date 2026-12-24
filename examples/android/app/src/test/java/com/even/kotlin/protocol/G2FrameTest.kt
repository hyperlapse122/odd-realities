package com.even.kotlin.protocol

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class G2FrameTest {
    @Test
    fun singlePacketRoundTrip() {
        val payload = Hex.decode("080c104f7200")!!
        val frames = G2FrameCodec.encode(G2Sid.UI_EVENHUB, payload, syncId = 7, syncBoth = true)
        assertEquals(1, frames.size)
        val f = frames[0]
        assertEquals(0xAA, f[0].toInt() and 0xFF)
        assertEquals(0x21, f[1].toInt() and 0xFF)
        assertEquals(7, f[2].toInt() and 0xFF)
        assertEquals(payload.size + 2, f[3].toInt() and 0xFF)
        assertEquals(1, f[4].toInt() and 0xFF)
        assertEquals(1, f[5].toInt() and 0xFF)
        assertEquals(G2Sid.UI_EVENHUB, f[6].toInt() and 0xFF)
        assertEquals(0x20, f[7].toInt() and 0xFF)
        assertEquals(0x79, f[f.size - 2].toInt() and 0xFF)
        assertEquals(0xCC, f[f.size - 1].toInt() and 0xFF)
        val decoded = G2FrameCodec.decode(f)
        assertNotNull(decoded)
        assertArrayEquals(payload, decoded!!.payload)
        assertEquals(0xCC79, decoded.crc)
        assertEquals(1, decoded.sourceId)
        assertEquals(2, decoded.destinationId)
    }

    @Test
    fun heartbeatFlagIsSyncBothFalse() {
        val payload = Hex.decode("080e104f6a00")!!
        val frame = G2FrameCodec.encode(
            G2Sid.UX_DEVICE_SETTINGS, payload, syncId = 9, syncBoth = false
        ).single()
        assertEquals(0x00, frame[7].toInt() and 0xFF)
        val decoded = G2FrameCodec.decode(frame)!!
        assertFalse(decoded.syncBoth)
    }

    @Test
    fun multiPacketChunkingAndReassembler() {
        val payload = ByteArray(500) { (it * 31 + 7).toByte() }
        val frames = G2FrameCodec.encode(G2Sid.UI_EVENHUB, payload, syncId = 42, mtu = 247)
        assertTrue(frames.size > 1)
        // Non-final chunk max = mtu - 15 = 232; total frame <= 8 + 232 = 240; last includes 2 CRC bytes.
        val total = frames[0][4].toInt() and 0xFF
        assertEquals(frames.size, total)
        for ((i, f) in frames.withIndex()) {
            assertTrue(f.size <= 247)
            assertEquals(42, f[2].toInt() and 0xFF)
            assertEquals(i + 1, f[5].toInt() and 0xFF)
            val chunkLen = f[3].toInt() and 0xFF
            val isLast = i == frames.lastIndex
            if (isLast) {
                assertTrue(chunkLen - 2 in 1..230)
                assertEquals(8 + chunkLen, f.size)
            } else {
                assertTrue(chunkLen <= 232)
                assertEquals(8 + chunkLen, f.size)
            }
        }
        val r = G2Reassembler()
        var msg: G2Message? = null
        for (f in frames) {
            val out = r.feed(f)
            if (out != null) msg = out
        }
        assertNotNull(msg)
        assertArrayEquals(payload, msg!!.payload)
        assertTrue(msg.crcOk)
    }

    @Test
    fun reassemblerDetectsBadCrc() {
        val payload = ByteArray(400) { it.toByte() }
        val frames = G2FrameCodec.encode(G2Sid.UI_EVENHUB, payload, syncId = 3, mtu = 247).toMutableList()
        val last = frames.last().clone()
        last[last.size - 1] = (last[last.size - 1].toInt() xor 0xFF).toByte()
        frames[frames.lastIndex] = last
        val r = G2Reassembler()
        var msg: G2Message? = null
        for (f in frames) r.feed(f)?.let { msg = it }
        assertNotNull(msg)
        assertFalse(msg!!.crcOk)
    }

    @Test
    fun officialThresholdRuleSplits231BytesIntoTwoPackets() {
        val payload = ByteArray(231) { 1 }
        val frames = G2FrameCodec.encode(G2Sid.UI_EVENHUB, payload, syncId = 1, mtu = 247)
        assertEquals(2, frames.size)
        assertEquals(2, frames[0][3].toInt() and 0xFF)
        assertEquals(229 + 2, frames[1][3].toInt() and 0xFF)
    }

    @Test
    fun invalidFramesRejected() {
        assertNull(G2FrameCodec.decode(ByteArray(0)))
        assertNull(G2FrameCodec.decode(Hex.decode("AA21010101010920")!!)) // declares payload but no data
        assertNull(G2FrameCodec.decode(Hex.decode("BB210101010109200000")!!))
    }
}
