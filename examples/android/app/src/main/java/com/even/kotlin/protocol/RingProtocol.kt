package com.even.kotlin.protocol

import java.security.SecureRandom
import java.util.TimeZone
import java.util.zip.CRC32

/**
 * Even R1 ring BLE protocol.
 *
 * Protocol v2 (com.even.sg 2.5.0, `BleRing1Transfer` + `BleRing1Model` in libapp.so):
 *
 *   outer transfer:
 *     [0]     = 0x00
 *     [1..4]  = CRC-32 (IEEE, big endian) over the model bytes below
 *     [5..]   = model
 *
 *   model (12-byte header + payload, `length = 12 + payload.size`):
 *     [0]     = version (0x64)
 *     [1]     = module wire byte: 1=system, 2=health, 3=sport (enum ordinal + 1)
 *     [2]     = moduleVersion (0x64)
 *     [3..4]  = serialId (u16 LE, increments per request; official `calculateTransSyncId`)
 *     [5]     = status byte: bit0=statusZero (notify=0/ack=1), bit1=getStatus (get=0/set=1),
 *               bits2..3=statusAck (0=ok)
 *     [6]     = cmd wire byte (`BleRing1Cmd` mapped through `toBytes`)
 *     [7]     = subCmd wire byte (`BleRing1SubCmd.subCmd(cmd)` lookup table, NOT enum ordinal)
 *     [8..9]  = length u16 LE (12 + payload size)
 *     [10..11]= CRC-16/IBM (poly 0xA001, init 0xFFFF, no final xor) over the model with
 *               bytes 10..11 zeroed, stored u16 LE
 *     [12..]  = payload
 *
 * Legacy 15-byte compact frames from the older app/firmware are still decoded
 * (`isV2 = false`) so older captures remain readable, but all requests are
 * emitted in v2 format.
 */
object RingFlags {
    const val REQUEST = 0x0000
    const val SET = 0x0001
    const val PUSH = 0x0002
    const val RESPONSE = 0x0003
}

/** Legacy / compatibility wire names (older compact protocol and old captures). */
object RingCmd {
    const val HEART_RATE = 0x01
    const val FIRMWARE = 0x02
    const val TEMPERATURE = 0x03
    const val HRV = 0x04
    const val ACTIVITY = 0x05
    const val SLEEP = 0x06
    const val SPORT_RUN_CTRL = 0x07
    const val PAIR_AUTH = 0x08
    const val HEALTH_SETTING = 0x09
    const val LINK_TO_GLASSES = 0x0A
    const val ALGO_KEY = 0x0B
    const val CONFIG1 = 0x0E
    const val CONFIG2 = 0x0F
    const val SERIAL = 0x11
    const val PHONE_STATUS = 0x7E
    const val PHONE_STATUS_ACK = 0x7F
}

object RingSub {
    const val PAIR_AUTH = 0x0D
    const val CONFIG_GET = 0x0C
    const val HRV_INIT = 0x18
    const val TIME_SYNC = 0x12
    const val LINK_TO_GLASSES = 0x12
    const val HEART_RATE_PUSH = 0x24
    const val ACTIVITY_PUSH = 0x20
    const val MULTI_PUSH = 0x28
    const val FIRMWARE_RESPONSE = 0x2C
    const val SERIAL_PUSH = 0x85
}

/** R1 v2 module / command / subcommand ordinals from `ble_ring1_enum.dart`. */
object RingV2 {
    // Module enum ordinals
    const val MOD_SYSTEM = 0
    const val MOD_HEALTH = 1
    const val MOD_SPORT = 2

    // BleRing1Cmd enum ordinals
    const val CMD_SYSTEM = 0
    const val CMD_HEART_RATE = 1
    const val CMD_SPO2 = 2
    const val CMD_TEMPERATURE = 3
    const val CMD_HRV = 4
    const val CMD_ACTIVITY = 5
    const val CMD_SLEEP = 6
    const val CMD_SPORT_RUN_CTRL = 7
    const val CMD_SPORT_RUN_DATA = 8
    const val CMD_VIVO = 9
    const val CMD_SPORT_STATE = 10

    // BleRing1SubCmd enum ordinals
    const val SUB_DEVICE_STATUS = 0
    const val SUB_DEVICE_INFO = 1
    const val SUB_WEAR_STATUS = 2
    const val SUB_USER_INFO = 3
    const val SUB_SYSTEM_TIME = 4
    const val SUB_TOUCH_STATUS = 5
    const val SUB_TOUCH_SWITCH = 6
    const val SUB_PAIR_AUTH = 7
    const val SUB_OTA_START = 8
    const val SUB_ADV_START = 9
    const val SUB_GET_ALGO_KEY_STATUS = 10
    const val SUB_SET_ALGO_KEY = 11
    const val SUB_HEALTH_SETTINGS_STATUS = 12
    const val SUB_SYSTEM_SETTINGS_STATUS = 13
    const val SUB_DEVICE_SN = 14
    const val SUB_NV_RECOVER = 15
    const val SUB_POWER_CONTROL = 16
    const val SUB_PAIR_DELETE = 17
    const val SUB_PACKET_ACK = 18
    const val SUB_HEARTBEAT_PACK = 19
    const val SUB_RING_GLASSES_HEARTBEAT_PACK = 20
    const val SUB_RING_GLASSES_SHAKE_HANDS = 21
    const val SUB_REMOVE_RING_NOTIFY = 22
    const val SUB_DELETE_RING_INFO = 23
    const val SUB_DAILY = 24
    const val SUB_POINT = 25
    const val SUB_ALL_DAY_ACTIVITY = 26
    const val SUB_MEASURE = 27
    const val SUB_FORCE_AWAKE = 28
    const val SUB_SLEEP_REPORT_READY = 29
    const val SUB_REPORT_ENABLE = 30
    const val SUB_SPORT_RUN_START = 31
    const val SUB_SPORT_RUN_STOP = 32
    const val SUB_SPORT_RUN_DATA = 33
    const val SUB_SPORT_STATE = 34
    const val SUB_VIVO_STATE = 35
    const val SUB_HRV_TEST_OPEN = 36
    const val SUB_HEART_RATE_TEST_OPEN = 37
    const val SUB_HEART_RATE_TEST_CLOSE = 38
    const val SUB_SPO2_TEST_OPEN = 39
    const val SUB_VIVO_TEST_OPEN = 40
    const val SUB_HEARTBEAT_V2 = 41
    const val SUB_REPORT_TIME = 42

    // Wire sub bytes (from BleRing1SubCmd.subCmd(cmd) lookup table)
    const val WIRE_DEVICE_STATUS = 1
    const val WIRE_DEVICE_INFO = 2
    const val WIRE_WEAR_STATUS = 3
    const val WIRE_USER_INFO = 4
    const val WIRE_SYSTEM_TIME = 5
    const val WIRE_TOUCH_STATUS = 6
    const val WIRE_TOUCH_SWITCH = 7
    const val WIRE_PAIR_AUTH = 8
    const val WIRE_OTA_START = 9
    const val WIRE_ADV_START = 10
    const val WIRE_GET_ALGO_KEY_STATUS = 11
    const val WIRE_SET_ALGO_KEY = 12
    const val WIRE_HEALTH_SETTINGS_STATUS = 14
    const val WIRE_SYSTEM_SETTINGS_STATUS = 15
    const val WIRE_DEVICE_SN = 16
    const val WIRE_HEARTBEAT_V2 = 133
    const val WIRE_REPORT_TIME = 134

    // status byte helpers (BleRing1Model._statusByte)
    const val STATUS_NOTIFY = 0x00
    const val STATUS_ACK_TYPE = 0x01
    const val STATUS_METHOD_SET = 0x02

    fun moduleWire(moduleOrdinal: Int): Int = when (moduleOrdinal) {
        0 -> 1
        1 -> 2
        2 -> 3
        else -> 127
    }

    /** `BleRing1Model.toBytes` cmd byte mapping. */
    fun cmdWire(cmdOrdinal: Int): Int = when (cmdOrdinal) {
        in 0..8 -> cmdOrdinal
        9 -> 8
        10 -> 9
        else -> 127
    }

    /**
     * `BleRing1SubCmd.subCmd(cmd)` lookup table. The returned byte is the wire
     * sub byte for the given (cmd enum ordinal, sub enum ordinal) pair.
     */
    fun subWire(cmdOrdinal: Int, subOrdinal: Int): Int? = when (cmdOrdinal) {
        0 -> when (subOrdinal) {
            0 -> 1; 1 -> 2; 2 -> 3; 3 -> 4; 4 -> 5; 5 -> 6; 6 -> 7; 7 -> 8
            8 -> 9; 9 -> 10; 10 -> 11; 11 -> 12; 12 -> 14; 13 -> 15; 14 -> 16
            15 -> 17; 16 -> 18; 17 -> 19; 18 -> 126; 19 -> 127; 20 -> 128
            21 -> 129; 22 -> 130; 23 -> 132; 41 -> 133; 42 -> 134
            else -> null
        }
        1 -> when (subOrdinal) { 24 -> 1; 25 -> 2; 27 -> 3; 37 -> 4; 38 -> 5; else -> null }
        2 -> when (subOrdinal) { 24 -> 1; 25 -> 2; 27 -> 3; 39 -> 4; else -> null }
        3 -> when (subOrdinal) { 24 -> 1; 25 -> 2; 27 -> 3; else -> null }
        4 -> when (subOrdinal) { 24 -> 1; 25 -> 2; 27 -> 3; 36 -> 4; else -> null }
        5 -> when (subOrdinal) { 24 -> 1; 26 -> 2; else -> null }
        6 -> when (subOrdinal) { 24 -> 1; 28 -> 2; 29 -> 3; else -> null }
        7 -> when (subOrdinal) { 31 -> 0; 32 -> 1; else -> null }
        8 -> when (subOrdinal) { 33 -> 0; else -> null }
        9 -> when (subOrdinal) { 35 -> 1; 40 -> 2; else -> null }
        10 -> when (subOrdinal) { 34 -> 0; else -> null }
        else -> null
    }

    /** Reverse lookup used by the decoder to expose readable enum ordinals. */
    fun subOrdinal(cmdOrdinal: Int, wireSub: Int): Int? {
        for (o in 0..42) if (subWire(cmdOrdinal, o) == wireSub) return o
        return null
    }

    fun subName(cmdOrdinal: Int, wireSub: Int): String = when (subOrdinal(cmdOrdinal, wireSub)) {
        0 -> "deviceStatus"; 1 -> "deviceInfo"; 2 -> "wearStatus"; 3 -> "userInfo"
        4 -> "systemTime"; 5 -> "touchStatus"; 6 -> "touchSwitch"; 7 -> "pairAuth"
        8 -> "otaStart"; 9 -> "advStart"; 10 -> "getAlgoKeyStatus"; 11 -> "setAlgoKey"
        12 -> "healthSettingsStatus"; 13 -> "systemSettingsStatus"; 14 -> "deviceSn"
        15 -> "nvRecover"; 16 -> "powerControl"; 17 -> "pairDelete"; 18 -> "packetAck"
        19 -> "heartbeatPack"; 20 -> "ringGlassesHeartbeatPack"; 21 -> "ringGlassesShakeHands"
        22 -> "removeRingNotify"; 23 -> "deleteRingInfo"; 24 -> "daily"; 25 -> "point"
        26 -> "allDayActivity"; 27 -> "measure"; 28 -> "forceAwake"; 29 -> "sleepReportReady"
        30 -> "reportEnable"; 31 -> "sportRunStart"; 32 -> "sportRunStop"; 33 -> "sportRunData"
        34 -> "sportState"; 35 -> "vivoState"; 36 -> "hrvTestOpen"; 37 -> "heartRateTestOpen"
        38 -> "heartRateTestClose"; 39 -> "spo2TestOpen"; 40 -> "vivoTestOpen"
        41 -> "heartbeatV2"; 42 -> "reportTime"
        else -> "sub#$wireSub"
    }
}

data class RingPacket(
    val seqGroup: Int,
    val seq: Int,
    val flags: Int,
    val cmd: Int,
    val sub: Int,
    val payload: ByteArray,
    val hash: ByteArray,
    val v2: Boolean = false,
    val module: Int = 0,
    val cmdOrdinal: Int = -1,
    val subOrdinal: Int = -1,
    val status: Int = 0,
    val version: Int = 0,
    val moduleVersion: Int = 0,
    val declaredLength: Int = 0,
    val crc16: Int = 0,
    val crc32: Long = 0,
    val crc16Ok: Boolean = true,
    val crc32Ok: Boolean = true
)

data class RingHealthPush(
    val cmd: Int,
    val sub: Int,
    val kind: String,
    val flagByte: Int,
    val windowStartUnix: Long,
    val sampleUnix: Long,
    val tail: ByteArray,
    val payload: ByteArray
)

data class RingFirmware(val hw: String, val sw: String)

object RingProtocol {
    private val rng = SecureRandom()

    fun randomBytes(n: Int): ByteArray = ByteArray(n).also { rng.nextBytes(it) }

    /** Legacy 15-byte frame encoder (kept for old captures/tools). */
    fun encode(
        seq: Int, cmd: Int, sub: Int, payload: ByteArray = ByteArray(0),
        flags: Int = RingFlags.REQUEST, seqGroup: Int = 0x01, hash: ByteArray? = null
    ): ByteArray {
        val h = hash ?: randomBytes(4)
        require(h.size == 4) { "ring packet hash must be 4 bytes" }
        val out = ByteArray(15 + payload.size)
        out[0] = 0x00
        System.arraycopy(h, 0, out, 1, 4)
        out[5] = 0x64
        out[6] = seqGroup.toByte()
        out[7] = 0x64
        out[8] = (seq and 0xFF).toByte()
        out[9] = ((flags shr 8) and 0xFF).toByte()
        out[10] = (flags and 0xFF).toByte()
        out[11] = 0x00
        out[12] = (cmd and 0xFF).toByte()
        out[13] = (sub and 0xFF).toByte()
        out[14] = 0x00
        System.arraycopy(payload, 0, out, 15, payload.size)
        return out
    }

    /** CRC-16/IBM (poly 0xA001, init 0xFFFF), as in `BleRing1Model._calculateRing1Crc16`. */
    fun crc16(data: ByteArray, offset: Int = 0, length: Int = data.size - offset): Int {
        var crc = 0xFFFF
        var i = offset
        val end = offset + length
        while (i < end) {
            crc = crc xor (data[i].toInt() and 0xFF)
            var bit = 0
            while (bit < 8) {
                crc = if ((crc and 1) != 0) (crc ushr 1) xor 0xA001 else crc ushr 1
                bit++
            }
            i++
        }
        return crc and 0xFFFF
    }

    fun crc32(data: ByteArray): Long = CRC32().apply { update(data) }.value and 0xFFFFFFFFL

    /**
     * Encodes a v2 request.
     * [moduleOrdinal] is the Dart enum ordinal (0 system, 1 health, 2 sport),
     * [cmdOrdinal] the BleRing1Cmd ordinal, [subOrdinal] the BleRing1SubCmd ordinal.
     */
    fun encodeV2(
        serialId: Int,
        moduleOrdinal: Int,
        cmdOrdinal: Int,
        subOrdinal: Int,
        payload: ByteArray = ByteArray(0),
        status: Int = 0,
        version: Int = 0x64,
        moduleVersion: Int = 0x64
    ): ByteArray {
        val subWire = RingV2.subWire(cmdOrdinal, subOrdinal)
            ?: throw IllegalArgumentException("unknown R1 sub ordinal $subOrdinal for cmd $cmdOrdinal")
        return encodeV2Raw(
            serialId = serialId,
            moduleWire = RingV2.moduleWire(moduleOrdinal),
            cmdWire = RingV2.cmdWire(cmdOrdinal),
            subWire = subWire,
            payload = payload,
            status = status,
            version = version,
            moduleVersion = moduleVersion
        )
    }

    /** Low-level v2 encoder using already-mapped wire bytes (used for raw debug sends). */
    fun encodeV2Raw(
        serialId: Int,
        moduleWire: Int,
        cmdWire: Int,
        subWire: Int,
        payload: ByteArray = ByteArray(0),
        status: Int = 0,
        version: Int = 0x64,
        moduleVersion: Int = 0x64
    ): ByteArray {
        val totalLen = 12 + payload.size
        val model = ByteArray(totalLen)
        model[0] = (version and 0xFF).toByte()
        model[1] = (moduleWire and 0xFF).toByte()
        model[2] = (moduleVersion and 0xFF).toByte()
        model[3] = (serialId and 0xFF).toByte()
        model[4] = ((serialId shr 8) and 0xFF).toByte()
        model[5] = (status and 0xFF).toByte()
        model[6] = (cmdWire and 0xFF).toByte()
        model[7] = (subWire and 0xFF).toByte()
        model[8] = (totalLen and 0xFF).toByte()
        model[9] = ((totalLen shr 8) and 0xFF).toByte()
        model[10] = 0
        model[11] = 0
        System.arraycopy(payload, 0, model, 12, payload.size)
        val c16 = crc16(model)
        model[10] = (c16 and 0xFF).toByte()
        model[11] = ((c16 shr 8) and 0xFF).toByte()
        val c32 = crc32(model)
        val out = ByteArray(5 + model.size)
        out[0] = 0x00
        out[1] = ((c32 shr 24) and 0xFF).toByte()
        out[2] = ((c32 shr 16) and 0xFF).toByte()
        out[3] = ((c32 shr 8) and 0xFF).toByte()
        out[4] = (c32 and 0xFF).toByte()
        System.arraycopy(model, 0, out, 5, model.size)
        return out
    }

    fun decode(buf: ByteArray): RingPacket? {
        if (buf.size < 15 || buf[0].toInt() != 0x00) return null
        // v2: 5-byte outer transfer + 12-byte model header + payload
        if (buf.size >= 17 && (buf[5].toInt() and 0xFF) == 0x64 && (buf[7].toInt() and 0xFF) == 0x64) {
            val model = buf.copyOfRange(5, buf.size)
            val declaredLen = (model[8].toInt() and 0xFF) or ((model[9].toInt() and 0xFF) shl 8)
            if (declaredLen == model.size) {
                val storedCrc32 = ((buf[1].toLong() and 0xFF) shl 24) or
                    ((buf[2].toLong() and 0xFF) shl 16) or
                    ((buf[3].toLong() and 0xFF) shl 8) or
                    (buf[4].toLong() and 0xFF)
                val calcCrc32 = crc32(model)
                val storedCrc16 = (model[10].toInt() and 0xFF) or ((model[11].toInt() and 0xFF) shl 8)
                val zeroed = model.copyOf()
                zeroed[10] = 0; zeroed[11] = 0
                val calcCrc16 = crc16(zeroed)
                // Legacy captures can coincidentally have the 0x64 markers and a length-like
                // byte; only treat as v2 when both CRCs validate.
                if (storedCrc32 == calcCrc32 && storedCrc16 == calcCrc16) {
                val moduleWire = model[1].toInt() and 0xFF
                val cmdWire = model[6].toInt() and 0xFF
                val subWire = model[7].toInt() and 0xFF
                val moduleOrdinal = moduleWire - 1
                // Reverse cmd wire mapping (9=system, 1..7 same, 8=runData/vivo collapsed, 0..7 etc.)
                val cmdOrdinal = when (cmdWire) {
                    0, 1, 2, 3, 4, 5, 6, 7 -> cmdWire
                    8 -> when (moduleOrdinal) {
                        RingV2.MOD_HEALTH -> RingV2.CMD_VIVO
                        RingV2.MOD_SPORT -> RingV2.CMD_SPORT_RUN_DATA
                        else -> -1
                    }
                    9 -> if (moduleOrdinal == RingV2.MOD_SPORT) RingV2.CMD_SPORT_STATE else -1
                    else -> -1
                }
                return RingPacket(
                    seqGroup = moduleWire,
                    seq = (model[3].toInt() and 0xFF) or ((model[4].toInt() and 0xFF) shl 8),
                    flags = model[5].toInt() and 0xFF,
                    cmd = cmdWire,
                    sub = subWire,
                    payload = model.copyOfRange(12, model.size),
                    hash = buf.copyOfRange(1, 5),
                    v2 = true,
                    module = moduleWire,
                    cmdOrdinal = cmdOrdinal,
                    subOrdinal = if (cmdOrdinal >= 0) RingV2.subOrdinal(cmdOrdinal, subWire) ?: -1 else -1,
                    status = model[5].toInt() and 0xFF,
                    version = model[0].toInt() and 0xFF,
                    moduleVersion = model[2].toInt() and 0xFF,
                    declaredLength = declaredLen,
                    crc16 = storedCrc16,
                    crc32 = storedCrc32,
                    crc16Ok = true,
                    crc32Ok = true
                )
                }
            }
        }
        // legacy 15-byte compact frame
        if (buf.size < 15) return null
        if ((buf[5].toInt() and 0xFF) != 0x64 || (buf[7].toInt() and 0xFF) != 0x64) return null
        return RingPacket(
            seqGroup = buf[6].toInt() and 0xFF,
            seq = buf[8].toInt() and 0xFF,
            flags = ((buf[9].toInt() and 0xFF) shl 8) or (buf[10].toInt() and 0xFF),
            cmd = buf[12].toInt() and 0xFF,
            sub = buf[13].toInt() and 0xFF,
            payload = buf.copyOfRange(15, buf.size),
            hash = buf.copyOfRange(1, 5)
        )
    }

    // ---------------- v2 command builders ----------------

    /** Pair-auth init: module=system, cmd=system, sub=pairAuth, payload `[0x01]` (PHONE). */
    fun pairAuthInit(seq: Int, payload: ByteArray = byteArrayOf(0x01)): ByteArray =
        encodeV2(seq, RingV2.MOD_SYSTEM, RingV2.CMD_SYSTEM, RingV2.SUB_PAIR_AUTH, payload, 0)

    /** Health settings status query (previously called config1). */
    fun config1Get(seq: Int): ByteArray =
        encodeV2(seq, RingV2.MOD_SYSTEM, RingV2.CMD_SYSTEM, RingV2.SUB_HEALTH_SETTINGS_STATUS, ByteArray(0), 0)

    /** System settings status query (previously called config2). */
    fun config2Get(seq: Int): ByteArray =
        encodeV2(seq, RingV2.MOD_SYSTEM, RingV2.CMD_SYSTEM, RingV2.SUB_SYSTEM_SETTINGS_STATUS, ByteArray(0), 0)

    /**
     * Time sync: module=system, cmd=system, sub=systemTime, payload 12 bytes:
     *   [0..1] timezone offset in hours (i16 LE)
     *   [2..5] unix seconds (u32 LE)
     *   [6..11] zero
     * status method = SET (bit1 = 0x02).
     */
    fun timeSync(seq: Int, unixSec: Long = System.currentTimeMillis() / 1000): ByteArray {
        val tzHours = TimeZone.getDefault().getOffset(unixSec * 1000L) / 3_600_000
        val ts = unixSec.toInt()
        val p = ByteArray(12)
        p[0] = (tzHours and 0xFF).toByte()
        p[1] = ((tzHours shr 8) and 0xFF).toByte()
        p[2] = (ts and 0xFF).toByte()
        p[3] = ((ts shr 8) and 0xFF).toByte()
        p[4] = ((ts shr 16) and 0xFF).toByte()
        p[5] = ((ts shr 24) and 0xFF).toByte()
        return encodeV2(seq, RingV2.MOD_SYSTEM, RingV2.CMD_SYSTEM, RingV2.SUB_SYSTEM_TIME, p, RingV2.STATUS_METHOD_SET)
    }

    /** HRV test open (health module): cmd=hrv, sub=hrvTestOpen, no payload. */
    fun hrvInit(seq: Int): ByteArray =
        encodeV2(seq, RingV2.MOD_HEALTH, RingV2.CMD_HRV, RingV2.SUB_HRV_TEST_OPEN, ByteArray(0), 0)

    /**
     * Bind ring to G2 host MACs (v2 system subWire 10 / firmware handler 0x0a).
     *
     * `BleRing1SystemHostMac.toBytes` concatenates `_rightMacBytes` then
     * `_leftMacBytes`, each `StringExt.macToBytes(isReserve: true)` (reversed 6B),
     * and R1 firmware rejects payloads shorter than 12 bytes. The official app
     * skips sending when either lens address is missing (`isComplete`).
     */
    fun linkToGlasses(rightGlassesMac: String, leftGlassesMac: String, seq: Int): ByteArray {
        val right = macBytesReversedOrNull(rightGlassesMac)
            ?: throw IllegalArgumentException("invalid right MAC: $rightGlassesMac")
        val left = macBytesReversedOrNull(leftGlassesMac)
            ?: throw IllegalArgumentException("invalid left MAC: $leftGlassesMac")
        val p = right + left
        return encodeV2Raw(
            serialId = seq,
            moduleWire = 1,
            cmdWire = 0,
            subWire = 10,
            payload = p,
            status = 0
        )
    }

    /** GoMore algorithm key status query: module=system, cmd=system, sub=getAlgoKeyStatus (wire 11). */
    fun algoKeyRequest(seq: Int): ByteArray =
        encodeV2(seq, RingV2.MOD_SYSTEM, RingV2.CMD_SYSTEM, RingV2.SUB_GET_ALGO_KEY_STATUS, ByteArray(0), 0)

    /** R1 firmware 2.5.0 `FUN_00072dd0` accepts only pKey length 0x40 (64). */
    const val GOMORE_PKEY_LENGTH = 64

    /**
     * Firmware stores/checksums exactly 0x40 bytes; the header byte is Dart
     * String.length (UTF-16 units). Only ASCII keys satisfy both length==64 and
     * UTF-8 byte length==64, so reject non-ASCII 64-char strings too.
     */
    fun isValidGoMorePKey(pkey: String): Boolean =
        pkey.length == GOMORE_PKEY_LENGTH && pkey.toByteArray(Charsets.UTF_8).size == GOMORE_PKEY_LENGTH

    /** Response status byte: ack type (bit0=1) and ack code bits2..3 == 0 (ok). */
    fun isAckOk(status: Int): Boolean = (status and 0x01) != 0 && ((status shr 2) and 0x03) == 0

    /**
     * GoMore algorithm key set: module=system, cmd=system, sub=setAlgoKey (wire 12),
     * payload = `[pkey.length (u8)] + pkey UTF-8` (`BleRing1SetAlgoKey.toBytes`).
     * The leading byte is Dart `String.length` (UTF-16 code units), NOT the UTF-8
     * byte length; firmware checks this byte equals 0x40 (64 chars).
     * status method = SET (0x02).
     */
    fun algoKeySet(seq: Int, pkey: String): ByteArray {
        require(pkey.isNotEmpty() && pkey.length <= 255) { "pkey String.length must be 1..255" }
        val bytes = pkey.toByteArray(Charsets.UTF_8)
        require(bytes.size <= 0xFFFF) { "pkey UTF-8 length too long" }
        val p = ByteArray(1 + bytes.size)
        p[0] = pkey.length.toByte()
        System.arraycopy(bytes, 0, p, 1, bytes.size)
        return encodeV2(seq, RingV2.MOD_SYSTEM, RingV2.CMD_SYSTEM, RingV2.SUB_SET_ALGO_KEY, p, RingV2.STATUS_METHOD_SET)
    }

    /** Byte-array overload: preserves raw bytes (may be non-UTF-8) and uses key.size as header. */
    fun algoKeySet(seq: Int, key: ByteArray): ByteArray {
        require(key.isNotEmpty() && key.size <= 255) { "pkey byte length must be 1..255" }
        val p = ByteArray(1 + key.size)
        p[0] = key.size.toByte()
        System.arraycopy(key, 0, p, 1, key.size)
        return encodeV2(seq, RingV2.MOD_SYSTEM, RingV2.CMD_SYSTEM, RingV2.SUB_SET_ALGO_KEY, p, RingV2.STATUS_METHOD_SET)
    }

    fun buildCommand(
        seq: Int,
        moduleOrdinal: Int,
        cmdOrdinal: Int,
        subOrdinal: Int,
        payload: ByteArray = ByteArray(0),
        setMethod: Boolean = false,
        ackType: Boolean = false
    ): ByteArray = encodeV2(
        serialId = seq,
        moduleOrdinal = moduleOrdinal,
        cmdOrdinal = cmdOrdinal,
        subOrdinal = subOrdinal,
        payload = payload,
        status = (if (ackType) RingV2.STATUS_ACK_TYPE else 0) or (if (setMethod) RingV2.STATUS_METHOD_SET else 0)
    )

    data class GetAlgoKey(val status: Int, val uuid: String, val prefixByte: Int = 0)

    /**
     * Parses `BleRing1GetAlgoKey.fromBytes`: payload[0] is status; the official
     * model decodes the UUID string from payload[2..] (payload[1] is skipped;
     * likely length/reserved). Earlier analysis decoded from [1..],
     * which would prepend that byte to the UUID.
     */
    fun parseGetAlgoKey(p: RingPacket): GetAlgoKey? {
        if (!p.v2 || p.cmdOrdinal != RingV2.CMD_SYSTEM || p.subOrdinal != RingV2.SUB_GET_ALGO_KEY_STATUS) return null
        if (p.payload.isEmpty()) return null
        val status = p.payload[0].toInt() and 0xFF
        val prefix = if (p.payload.size > 1) p.payload[1].toInt() and 0xFF else 0
        val raw = if (p.payload.size > 2) p.payload.copyOfRange(2, p.payload.size) else ByteArray(0)
        val uuid = String(raw, Charsets.UTF_8).trimEnd('\u0000')
        return GetAlgoKey(status, uuid, prefix)
    }

    /**
     * Health settings status payload (`BleRing1HealthSettingsStatus.toBytes` is a
     * 24B buffer; the app model has toBytes/forHealthEnable but no fromBytes, so
     * the firmware GET response layout is not confirmed yet):
     *   [0..3] settings_time u32 LE (Unix seconds)
     *   [4]    health_enable (0/1)
     *   [5..11] reserved (forHealthEnable fills 7 zeros; exact list use is not fully traced)
     */
    fun encodeHealthSettingsStatus(unixSec: Long, enable: Boolean): ByteArray {
        val p = ByteArray(24)
        val ts = unixSec.toInt()
        p[0] = (ts and 0xFF).toByte()
        p[1] = ((ts shr 8) and 0xFF).toByte()
        p[2] = ((ts shr 16) and 0xFF).toByte()
        p[3] = ((ts shr 24) and 0xFF).toByte()
        p[4] = if (enable) 1 else 0
        return p
    }

    /**
     * System settings status payload (`BleRing1SystemSettingsStatus.toBytes`, 24B
     * buffer; `fromBytes` requires at least 12 bytes):
     *   [0..3] settings_time u32 LE (Unix seconds)
     *   [4]    sw_type (firmware 0 = sw dcdc / low-performance switch)
     *   [5]    sw_status (0/1)
     *   [6..11] sw_reserved 6 bytes (preserved by fromBytes)
     */
    fun encodeSystemSettingsStatus(unixSec: Long, swType: Int, swStatus: Int, swReserved: ByteArray = ByteArray(6)): ByteArray {
        require(swReserved.size == 6) { "swReserved must be 6 bytes" }
        val p = ByteArray(24)
        val ts = unixSec.toInt()
        p[0] = (ts and 0xFF).toByte()
        p[1] = ((ts shr 8) and 0xFF).toByte()
        p[2] = ((ts shr 16) and 0xFF).toByte()
        p[3] = ((ts shr 24) and 0xFF).toByte()
        p[4] = (swType and 0xFF).toByte()
        p[5] = (swStatus and 0xFF).toByte()
        System.arraycopy(swReserved, 0, p, 6, 6)
        return p
    }

    fun describeHealthSettingsStatus(hex: String): String {
        val b = Hex.decode(hex) ?: return hex
        if (b.size < 5) return "raw=${hex.take(26)}"
        val ts = (b[0].toLong() and 0xFF) or ((b[1].toLong() and 0xFF) shl 8) or
            ((b[2].toLong() and 0xFF) shl 16) or ((b[3].toLong() and 0xFF) shl 24)
        val enable = b[4].toInt() and 0xFF
        return "settings_time=$ts health_enable=$enable size=${b.size}B"
    }

    fun describeSystemSettingsStatus(hex: String): String {
        val b = Hex.decode(hex) ?: return hex
        if (b.size < 6) return "raw=${hex.take(26)}"
        val ts = (b[0].toLong() and 0xFF) or ((b[1].toLong() and 0xFF) shl 8) or
            ((b[2].toLong() and 0xFF) shl 16) or ((b[3].toLong() and 0xFF) shl 24)
        val swType = b[4].toInt() and 0xFF
        val swStatus = b[5].toInt() and 0xFF
        return "settings_time=$ts sw_type=$swType sw_status=$swStatus size=${b.size}B"
    }

    /** Best-effort decode of a legacy (15B protocol) config blob. */
    fun describeConfigBlob(hex: String): String {
        val bytes = Hex.decode(hex) ?: return hex
        if (bytes.size < 4) return "raw=${hex.take(26)}"
        val payload = if (bytes.size > 2) bytes.copyOfRange(2, bytes.size) else bytes
        val cfg = payload.getOrNull(2)?.toInt()?.and(0xFF)
        return "blob=${hex.take(40)}… cfg=${cfg ?: "-"}"
    }

    /**
     * Delete ring stored info (v2 system sub ordinal 23 -> wire 132 / 0x84).
     * `BleRing1SystemDeleteInfo.toBytes` always emits one byte `[0x02]`
     * (eventPoint wire type); `deleteRingInfo` sends it with SET status (0x02)
     * because its builder loads `BleRing1StatusMethod.set`. Firmware handler
     * accepts payload length 1 with type 1 or 2 and queues storage cleanup.
     */
    fun deleteRingInfo(seq: Int, type: Byte = 0x02): ByteArray {
        require(type == 0x01.toByte() || type == 0x02.toByte()) { "deleteRingInfo type must be 1 or 2" }
        return encodeV2(seq, RingV2.MOD_SYSTEM, RingV2.CMD_SYSTEM, RingV2.SUB_DELETE_RING_INFO,
            byteArrayOf(type), RingV2.STATUS_METHOD_SET)
    }

    fun macBytesOrNull(mac: String?): ByteArray? {
        if (mac == null) return null
        val hex = mac.replace(":", "").replace("-", "")
        if (hex.length != 12 || !hex.all { it.isDigit() || it.lowercaseChar() in 'a'..'f' }) return null
        return ByteArray(6) { i -> hex.substring(i * 2, i * 2 + 2).toInt(16).toByte() }
    }

    /** Reversed byte order used by G2 DevCfg/Setting payloads (official macToBytes(isReserve=true)). */
    fun macBytesReversedOrNull(mac: String?): ByteArray? =
        macBytesOrNull(mac)?.reversedArray()

    private fun parseMac(mac: String): ByteArray =
        macBytesOrNull(mac) ?: throw IllegalArgumentException("invalid MAC: $mac")

    // ---------------- Legacy decoders (still used for old captures/relay) ----------------

    fun decodeFirmware(p: RingPacket): RingFirmware? {
        if (p.v2) return null
        if (p.cmd != RingCmd.FIRMWARE || p.sub != RingSub.FIRMWARE_RESPONSE) return null
        if (p.payload.size < 34) return null
        fun dec(b: ByteArray): String {
            val s = String(b, Charsets.UTF_8)
                .trimEnd('\u0000')
                .replace(Regex("[\\x00-\\x1f]+"), "")
            return s
        }
        return RingFirmware(
            hw = dec(p.payload.copyOfRange(2, 18)),
            sw = dec(p.payload.copyOfRange(18, 34))
        )
    }

    fun decodeSerial(p: RingPacket): String? {
        if (p.v2) return null
        if (p.cmd != RingCmd.SERIAL || p.sub != RingSub.SERIAL_PUSH) return null
        val ascii = String(p.payload, Charsets.UTF_8)
        return Regex("[A-Z0-9]{15,}").find(ascii)?.value
    }

    fun tryDecodeHealthPush(p: RingPacket): RingHealthPush? {
        if (p.v2) return null
        if (p.cmd != RingCmd.HEART_RATE) return null
        val pl = p.payload
        if (pl.size < 13) return null
        if ((pl[3].toInt() and 0xFF) != 0x10 || (pl[4].toInt() and 0xFF) != 0xFF) return null
        val windowStart = readU32LE(pl, 5)
        val sample = readU32LE(pl, 9)
        val kind = when (p.sub) {
            RingSub.HEART_RATE_PUSH -> "heartRate"
            RingSub.ACTIVITY_PUSH -> "activity"
            RingSub.MULTI_PUSH -> "multi"
            else -> "other"
        }
        return RingHealthPush(
            cmd = p.cmd, sub = p.sub, kind = kind,
            flagByte = pl[2].toInt() and 0xFF,
            windowStartUnix = windowStart, sampleUnix = sample,
            tail = pl.copyOfRange(13, pl.size), payload = pl
        )
    }

    private fun readU32LE(b: ByteArray, off: Int): Long =
        (b[off].toLong() and 0xFF) or
            ((b[off + 1].toLong() and 0xFF) shl 8) or
            ((b[off + 2].toLong() and 0xFF) shl 16) or
            ((b[off + 3].toLong() and 0xFF) shl 24)

    /** Heart-rate tail (sub=0x24): groups of [intervalMin, bpm, bpm, bpm]. */
    fun decodeHeartRateGroups(tail: ByteArray): List<Pair<Int, List<Int>>> {
        val out = mutableListOf<Pair<Int, List<Int>>>()
        var i = 0
        while (i + 3 < tail.size) {
            out.add(
                (tail[i].toInt() and 0xFF) to listOf(
                    tail[i + 1].toInt() and 0xFF,
                    tail[i + 2].toInt() and 0xFF,
                    tail[i + 3].toInt() and 0xFF
                )
            )
            i += 4
        }
        return out
    }

    /** Best-effort latest plausible BPM (30..220) from a heart-rate push tail. */
    fun extractBpm(tail: ByteArray): Int? {
        val all = decodeHeartRateGroups(tail).flatMap { it.second }.filter { it in 30..220 }
        return all.maxOrNull()
    }

    fun decodeActivityTail(tail: ByteArray): List<Int> {
        val out = mutableListOf<Int>()
        var i = 0
        while (i + 1 < tail.size) {
            out.add((tail[i].toInt() and 0xFF) or ((tail[i + 1].toInt() and 0xFF) shl 8))
            i += 2
        }
        return out
    }
}
