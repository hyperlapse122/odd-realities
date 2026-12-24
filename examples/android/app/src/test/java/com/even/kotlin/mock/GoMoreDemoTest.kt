package com.even.kotlin.mock

import com.even.kotlin.protocol.R1HealthProtocol
import com.even.kotlin.protocol.RingProtocol
import com.even.kotlin.protocol.RingV2
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class GoMoreDemoTest {
    @Test
    fun r1HealthV2CommandsAndParsers() {
        val hr = RingProtocol.decode(R1HealthProtocol.heartRateTestOpen(1))!!
        assertTrue(hr.v2)
        assertEquals(RingV2.MOD_HEALTH + 1, hr.module)
        assertEquals(RingV2.CMD_HEART_RATE, hr.cmdOrdinal)
        assertEquals(RingV2.SUB_HEART_RATE_TEST_OPEN, hr.subOrdinal)
        assertEquals(4, hr.sub)

        val spo2 = RingProtocol.decode(R1HealthProtocol.spo2TestOpen(2))!!
        assertEquals(RingV2.SUB_SPO2_TEST_OPEN, spo2.subOrdinal)
        val hrv = RingProtocol.decode(R1HealthProtocol.hrvTestOpen(3))!!
        assertEquals(RingV2.SUB_HRV_TEST_OPEN, hrv.subOrdinal)
        val sportStart = RingProtocol.decode(R1HealthProtocol.sportRunStart(4))!!
        assertEquals(RingV2.MOD_SPORT + 1, sportStart.module)
        assertEquals(0, sportStart.sub) // sportRunStart wire sub = 0

        val statePkt = RingProtocol.decode(RingProtocol.encodeV2Raw(5, 3, 9, 0, byteArrayOf(0, 0, 0, 0, 0, 3)))!!
        val parsedState = R1HealthProtocol.parse(statePkt)
        assertEquals("sportState", parsedState.metric)
        assertEquals(3, parsedState.values["stateCode"])

        val runPkt = RingProtocol.decode(RingProtocol.encodeV2Raw(6, 3, 8, 0, byteArrayOf(0, 0, 0, 0x10, 0x0e, 0, 0, 0x80.toByte(), 0x0b, 0x40, 0x1f, 0, 0)))!!
        val run = R1HealthProtocol.parse(runPkt)
        assertEquals("sportRunData", run.metric)
        assertTrue(run.summary.contains("duration="))

        val vivoPkt = RingProtocol.decode(RingProtocol.encodeV2Raw(7, 2, 8, 2, byteArrayOf(0, 1, 2, 3, 4, 5, 2)))!!
        val vivo = R1HealthProtocol.parse(vivoPkt)
        assertEquals("vivo", vivo.metric)
        assertEquals(2, vivo.values["resultType"])

        // 12-byte sportRunData boundary: calories must be 0 and not throw
        val run12 = RingProtocol.decode(RingProtocol.encodeV2Raw(8, 3, 8, 0, ByteArray(12)))!!
        assertEquals(0, R1HealthProtocol.parse(run12).values["calories"])

        // temperature / hrv values surfaced
        val temp = RingProtocol.decode(RingProtocol.encodeV2Raw(9, 2, 3, 1, byteArrayOf(0x70, 0x0e)))!!
        assertEquals(3696, R1HealthProtocol.parse(temp).values["temperature"])
        val hrvPkt = RingProtocol.decode(RingProtocol.encodeV2Raw(10, 2, 4, 1, byteArrayOf(0x30, 0x00)))!!
        assertEquals(48, R1HealthProtocol.parse(hrvPkt).values["hrv"])

        // system module wire cmd 8/9 must not decode as sport commands
        val sys8 = RingProtocol.decode(RingProtocol.encodeV2Raw(11, 1, 8, 0, ByteArray(1)))!!
        assertEquals(-1, sys8.cmdOrdinal)
        val sys9 = RingProtocol.decode(RingProtocol.encodeV2Raw(12, 1, 9, 0, ByteArray(1)))!!
        assertEquals(-1, sys9.cmdOrdinal)
        // health wire cmd 9 is not sportState
        val health9 = RingProtocol.decode(RingProtocol.encodeV2Raw(13, 2, 9, 0, ByteArray(1)))!!
        assertEquals(-1, health9.cmdOrdinal)
    }
}
