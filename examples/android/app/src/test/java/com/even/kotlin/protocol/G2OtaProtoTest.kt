package com.even.kotlin.protocol

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class G2OtaProtoTest {
    private fun hex(s: String): ByteArray = Hex.decode(s)!!

    @Test
    fun crcAndGoldenEnvelopesMatchWebflasherVectors() {
        assertEquals(0x29b1, Crc16.compute("123456789".toByteArray()))
        assertEquals(0xe1f0, Crc16.compute(byteArrayOf(0)))
        assertEquals(0x0b8a, Crc16.compute(byteArrayOf(0x02, 0x07)))

        val begin = G2OtaProto.begin(1)
        assertEquals(1, begin.size)
        assertEquals("aa2101030101c00000f0e1", Hex.encode(begin[0]).lowercase())

        val hb = G2OtaProto.heartbeat(2)
        assertEquals("aa21020801018000080e10266a00da07", Hex.encode(hb[0]).lowercase())

        val marker = G2OtaProto.control(G2OtaProto.Op.BLOCK, ByteArray(0), 2)
        assertEquals("aa2102030101c00002b2c1", Hex.encode(marker[0]).lowercase())
    }

    @Test
    fun splitsRigid232ByteFragmentsAndSharesSeq() {
        val frames = G2OtaProto.envelope(G2OtaProto.SID_BLOCK, ByteArray(233) { it.toByte() }, 0xFE)
        assertEquals(2, frames.size)
        assertEquals(0xFE, frames[0][2].toInt() and 0xFF)
        assertEquals(232, frames[0][3].toInt() and 0xFF)
        assertEquals(2, frames[0][4].toInt() and 0xFF)
        assertEquals(1, frames[0][5].toInt() and 0xFF)
        assertEquals(0xC1, frames[0][6].toInt() and 0xFF)
        assertEquals(0xFE, frames[1][2].toInt() and 0xFF)
        assertEquals(3, frames[1][3].toInt() and 0xFF)
        assertEquals(2, frames[1][5].toInt() and 0xFF)

        val block = G2OtaProto.block(ByteArray(4096), 2)
        assertEquals(19, block.size) // 1 marker + 18 data fragments
        assertTrue(block.drop(1).all { (it[2].toInt() and 0xFF) == 2 })
    }

    @Test
    fun parsesAckFixtureAndRejectsShortFrames() {
        val ack = G2OtaProto.parseAck(hex("aa1244040101c00002070000"))
        assertNotNull(ack)
        assertEquals(0x44, ack!!.sequence)
        assertEquals(0xC0, ack.sid)
        assertEquals(2, ack.opcode)
        assertEquals(7, ack.status)
        assertNull(G2OtaProto.parseAck(byteArrayOf(1, 2, 3)))
        assertArrayEquals(byteArrayOf(0), G2OtaProto.control(G2OtaProto.Op.BEGIN, ByteArray(0), 0)[0].copyOfRange(8, 9))
    }
}
