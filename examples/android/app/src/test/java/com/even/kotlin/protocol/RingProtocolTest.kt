package com.even.kotlin.protocol

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RingProtocolTest {
    private fun hex(b: ByteArray) = Hex.encode(b).lowercase()

    @Test
    fun legacyPacketRoundTripStillDecodes() {
        val hash = byteArrayOf(0x97.toByte(), 0x19, 0x53, 0xF9.toByte())
        val pkt = RingProtocol.encode(1, RingCmd.PAIR_AUTH, RingSub.PAIR_AUTH, byteArrayOf(0x3F, 0x01, 0x01), RingFlags.REQUEST, 0x01, hash)
        assertEquals("00971953f964016401000000080d003f0101", hex(pkt))
        val p = RingProtocol.decode(pkt)!!
        assertFalse(p.v2)
        assertEquals(1, p.seq)
        assertEquals(0x08, p.cmd)
        assertEquals(0x0D, p.sub)
        assertEquals(RingFlags.REQUEST, p.flags)
        assertArrayEquals(byteArrayOf(0x3F, 0x01, 0x01), p.payload)
    }

    @Test
    fun pairAuthV2RoundTripWithValidCrc() {
        val pkt = RingProtocol.pairAuthInit(1)
        assertEquals(0x00, pkt[0].toInt())
        assertEquals(0x64, pkt[5].toInt())
        val p = RingProtocol.decode(pkt)!!
        assertTrue(p.v2)
        assertTrue(p.crc32Ok)
        assertTrue(p.crc16Ok)
        assertEquals(1, p.seq)
        assertEquals(1, p.module)
        assertEquals(0, p.cmdOrdinal)
        assertEquals(RingV2.SUB_PAIR_AUTH, p.subOrdinal)
        assertEquals(8, p.sub)
        assertEquals(0, p.status)
        assertEquals(13, p.declaredLength)
        assertArrayEquals(byteArrayOf(0x01), p.payload)
        assertEquals("pairAuthInit(1)", "pairAuthInit(1)")
        // Encoded model is deterministic for the same sequence id.
        assertArrayEquals(pkt, RingProtocol.pairAuthInit(1))
    }

    @Test
    fun crc16AndCrc32MatchReferenceVectors() {
        // CRC-16/IBM (poly 0xA001, init 0xFFFF)
        assertEquals(0x4B37, RingProtocol.crc16("123456789".toByteArray()))
        // CRC-32 IEEE (zlib) over "123456789"
        assertEquals(0xCBF43926L, RingProtocol.crc32("123456789".toByteArray()))
        val frame = RingProtocol.encodeV2(7, RingV2.MOD_SYSTEM, RingV2.CMD_SYSTEM, RingV2.SUB_SYSTEM_TIME, ByteArray(0))
        val decoded = RingProtocol.decode(frame)!!
        assertTrue(decoded.crc16Ok && decoded.crc32Ok)
        // Flip a payload/model byte and confirm CRC flags reject it.
        val bad = frame.copyOf()
        bad[12] = (bad[12].toInt() xor 1).toByte()
        val badDecoded = RingProtocol.decode(bad)
        // Invalid CRCs are never accepted as v2 packets (legacy fallback may still parse bytes).
        assertTrue(badDecoded == null || !badDecoded.v2)
    }

    @Test
    fun configAndTimeSyncUseV2SystemSettings() {
        val c1 = RingProtocol.decode(RingProtocol.config1Get(2))!!
        assertEquals(RingV2.WIRE_HEALTH_SETTINGS_STATUS, c1.sub)
        assertEquals(RingV2.SUB_HEALTH_SETTINGS_STATUS, c1.subOrdinal)
        val c2 = RingProtocol.decode(RingProtocol.config2Get(3))!!
        assertEquals(RingV2.WIRE_SYSTEM_SETTINGS_STATUS, c2.sub)
        assertEquals(RingV2.SUB_SYSTEM_SETTINGS_STATUS, c2.subOrdinal)
        val ts = RingProtocol.decode(RingProtocol.timeSync(4, 0x69DD330CL))!!
        assertEquals(RingV2.WIRE_SYSTEM_TIME, ts.sub)
        assertEquals(0x02, ts.status)
        assertEquals(12, ts.payload.size)
        assertEquals(0x69DD330C, (ts.payload[2].toLong() and 0xFF) or ((ts.payload[3].toLong() and 0xFF) shl 8) or
            ((ts.payload[4].toLong() and 0xFF) shl 16) or ((ts.payload[5].toLong() and 0xFF) shl 24))
    }

    @Test
    fun goMoreAlgoKeyRequestAndSetWireFormat() {
        val req = RingProtocol.decode(RingProtocol.algoKeyRequest(5))!!
        assertTrue(req.v2)
        assertEquals(1, req.module)
        assertEquals(RingV2.CMD_SYSTEM, req.cmdOrdinal)
        assertEquals(RingV2.SUB_GET_ALGO_KEY_STATUS, req.subOrdinal)
        assertEquals(11, req.sub)
        assertEquals(0, req.status)
        assertTrue(req.payload.isEmpty())

        val key64 = "0123456789abcdef".repeat(4)
        assertTrue(RingProtocol.isValidGoMorePKey(key64))
        assertEquals(64, key64.length)
        assertTrue(!RingProtocol.isValidGoMorePKey("abc123"))
        val set = RingProtocol.decode(RingProtocol.algoKeySet(6, key64))!!
        assertEquals(RingV2.SUB_SET_ALGO_KEY, set.subOrdinal)
        assertEquals(12, set.sub)
        assertEquals(RingV2.STATUS_METHOD_SET, set.status)
        assertEquals(1 + 64, set.payload.size)
        assertEquals(0x40, set.payload[0].toInt() and 0xFF)
        assertEquals(key64, String(set.payload.copyOfRange(1, set.payload.size), Charsets.UTF_8))
        assertTrue(set.crc16Ok && set.crc32Ok)

        // Official BleRing1SetAlgoKey.toBytes uses Dart String.length (UTF-16 units) as header,
        // not the UTF-8 byte count: "é" -> header 1, UTF-8 payload 2 bytes.
        val unicode = RingProtocol.decode(RingProtocol.algoKeySet(7, "é"))!!
        assertEquals(1, unicode.payload[0].toInt() and 0xFF)
        assertEquals(1 + 2, unicode.payload.size)
        assertEquals("é", String(unicode.payload.copyOfRange(1, unicode.payload.size), Charsets.UTF_8))

        // 64 UTF-16 chars but >64 UTF-8 bytes must be rejected (firmware checksums/stores 64B).
        assertTrue(!RingProtocol.isValidGoMorePKey("€".repeat(64)))
        assertEquals(192, "€".repeat(64).toByteArray(Charsets.UTF_8).size)

        // Raw byte overload preserves non-UTF-8 bytes and uses key.size as header.
        val rawKey = ByteArray(64) { (0x80 + (it and 0x3F)).toByte() }
        val rawSet = RingProtocol.decode(RingProtocol.algoKeySet(8, rawKey))!!
        assertEquals(64, rawSet.payload[0].toInt() and 0xFF)
        assertEquals(65, rawSet.payload.size)
        assertTrue(rawSet.payload.copyOfRange(1, rawSet.payload.size).contentEquals(rawKey))
    }

    @Test
    fun ackStatusOkDetection() {
        // Request status (notify/get/set) is never an ack.
        assertTrue(!RingProtocol.isAckOk(0x00))
        assertTrue(!RingProtocol.isAckOk(0x02))
        // ack type bit0=1 + ack code bits2..3=0 -> ok.
        assertTrue(RingProtocol.isAckOk(0x01))
        assertTrue(RingProtocol.isAckOk(0x03))
        // ack error codes.
        assertTrue(!RingProtocol.isAckOk(0x05))
        assertTrue(!RingProtocol.isAckOk(0x09))
        assertTrue(!RingProtocol.isAckOk(0x0D))
    }

    @Test
    fun getAlgoKeyStatusParsesStatusAndUuidFromOffset2() {
        // Official BleRing1GetAlgoKey.fromBytes reads payload[0] as status and
        // decodes the UUID string from payload[2..] (payload[1] is skipped).
        val payload = byteArrayOf(1, 0x24) + "ring-uuid-1234".toByteArray()
        val raw = RingProtocol.encodeV2Raw(9, 1, 0, 11, payload, status = 0)
        val parsed = RingProtocol.parseGetAlgoKey(RingProtocol.decode(raw)!!)!!
        assertEquals(1, parsed.status)
        assertEquals(0x24, parsed.prefixByte)
        assertEquals("ring-uuid-1234", parsed.uuid)
        val done = RingProtocol.decode(RingProtocol.encodeV2Raw(10, 1, 0, 11, byteArrayOf(0)))!!
        assertEquals(0, RingProtocol.parseGetAlgoKey(done)!!.status)
        assertEquals("", RingProtocol.parseGetAlgoKey(done)!!.uuid)
        // NUL padding is trimmed
        val padded = RingProtocol.encodeV2Raw(11, 1, 0, 11, byteArrayOf(0, 0) + "abc".toByteArray() + byteArrayOf(0, 0), status = 0)
        assertEquals("abc", RingProtocol.parseGetAlgoKey(RingProtocol.decode(padded)!!)!!.uuid)
    }

    @Test
    fun moduleAndSubWireTablesMatchOfficialLookup() {
        assertEquals(1, RingV2.moduleWire(0))
        assertEquals(2, RingV2.moduleWire(1))
        assertEquals(3, RingV2.moduleWire(2))
        assertEquals(1, RingV2.cmdWire(1))
        assertEquals(8, RingV2.cmdWire(9))
        assertEquals(9, RingV2.cmdWire(10))
        assertEquals(1, RingV2.subWire(1, RingV2.SUB_DAILY))
        assertEquals(4, RingV2.subWire(1, RingV2.SUB_HEART_RATE_TEST_OPEN))
        assertEquals(0, RingV2.subWire(7, RingV2.SUB_SPORT_RUN_START))
        assertEquals("daily", RingV2.subName(1, 1))
    }

    @Test
    fun legacyHealthPushDecodingStillWorks() {
        val raw = Hex.decode(
            "0012345678640164100002000124" + "00" +
                "670b0310ff406adc692331dd69510b5656560c5353530e515151"
        )!!
        val pkt = RingProtocol.decode(raw)!!
        // This old capture has the 15-byte legacy shape (byte 5 = 0x64, byte 7 = 0x64, length 41).
        assertFalse(pkt.v2)
        val push = RingProtocol.tryDecodeHealthPush(pkt)!!
        assertEquals("heartRate", push.kind)
        assertEquals(86, RingProtocol.extractBpm(push.tail))
    }

    @Test
    fun rejectsMalformedFrames() {
        assertNull(RingProtocol.decode(ByteArray(0)))
        assertNull(RingProtocol.decode(byteArrayOf(0x01, 0x02, 0x03)))
        val bad = ByteArray(18)
        assertNull(RingProtocol.decode(bad))
    }

    @Test
    fun reversedMacHelperForG2Fields() {
        assertArrayEquals(
            byteArrayOf(0x40, 0xFE.toByte(), 0x80.toByte(), 0x20, 0x10, 0x02),
            RingProtocol.macBytesReversedOrNull("02:10:20:80:FE:40")
        )
        assertEquals(null, RingProtocol.macBytesReversedOrNull("not-a-mac"))
    }

    @Test
    fun linkToGlassesUsesRightAndLeftReversedMac12Bytes() {
        val pkt = RingProtocol.decode(RingProtocol.linkToGlasses("02:10:20:80:FE:40", "11:22:33:44:55:66", 7))!!
        assertTrue(pkt.v2)
        assertEquals(1, pkt.module)
        assertEquals(RingV2.CMD_SYSTEM, pkt.cmdOrdinal)
        assertEquals(RingV2.SUB_ADV_START, pkt.subOrdinal)
        assertEquals(10, pkt.sub)
        assertEquals(0, pkt.status)
        assertEquals(12, pkt.payload.size)
        assertArrayEquals(
            byteArrayOf(0x40, 0xFE.toByte(), 0x80.toByte(), 0x20, 0x10, 0x02,
                0x66, 0x55, 0x44, 0x33, 0x22, 0x11),
            pkt.payload
        )
        assertTrue(pkt.crc16Ok && pkt.crc32Ok)
    }

    @Test
    fun settingsStatusPayloadLayoutMatchesWireModel() {
        val health = RingProtocol.encodeHealthSettingsStatus(0x69DD330C, true)
        assertEquals(24, health.size)
        assertEquals(0x0C, health[0].toInt() and 0xFF)
        assertEquals(0x33, health[1].toInt() and 0xFF)
        assertEquals(0xDD, health[2].toInt() and 0xFF)
        assertEquals(0x69, health[3].toInt() and 0xFF)
        assertEquals(1, health[4].toInt() and 0xFF)
        assertTrue(health.copyOfRange(5, 24).all { it == 0.toByte() })
        assertTrue(RingProtocol.describeHealthSettingsStatus(Hex.encode(health.copyOf(12))).contains("health_enable=1"))

        val sys = RingProtocol.encodeSystemSettingsStatus(0x69DD330C, 0, 1, byteArrayOf(1, 2, 3, 4, 5, 6))
        assertEquals(24, sys.size)
        assertEquals(0, sys[4].toInt() and 0xFF)
        assertEquals(1, sys[5].toInt() and 0xFF)
        assertArrayEquals(byteArrayOf(1, 2, 3, 4, 5, 6), sys.copyOfRange(6, 12))
        assertTrue(sys.copyOfRange(12, 24).all { it == 0.toByte() })
        assertTrue(RingProtocol.describeSystemSettingsStatus(Hex.encode(sys)).contains("sw_type=0 sw_status=1"))
    }

    @Test
    fun deleteRingInfoUsesWire132SetAndOneBytePayload() {
        val pkt = RingProtocol.decode(RingProtocol.deleteRingInfo(9))!!
        assertEquals(1, pkt.module)
        assertEquals(RingV2.CMD_SYSTEM, pkt.cmdOrdinal)
        assertEquals(RingV2.SUB_DELETE_RING_INFO, pkt.subOrdinal)
        assertEquals(132, pkt.sub)
        assertEquals(RingV2.STATUS_METHOD_SET, pkt.status)
        assertArrayEquals(byteArrayOf(0x02), pkt.payload)
        assertTrue(pkt.crc16Ok && pkt.crc32Ok)
        var threw = false
        try {
            RingProtocol.deleteRingInfo(10, 0x03)
        } catch (e: IllegalArgumentException) {
            threw = true
        }
        assertTrue(threw)
    }
}
