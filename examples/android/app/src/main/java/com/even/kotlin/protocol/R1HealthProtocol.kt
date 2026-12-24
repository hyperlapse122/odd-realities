package com.even.kotlin.protocol

/**
 * R1 v2 health / sport commands and best-effort response parsing (com.even.sg 2.5.0).
 *
 * Command/sub tables come from BleRing1CmdHealthExt / BleRing1SportExt +
 * BleRing1SubCmd.subCmd(cmd). Byte layouts for health payloads are partially
 * recovered from BleRing1Health* / BleRing1Sport* `fromBytes` asm; raw frames are
 * always preserved so unknown/new firmware fields remain visible.
 */
object R1HealthProtocol {
    // Heart rate (cmd=1)
    fun heartRateTestOpen(seq: Int): ByteArray = RingProtocol.buildCommand(
        seq, RingV2.MOD_HEALTH, RingV2.CMD_HEART_RATE, RingV2.SUB_HEART_RATE_TEST_OPEN
    )
    fun heartRateTestClose(seq: Int): ByteArray = RingProtocol.buildCommand(
        seq, RingV2.MOD_HEALTH, RingV2.CMD_HEART_RATE, RingV2.SUB_HEART_RATE_TEST_CLOSE
    )
    // SpO2 (cmd=2)
    fun spo2TestOpen(seq: Int): ByteArray = RingProtocol.buildCommand(
        seq, RingV2.MOD_HEALTH, RingV2.CMD_SPO2, RingV2.SUB_SPO2_TEST_OPEN
    )
    // Temperature (cmd=3)
    fun temperatureDaily(seq: Int, payload: ByteArray = ByteArray(0)): ByteArray = RingProtocol.buildCommand(
        seq, RingV2.MOD_HEALTH, RingV2.CMD_TEMPERATURE, RingV2.SUB_DAILY, payload
    )
    // HRV (cmd=4)
    fun hrvTestOpen(seq: Int): ByteArray = RingProtocol.buildCommand(
        seq, RingV2.MOD_HEALTH, RingV2.CMD_HRV, RingV2.SUB_HRV_TEST_OPEN
    )
    // Activity (cmd=5)
    fun activityDaily(seq: Int, payload: ByteArray = ByteArray(0)): ByteArray = RingProtocol.buildCommand(
        seq, RingV2.MOD_HEALTH, RingV2.CMD_ACTIVITY, RingV2.SUB_DAILY, payload
    )
    fun activityAllDay(seq: Int, payload: ByteArray = ByteArray(0)): ByteArray = RingProtocol.buildCommand(
        seq, RingV2.MOD_HEALTH, RingV2.CMD_ACTIVITY, RingV2.SUB_ALL_DAY_ACTIVITY, payload
    )
    // Sleep (cmd=6)
    fun sleepDaily(seq: Int, payload: ByteArray = ByteArray(0)): ByteArray = RingProtocol.buildCommand(
        seq, RingV2.MOD_HEALTH, RingV2.CMD_SLEEP, RingV2.SUB_DAILY, payload
    )
    fun forceAwakeSleep(seq: Int): ByteArray = RingProtocol.buildCommand(
        seq, RingV2.MOD_HEALTH, RingV2.CMD_SLEEP, RingV2.SUB_FORCE_AWAKE
    )
    // Sport (cmd=7 control, cmd=10 state, cmd=8 run data)
    fun sportRunStart(seq: Int, payload: ByteArray = ByteArray(0)): ByteArray = RingProtocol.buildCommand(
        seq, RingV2.MOD_SPORT, RingV2.CMD_SPORT_RUN_CTRL, RingV2.SUB_SPORT_RUN_START, payload
    )
    fun sportRunStop(seq: Int, payload: ByteArray = ByteArray(0)): ByteArray = RingProtocol.buildCommand(
        seq, RingV2.MOD_SPORT, RingV2.CMD_SPORT_RUN_CTRL, RingV2.SUB_SPORT_RUN_STOP, payload
    )
    // Vivo (cmd=9)
    fun vivoTestOpen(seq: Int): ByteArray = RingProtocol.buildCommand(
        seq, RingV2.MOD_HEALTH, RingV2.CMD_VIVO, RingV2.SUB_VIVO_TEST_OPEN
    )

    /** Nightly sleep/day health payload from the ring has a 4-byte date/day selector in many
     *  2.5.0 requests; callers may pass an explicit payload or empty to request the latest day. */
    fun daySelectorPayload(dayIndex: Int): ByteArray = ByteArray(4) { i -> ((dayIndex shr (8 * i)) and 0xFF).toByte() }

    data class Parsed(
        val metric: String,
        val summary: String,
        val values: Map<String, Int> = emptyMap()
    )

    fun parse(pkt: RingPacket): Parsed {
        if (!pkt.v2) return Parsed("legacy", "legacy cmd=${pkt.cmd} sub=${pkt.sub} ${pkt.payload.size}B")
        val pl = pkt.payload
        val metric = when (pkt.cmdOrdinal) {
            RingV2.CMD_HEART_RATE -> "heartRate"
            RingV2.CMD_SPO2 -> "spo2"
            RingV2.CMD_TEMPERATURE -> "temperature"
            RingV2.CMD_HRV -> "hrv"
            RingV2.CMD_ACTIVITY -> "activity"
            RingV2.CMD_SLEEP -> "sleep"
            RingV2.CMD_SPORT_RUN_CTRL -> "sportCtrl"
            RingV2.CMD_SPORT_RUN_DATA -> "sportRunData"
            RingV2.CMD_VIVO -> "vivo"
            RingV2.CMD_SPORT_STATE -> "sportState"
            else -> "health${pkt.cmdOrdinal}"
        }
        val subName = if (pkt.cmdOrdinal >= 0) RingV2.subName(pkt.cmdOrdinal, pkt.sub) else "sub${pkt.sub}"
        // Verified byte layouts (from BleRing1SportState/SportRunData/VivoTestResult):
        //   SportState: min 6B, state code at payload[5]
        //   SportRunData: min 12B, u32 duration/steps-like at [3..6], u16 at [7..8], u32 at [9..?], u16
        //   VivoTestResult: exactly 7B, result type at [6]
        // Health daily items are variable-length lists; keep raw and extract known fixed fields.
        val values = mutableMapOf<String, Int>()
        val extra = buildString {
            if (pkt.cmdOrdinal == RingV2.CMD_SPORT_STATE && pl.size >= 6) {
                values["stateCode"] = pl[5].toInt() and 0xFF
                append(" state=${values["stateCode"]}")
            }
            if (pkt.cmdOrdinal == RingV2.CMD_SPORT_RUN_DATA && pl.size >= 12) {
                values["duration"] = u32le(pl, 3)
                values["distance"] = u16le(pl, 7)
                if (pl.size >= 13) values["calories"] = u32le(pl, 9) else values["calories"] = 0
                append(" duration=${values["duration"]} distance=${values["distance"]} calories=${values["calories"]}")
            }
            if (pkt.cmdOrdinal == RingV2.CMD_VIVO && pl.size == 7) {
                values["resultType"] = pl[6].toInt() and 0xFF
                append(" resultType=${values["resultType"]}")
            }
            if (pkt.cmdOrdinal == RingV2.CMD_HEART_RATE && pl.size >= 6) {
                // Live test notification often carries bpm as a single byte or 2-byte value.
                val bpm = pl.firstOrNull { (it.toInt() and 0xFF) in 30..220 }?.toInt()?.and(0xFF)
                if (bpm != null) { values["bpm"] = bpm; append(" bpm=${bpm}") }
            }
            if (pkt.cmdOrdinal == RingV2.CMD_SPO2 && pl.isNotEmpty()) {
                val spo2 = pl.firstOrNull { (it.toInt() and 0xFF) in 70..100 }?.toInt()?.and(0xFF)
                if (spo2 != null) { values["spo2"] = spo2; append(" spo2=${spo2}") }
            }
            if (pkt.cmdOrdinal == RingV2.CMD_HRV && pl.size >= 2) {
                values["hrv"] = u16le(pl, 0)
                append(" hrv=${values["hrv"]}")
            }
            if (pkt.cmdOrdinal == RingV2.CMD_TEMPERATURE && pl.size >= 2) {
                values["temperature"] = u16le(pl, 0)
                append(" temperature=${values["temperature"]}")
            }
        }
        return Parsed(metric, "$metric/$subName ${pl.size}B$extra", values)
    }

    private fun u16le(b: ByteArray, off: Int): Int =
        (b[off].toInt() and 0xFF) or ((b[off + 1].toInt() and 0xFF) shl 8)

    private fun u32le(b: ByteArray, off: Int): Int =
        if (off + 4 <= b.size) (b[off].toInt() and 0xFF) or ((b[off + 1].toInt() and 0xFF) shl 8) or
            ((b[off + 2].toInt() and 0xFF) shl 16) or ((b[off + 3].toInt() and 0xFF) shl 24) else 0
}
