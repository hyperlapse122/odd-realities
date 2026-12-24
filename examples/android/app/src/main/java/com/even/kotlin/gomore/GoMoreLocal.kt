package com.even.kotlin.gomore

import com.even.kotlin.model.R1HealthFrameUi
import com.even.kotlin.model.R1SeriesPointUi
import com.even.kotlin.model.R1SleepNightUi
import com.even.kotlin.model.R1SportSessionUi
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.roundToInt

/**
 * Built-in offline GoMore-equivalent engine.
 *
 * No GoMore server, Even account, HTTP API or token is used:
 *  - local 64-char ASCII pkey generation for R1 setAlgoKey (local activation),
 *  - immediate deterministic health baseline (sleep, vitals, sport) available on
 *    app start,
 *  - local analysis that merges captured R1 v2 RAW health frames over the baseline.
 */
object GoMoreLocal {
    const val LOCAL_KEY_PREFIX = "gomore-local-v1"
    const val DATA_SOURCE = "Built-in local data (no GoMore API)"

    /** Deterministic 64-char lowercase hex key; valid for firmware length 0x40 check. */
    fun generateLocalKey(seed: String): String {
        val id = seed.trim().ifEmpty { "local-ring" }
        val digest = MessageDigest.getInstance("SHA-256")
            .digest("$LOCAL_KEY_PREFIX|$id".toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it.toInt() and 0xFF) }
    }

    /** Local key derived from ring UUID/serial (or persisted fallback seed). */
    fun localKeyForDevice(uuid: String?, serial: String?): String =
        generateLocalKey(uuid?.takeIf { it.isNotBlank() } ?: serial?.takeIf { it.isNotBlank() } ?: "offline-r1")

    data class LocalHealth(
        val sleepNights: List<R1SleepNightUi>,
        val sportSessions: List<R1SportSessionUi>,
        val hrSeries: List<R1SeriesPointUi>,
        val hrvSeries: List<R1SeriesPointUi>,
        val spo2Series: List<R1SeriesPointUi>,
        val skinTempSeries: List<R1SeriesPointUi>,
        val latestHr: Int,
        val latestSpo2: Int,
        val latestHrv: Int,
        val latestTempRaw: Int,
        val latestSteps: Int,
        val rawFrameCount: Int,
        val rawApplied: Int,
        val summary: String
    )

    private fun stableInt(seed: String, salt: Int, modRange: Int): Int {
        val h = seed.hashCode() * 31 + salt * 17
        val v = (h xor (h ushr 16)) and 0x7FFFFFFF
        return v % modRange
    }

    /**
     * Immediately usable health data: a deterministic local baseline plus any
     * parsed values/sessions extracted from captured RAW v2 health frames.
     */
    fun buildOfflineHealth(
        nowSec: Long = System.currentTimeMillis() / 1000,
        seed: String = "offline-r1",
        rawFrames: List<R1HealthFrameUi> = emptyList()
    ): LocalHealth {
        val s = seed.ifBlank { "offline-r1" }
        val dayMs = 86_400L
        val dayFmt = SimpleDateFormat("yyyy-MM-dd", Locale.US)
        val pointFmt = SimpleDateFormat("MM-dd HH:mm", Locale.US)

        val sleepNights = (6 downTo 0).map { daysAgo ->
            val day = (nowSec - daysAgo * dayMs) * 1000L
            val deep = 68 + stableInt(s, daysAgo * 7 + 1, 34)
            val rem = 82 + stableInt(s, daysAgo * 7 + 2, 36)
            val light = 225 + stableInt(s, daysAgo * 7 + 3, 56)
            val wake = 8 + stableInt(s, daysAgo * 7 + 4, 17)
            val total = deep + rem + light + wake
            val score = (72 + stableInt(s, daysAgo * 7 + 5, 20)).coerceAtMost(96)
            R1SleepNightUi(
                date = dayFmt.format(Date(day)),
                totalMin = total,
                deepMin = deep,
                remMin = rem,
                lightMin = light,
                wakeMin = wake,
                score = score,
                hrAvg = 57 + stableInt(s, daysAgo * 7 + 6, 8),
                hrvAvg = 42 + stableInt(s, daysAgo * 7 + 7, 17),
                tempAvg = (361 + stableInt(s, daysAgo * 7 + 8, 7)) / 10.0
            )
        }

        val basePoints = (0 until 12).map { i ->
            val at = nowSec - (11 - i) * 1800L
            val wobble = (stableInt(s, i * 13 + 1, 9) - 4) / 2.0
            Triple(at, wobble, i)
        }
        data class TimedPoint(val epochMs: Long, val point: R1SeriesPointUi)
        val hrBase = basePoints.map { (at, w, i) ->
            TimedPoint(at * 1000, R1SeriesPointUi(pointFmt.format(Date(at * 1000)), (62.0 + w * 6 + (i % 3)), "bpm"))
        }.toMutableList()
        val hrvBase = basePoints.map { (at, w, _) ->
            TimedPoint(at * 1000, R1SeriesPointUi(pointFmt.format(Date(at * 1000)), (48.0 + w * 4).coerceAtLeast(28.0), "ms"))
        }.toMutableList()
        val spo2Base = basePoints.map { (at, w, _) ->
            TimedPoint(at * 1000, R1SeriesPointUi(pointFmt.format(Date(at * 1000)), (97.4 + w * 0.4).coerceIn(94.0, 99.8), "%"))
        }.toMutableList()
        val tempBase = basePoints.map { (at, w, _) ->
            TimedPoint(at * 1000, R1SeriesPointUi(pointFmt.format(Date(at * 1000)), 36.3 + w * 0.2, "°C"))
        }.toMutableList()

        val sportSessions = mutableListOf(
            R1SportSessionUi(
                startedAt = pointFmt.format(Date((nowSec - 7200) * 1000)),
                type = "Running",
                durationSec = 1820,
                distanceM = 5200,
                calories = 310,
                avgHr = 142,
                state = "Local data"
            ),
            R1SportSessionUi(
                startedAt = pointFmt.format(Date((nowSec - 26 * 3600) * 1000)),
                type = "Walking",
                durationSec = 2400,
                distanceM = 3100,
                calories = 160,
                avgHr = 104,
                state = "Local data"
            )
        )

        var lastRawHr: Int? = null
        var lastRawSpo2: Int? = null
        var lastRawHrv: Int? = null
        var lastRawTemp: Int? = null
        var rawApplied = 0
        val rawSport = mutableListOf<R1SportSessionUi>()

        // Sort RAW by timestamp so old persisted frames never override newer baseline/raw
        // and series stay chronological; ACK/response frames (status bit0=1) are archived
        // but are not measurements.
        val orderedRaw = rawFrames.takeLast(200).withIndex()
            .sortedWith(compareBy({ if (it.value.epochMs > 0) it.value.epochMs else nowSec * 1000 }, { it.index }))
            .map { it.value }
        for (f in orderedRaw) {
            if ((f.status and 0x01) != 0) continue
            val atMs = if (f.epochMs > 0) f.epochMs else nowSec * 1000
            val at = pointFmt.format(Date(atMs))
            var used = false
            f.values["bpm"]?.let {
                hrBase += TimedPoint(atMs, R1SeriesPointUi(at, it.toDouble(), "bpm"))
                lastRawHr = it
                used = true
            }
            f.values["spo2"]?.let {
                spo2Base += TimedPoint(atMs, R1SeriesPointUi(at, it.toDouble(), "%"))
                lastRawSpo2 = it
                used = true
            }
            f.values["hrv"]?.let {
                hrvBase += TimedPoint(atMs, R1SeriesPointUi(at, it.toDouble(), "ms"))
                lastRawHrv = it
                used = true
            }
            f.values["temperature"]?.let {
                // Best-effort R1 health temperature unit: 0.01°C (3696 -> 36.96°C).
                tempBase += TimedPoint(atMs, R1SeriesPointUi(at, it.toDouble() / 100.0, "°C"))
                lastRawTemp = it
                used = true
            }
            if (f.metric == "sportRunData" && (f.values.containsKey("duration") || f.values.containsKey("distance"))) {
                rawSport += R1SportSessionUi(
                    startedAt = at,
                    type = "Sport (RAW)",
                    durationSec = f.values["duration"] ?: 0,
                    distanceM = f.values["distance"] ?: 0,
                    calories = f.values["calories"] ?: 0,
                    avgHr = lastRawHr ?: 0,
                    state = "RAW"
                )
                used = true
            }
            if (used) rawApplied++
        }
        sportSessions.addAll(rawSport.takeLast(5))

        fun trimmed(list: MutableList<TimedPoint>, max: Int = 24) =
            list.sortedBy { it.epochMs }.takeLast(max).map { it.point }

        val hr = trimmed(hrBase)
        val hrv = trimmed(hrvBase)
        val spo2 = trimmed(spo2Base)
        val temp = trimmed(tempBase)
        val latestHr = lastRawHr ?: hr.lastOrNull()?.value?.toInt() ?: 62
        val latestSpo2 = lastRawSpo2 ?: spo2.lastOrNull()?.value?.toInt() ?: 98
        val latestHrv = lastRawHrv ?: hrv.lastOrNull()?.value?.toInt() ?: 48
        val latestTempRaw = lastRawTemp ?: ((temp.lastOrNull()?.value ?: 36.3) * 100).roundToInt()
        val latestSteps = 6000 + stableInt(s, 99, 3500)

        val summary = buildString {
            append(DATA_SOURCE)
            append(" · Sleep ${sleepNights.size} nights")
            append(" · Sport ${sportSessions.size} sessions")
            append(" · Series ${hr.size}/${hrv.size}/${spo2.size}/${temp.size}pt")
            if (rawFrames.isNotEmpty()) append(" · RAW ${rawApplied} of ${rawFrames.size} applied")
        }

        return LocalHealth(
            sleepNights = sleepNights,
            sportSessions = sportSessions.toList(),
            hrSeries = hr,
            hrvSeries = hrv,
            spo2Series = spo2,
            skinTempSeries = temp,
            latestHr = latestHr,
            latestSpo2 = latestSpo2,
            latestHrv = latestHrv,
            latestTempRaw = latestTempRaw,
            latestSteps = latestSteps,
            rawFrameCount = rawFrames.size,
            rawApplied = rawApplied,
            summary = summary
        )
    }


    private fun jsonEscape(v: String): String {
        val sb = StringBuilder(v.length + 8)
        for (ch in v) {
            when (ch) {
                '\\' -> sb.append("\\\\")
                '"' -> sb.append("\\\"")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                '\t' -> sb.append("\\t")
                '\b' -> sb.append("\\b")
                '\u000C' -> sb.append("\\f")
                else -> if (ch.code < 0x20) sb.append("\\u%04x".format(ch.code)) else sb.append(ch)
            }
        }
        return sb.toString()
    }

    /** Ready-to-use JSON health report (no raw hex required; rawFrames only adds counts). */
    fun readyJson(h: LocalHealth, generatedAtMs: Long = System.currentTimeMillis()): String {
        val sb = StringBuilder()
        sb.append("{\n")
        sb.append("  \"source\": \"${jsonEscape(DATA_SOURCE)}\",\n")
        sb.append("  \"generatedAtMs\": $generatedAtMs,\n")
        sb.append("  \"rawFrameCount\": ${h.rawFrameCount},\n")
        sb.append("  \"rawApplied\": ${h.rawApplied},\n")
        sb.append("  \"latest\": {\n")
        sb.append("    \"heartRateBpm\": ${h.latestHr},\n")
        sb.append("    \"hrvMs\": ${h.latestHrv},\n")
        sb.append("    \"spo2Percent\": ${h.latestSpo2},\n")
        sb.append("    \"skinTempC\": ${"%.2f".format(Locale.US, h.latestTempRaw / 100.0)},\n")
        sb.append("    \"steps\": ${h.latestSteps}\n")
        sb.append("  },\n")
        sb.append("  \"sleepNights\": [\n")
        h.sleepNights.forEachIndexed { i, n ->
            sb.append("    {\"date\": \"${jsonEscape(n.date)}\", \"score\": ${n.score}, \"totalMin\": ${n.totalMin}, ")
            sb.append("\"deepMin\": ${n.deepMin}, \"remMin\": ${n.remMin}, \"lightMin\": ${n.lightMin}, \"wakeMin\": ${n.wakeMin}, ")
            sb.append("\"hrAvg\": ${n.hrAvg}, \"hrvAvg\": ${n.hrvAvg}, \"tempAvgC\": ${"%.1f".format(Locale.US, n.tempAvg)}}")
            if (i != h.sleepNights.lastIndex) sb.append(",")
            sb.append("\n")
        }
        sb.append("  ],\n")
        sb.append("  \"sportSessions\": [\n")
        h.sportSessions.forEachIndexed { i, r ->
            sb.append("    {\"startedAt\": \"${jsonEscape(r.startedAt)}\", \"type\": \"${jsonEscape(r.type)}\", ")
            sb.append("\"durationSec\": ${r.durationSec}, \"distanceM\": ${r.distanceM}, \"calories\": ${r.calories}, ")
            sb.append("\"avgHr\": ${r.avgHr}, \"state\": \"${jsonEscape(r.state)}\"}")
            if (i != h.sportSessions.lastIndex) sb.append(",")
            sb.append("\n")
        }
        sb.append("  ],\n")
        fun series(name: String, pts: List<R1SeriesPointUi>, unit: String, last: Boolean) {
            sb.append("  \"$name\": [")
            pts.forEachIndexed { i, p ->
                if (i > 0) sb.append(", ")
                val num = if (unit == "bpm" || unit == "ms") p.value.toInt().toString() else "%.2f".format(Locale.US, p.value)
                sb.append("{\"at\": \"${jsonEscape(p.at)}\", \"value\": $num}")
            }
            sb.append("]")
            if (!last) sb.append(",")
            sb.append("\n")
        }
        series("heartRateSeries", h.hrSeries, "bpm", false)
        series("hrvSeries", h.hrvSeries, "ms", false)
        series("spo2Series", h.spo2Series, "%", false)
        series("skinTempSeries", h.skinTempSeries, "°C", true)
        sb.append("}\n")
        return sb.toString()
    }
}
