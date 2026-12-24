package com.even.kotlin.protocol

import org.junit.Assert.assertEquals
import org.junit.Test

class Crc16Test {
    @Test
    fun ccittFalseCheckValue() {
        assertEquals(0x29B1, Crc16.compute("123456789".toByteArray()))
    }

    @Test
    fun g2KeepaliveVectorFromCapture() {
        val payload = Hex.decode("080c104f7200")!!
        assertEquals(0xCC79, Crc16.compute(payload))
    }

    @Test
    fun emptyIsInitValue() {
        assertEquals(0xFFFF, Crc16.compute(ByteArray(0)))
    }
}
