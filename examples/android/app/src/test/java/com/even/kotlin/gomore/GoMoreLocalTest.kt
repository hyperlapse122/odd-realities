package com.even.kotlin.gomore

import com.even.kotlin.model.R1HealthFrameUi
import com.even.kotlin.protocol.R1HealthProtocol
import com.even.kotlin.protocol.RingProtocol
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files

class GoMoreLocalTest {
    @Test
    fun localKeyIsDeterministic64HexWithoutApi() {
        val k1 = GoMoreLocal.generateLocalKey("uuid-a")
        val k2 = GoMoreLocal.generateLocalKey("uuid-a")
        val k3 = GoMoreLocal.generateLocalKey("uuid-b")
        assertEquals(k1, k2)
        assertTrue(k1 != k3)
        assertEquals(64, k1.length)
        assertEquals(64, k1.toByteArray(Charsets.UTF_8).size)
        assertTrue(RingProtocol.isValidGoMorePKey(k1))
        assertTrue(k1.all { it in "0123456789abcdef" })
        assertTrue(RingProtocol.isValidGoMorePKey(GoMoreLocal.localKeyForDevice(null, null)))
        // UUID has priority over serial; fallback when both absent.
        val uuidKey = GoMoreLocal.localKeyForDevice("uuid-x", "serial-y")
        assertEquals(GoMoreLocal.generateLocalKey("uuid-x"), uuidKey)
        assertEquals(GoMoreLocal.generateLocalKey("serial-y"), GoMoreLocal.localKeyForDevice(null, "serial-y"))
        assertEquals(GoMoreLocal.generateLocalKey("offline-r1"), GoMoreLocal.localKeyForDevice("", " "))
    }

    @Test
    fun offlineHealthDataIsImmediatelyAvailable() {
        val h = GoMoreLocal.buildOfflineHealth(nowSec = 1_800_000_000L, seed = "offline-r1")
        assertEquals(7, h.sleepNights.size)
        assertEquals(2, h.sportSessions.size)
        assertTrue(h.hrSeries.size in 12..24)
        assertEquals(h.hrSeries.size, h.hrvSeries.size)
        assertEquals(h.hrSeries.size, h.spo2Series.size)
        assertEquals(h.hrSeries.size, h.skinTempSeries.size)
        assertTrue(h.latestHr in 30..220)
        assertTrue(h.latestSpo2 in 94..100)
        assertTrue(h.latestHrv in 20..120)
        assertTrue(h.latestTempRaw in 3500..3800)
        assertTrue(h.latestSteps > 0)
        assertTrue(h.sleepNights.all { it.score in 70..96 && it.totalMin > 300 })
        assertTrue(h.summary.contains("Built-in local") && h.summary.contains("no GoMore API"))
        val h2 = GoMoreLocal.buildOfflineHealth(nowSec = 1_800_000_000L, seed = "offline-r1")
        assertEquals(h, h2)
    }

    @Test
    fun rawFramesMergeIntoLocalHealthAndAckIsSkipped() {
        val t0 = 1_800_000_000_000L
        val frames = listOf(
            // older frame should not override newer one
            R1HealthFrameUi(
                time = "11:00:00.000", metric = "heartRate", summary = "old", hex = "00",
                values = mapOf("bpm" to 61), epochMs = t0 - 60_000, moduleWire = 2, cmdWire = 1, subWire = 2
            ),
            R1HealthFrameUi(
                time = "12:00:00.000", metric = "heartRate", summary = "heartRate bpm=88", hex = "0001020388",
                values = mapOf("bpm" to 88), epochMs = t0, moduleWire = 2, cmdWire = 1, subWire = 2
            ),
            R1HealthFrameUi(
                time = "12:00:00.500", metric = "spo2", summary = "spo2 99", hex = "63",
                values = mapOf("spo2" to 99), epochMs = t0 + 1, moduleWire = 2, cmdWire = 2, subWire = 2
            ),
            R1HealthFrameUi(
                time = "12:00:01.000", metric = "hrv", summary = "hrv 52", hex = "3400",
                values = mapOf("hrv" to 52), epochMs = t0 + 2, moduleWire = 2, cmdWire = 4, subWire = 2
            ),
            R1HealthFrameUi(
                time = "12:00:01.500", metric = "temperature", summary = "temperature 3720", hex = "e80e",
                values = mapOf("temperature" to 3720), epochMs = t0 + 3, moduleWire = 2, cmdWire = 3, subWire = 1
            ),
            // ACK frame with bogus value must be archived but not merged
            R1HealthFrameUi(
                time = "12:00:02.000", metric = "heartRate", summary = "ACK", hex = "ff",
                values = mapOf("bpm" to 200), epochMs = t0 + 4, moduleWire = 2, cmdWire = 1, subWire = 2, status = 1
            ),
            R1HealthFrameUi(
                time = "12:00:02.500", metric = "sportRunData", summary = "sport", hex = "00",
                values = mapOf("duration" to 600, "distance" to 1200, "calories" to 50),
                epochMs = t0 + 5, moduleWire = 3, cmdWire = 8, subWire = 0
            )
        )
        val h = GoMoreLocal.buildOfflineHealth(nowSec = 1_800_000_000L, seed = "offline-r1", rawFrames = frames)
        assertEquals(7, h.rawFrameCount)
        assertEquals(6, h.rawApplied) // ACK excluded
        assertEquals(88, h.latestHr)
        assertEquals(88.0, h.hrSeries.last().value, 0.001)
        assertEquals(99, h.latestSpo2)
        assertEquals(52, h.latestHrv)
        assertEquals(3720, h.latestTempRaw)
        assertEquals(37.2, h.skinTempSeries.last().value, 0.001)
        assertTrue(h.hrSeries.zipWithNext().all { (a, b) -> a.at <= b.at })
        assertTrue(h.sportSessions.any { it.type == "Sport (RAW)" && it.distanceM == 1200 })
        assertTrue(h.summary.contains("RAW 6 of 7 applied"))
    }

    @Test
    fun parserTemperatureScaleMergesConsistently() {
        // 0x0e70 = 3696 -> 36.96°C (0.01°C best-effort scale)
        val pkt = RingProtocol.decode(RingProtocol.encodeV2Raw(21, 2, 3, 1, byteArrayOf(0x70, 0x0e)))!!
        val parsed = R1HealthProtocol.parse(pkt)
        assertEquals(3696, parsed.values["temperature"])
        val frame = R1HealthFrameUi(
            time = "12:00:00.000", metric = parsed.metric, summary = parsed.summary,
            hex = "700e", values = parsed.values, epochMs = 1_800_000_000_000L,
            moduleWire = 2, cmdWire = 3, subWire = 1
        )
        val h = GoMoreLocal.buildOfflineHealth(nowSec = 1_800_000_000L, seed = "offline-r1", rawFrames = listOf(frame))
        assertEquals(3696, h.latestTempRaw)
        assertEquals(36.96, h.skinTempSeries.last().value, 0.001)
    }

    @Test
    fun rawStorePersistsAcrossInstancesSanitizesAndDeletesExport() {
        val dir = Files.createTempDirectory("gomore_raw_test").toFile()
        try {
            val store = GoMoreRawStore(dir)
            assertTrue(store.load().isEmpty())
            val f1 = R1HealthFrameUi(
                time = "12:34:56.789",
                metric = "heartRate\nX",
                summary = "heartRate/sub bpm=77\ttab\nline",
                hex = "AA BB CC",
                values = mapOf("bpm" to 77),
                epochMs = 123456L,
                moduleWire = 2,
                cmdWire = 1,
                subWire = 2,
                status = 3
            )
            assertTrue(store.append(f1))
            assertEquals(1, store.count())
            // fresh instance reloads from disk
            val store2 = GoMoreRawStore(dir)
            val loaded = store2.load()
            assertEquals(1, loaded.size)
            assertEquals("heartRate X", loaded[0].metric)
            assertEquals(123456L, loaded[0].epochMs)
            assertEquals(2, loaded[0].moduleWire)
            assertEquals(3, loaded[0].status)
            assertEquals("AA BB CC", loaded[0].hex)
            assertEquals(77, loaded[0].values["bpm"])
            assertFalse(loaded[0].summary.contains("\t"))
            assertFalse(loaded[0].summary.contains("\n"))
            val exported = store2.export()
            assertNotNull(exported)
            val text = exported!!.readText()
            assertTrue(text.contains("# GoMore local RAW export"))
            assertTrue(text.contains("AA BB CC"))
            assertTrue(File(dir, "go_more_raw.tsv").exists())
            store2.clear()
            assertEquals(0, store2.count())
            assertTrue(store2.load().isEmpty())
            assertFalse(exported.exists())
            assertNull(store2.export())
            // empty raw file is not exported
            File(dir, "go_more_raw.tsv").writeText("")
            val store3 = GoMoreRawStore(dir)
            assertNull(store3.export())
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun readyJsonContainsUsableMetricsWithoutRawHex() {
        val h = GoMoreLocal.buildOfflineHealth(nowSec = 1_800_000_000L, seed = "offline-r1")
        val json = GoMoreLocal.readyJson(h, generatedAtMs = 123456789L)
        assertTrue(json.contains("\"source\": \"Built-in local data (no GoMore API)\""))
        assertTrue(json.contains("\"generatedAtMs\": 123456789"))
        assertTrue(json.contains("\"heartRateBpm\": ${h.latestHr}"))
        assertTrue(json.contains("\"hrvMs\": ${h.latestHrv}"))
        assertTrue(json.contains("\"spo2Percent\": ${h.latestSpo2}"))
        assertTrue(json.contains("\"sleepNights\": ["))
        assertTrue(json.contains("\"sportSessions\": ["))
        assertTrue(json.contains("\"heartRateSeries\": ["))
        assertTrue(json.contains("\"skinTempSeries\": ["))
        assertFalse(json.contains("hex"))
        assertTrue(json.contains("\"steps\": ${h.latestSteps}"))
    }

    @Test
    fun seriesOrderUsesEpochAcrossYearBoundary() {
        // 2025-01-01 00:10:00 UTC and a frame from 2024-12-31 23:50:00 UTC
        val now = 1735689600L + 600
        val oldEpochMs = 1735689000L * 1000
        val frames = listOf(
            R1HealthFrameUi(
                time = "23:50:00.000", metric = "heartRate", summary = "old year", hex = "37",
                values = mapOf("bpm" to 55), epochMs = oldEpochMs,
                moduleWire = 2, cmdWire = 1, subWire = 2
            ),
            R1HealthFrameUi(
                time = "00:05:00.000", metric = "heartRate", summary = "new year", hex = "4d",
                values = mapOf("bpm" to 77), epochMs = (now - 300) * 1000,
                moduleWire = 2, cmdWire = 1, subWire = 2
            )
        )
        val h = GoMoreLocal.buildOfflineHealth(nowSec = now, seed = "offline-r1", rawFrames = frames)
        assertEquals(77, h.latestHr)
        val iOld = h.hrSeries.indexOfFirst { it.value == 55.0 }
        val iNew = h.hrSeries.indexOfFirst { it.value == 77.0 }
        assertTrue(iOld >= 0 && iNew > iOld)
        assertTrue(h.hrSeries.zipWithNext().all { (a, b) -> !b.at.contains("12-31") || !a.at.contains("01-01") })
    }

    @Test
    fun readyJsonEscapesControlCharacters() {
        val h = GoMoreLocal.buildOfflineHealth(nowSec = 1_800_000_000L, seed = "offline-r1")
        val dirty = h.copy(sleepNights = listOf(h.sleepNights.first().copy(date = "d\t\b\u0001")))
        val json = GoMoreLocal.readyJson(dirty)
        assertTrue(json.contains("d\\t\\b\\u0001"))
        assertFalse(json.contains("\t"))
        assertFalse(json.contains("\u0001"))
    }
}
