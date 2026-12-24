package com.even.kotlin.protocol

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class R1DfuProtoTest {
    @Test
    fun commandPayloadsAndCrc() {
        assertEquals(0xcbf43926L, R1DfuProto.crc32("123456789".toByteArray()))
        assertArrayEquals(byteArrayOf(0x01, 0x02, 0x00, 0x10, 0x00, 0x00), R1DfuProto.createObjectPayload(2, 4096))
        assertArrayEquals(byteArrayOf(0x02, 0x0C, 0x00), R1DfuProto.setPrnPayload(12))
        assertArrayEquals(byteArrayOf(0x06, 0x01), R1DfuProto.selectPayload(1))
        assertArrayEquals(byteArrayOf(0x03), R1DfuProto.calcCrcPayload())
        assertArrayEquals(byteArrayOf(0x04), R1DfuProto.executePayload())
        assertArrayEquals(byteArrayOf(0x01), R1DfuProto.enterBootloaderPayload())
    }

    @Test
    fun parsesResponsesAndSelectResult() {
        val resp = R1DfuProto.parseResponse(byteArrayOf(0x60, 0x06, 0x01, 0x00, 0x10, 0x00, 0x00, 0x10, 0x00, 0x00, 0x00, 0x78, 0x56, 0x34, 0x12))
        assertNotNull(resp)
        assertTrue(resp!!.ok)
        val sel = R1DfuProto.parseSelectResult(resp)
        assertEquals(4096, sel!!.maxSize)
        assertEquals(16, sel.offset)
        assertEquals(0x12345678L, sel.crc)
        assertEquals(0x04, R1DfuProto.parseResponse(byteArrayOf(0x60, 0x04, 0x01))!!.op)
        assertEquals(0, R1DfuProto.packets(ByteArray(0)).size)
        assertEquals(8, R1DfuProto.packets(ByteArray(141)).size)
        assertEquals(1, R1DfuProto.packets(ByteArray(141)).last().size)
    }
}
