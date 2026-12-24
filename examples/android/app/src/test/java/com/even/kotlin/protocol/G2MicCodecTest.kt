package com.even.kotlin.protocol

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class G2MicCodecTest {
    @Test
    fun official204And205BytePacketsSliceFirst200AsLc3Stream() {
        val data204 = ByteArray(204) { (it and 0xFF).toByte() }
        val p204 = G2MicCodec.parse(data204)!!
        assertEquals(200, p204.stream.size)
        assertArrayEquals(data204.copyOfRange(0, 200), p204.stream)
        assertEquals(4, p204.trailing.size)
        assertArrayEquals(byteArrayOf(200.toByte(), 201.toByte(), 202.toByte(), 203.toByte()), p204.trailing)
        assertTrue(G2MicCodec.isOfficialLength(204))

        val data205 = ByteArray(205) { (it and 0xFF).toByte() }
        val p205 = G2MicCodec.parse(data205)!!
        assertEquals(200, p205.stream.size)
        assertEquals(5, p205.trailing.size)
        assertTrue(G2MicCodec.isOfficialLength(205))
    }

    @Test
    fun shortPacketsAreIgnoredAndFrameMathMatchesLc3() {
        assertNull(G2MicCodec.parse(ByteArray(199)))
        assertNotNull(G2MicCodec.parse(ByteArray(200)))
        assertFalse(G2MicCodec.isOfficialLength(200))
        assertEquals(200, G2MicCodec.FRAMES_PER_PACKET * G2MicCodec.LC3_FRAME_BYTES)
        assertEquals(320, G2MicCodec.PCM_BYTES_PER_FRAME)
        assertEquals(5 * 320, G2MicCodec.PCM_BYTES_PER_PACKET)
        // 40 B frame at 10 ms / 16 kHz / mono s16le = 160 samples * 2 bytes = 320 B
    }
}
