package com.even.kotlin.protocol

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Assume.assumeTrue
import org.junit.Test

class EvenOtaTest {
    private fun firmwareCacheRoot(): File {
        val raw = System.getenv("EVEN_FIRMWARE_CACHE")?.takeIf { it.isNotBlank() }
            ?: System.getenv("EVEN_FIRMWARE_DIR")?.takeIf { it.isNotBlank() }
        return when {
            raw == null -> File(System.getProperty("user.home"), ".cache/odd-realities/firmware")
            raw.startsWith("~/") -> File(System.getProperty("user.home"), raw.removePrefix("~/"))
            else -> File(raw)
        }
    }

    private fun bundleFile(): File {
        val file = File(firmwareCacheRoot(), "g2/${EvenOta.VERSION}/bundle.bin")
        assumeTrue(
            "firmware cache absent at ${file.path}; run python3 knowledge/tools/update/fetch_firmware.py ensure --device g2 --version 2.5.1.12",
            file.isFile
        )
        return file
    }

    @Test
    fun crc32cMatchesVendorVectors() {
        assertEquals(0L, EvenOta.crc32c(ByteArray(0)))
        assertEquals(0L, EvenOta.crc32c(byteArrayOf(0)))
        assertEquals(0xc052a8c8L, EvenOta.crc32c("123456789".toByteArray()))
        assertEquals(0xcbf43926L, EvenOta.crc32("123456789".toByteArray()))
    }

    @Test
    fun parsesAndValidatesLatestPinnedG2Bundle() {
        val bundle = EvenOta.parse(bundleFile().readBytes())
        assertEquals("2.5.1.12", bundle.version)
        assertEquals(EvenOta.BUNDLE_SHA256, bundle.sha256)
        assertEquals(6, bundle.components.size)
        assertEquals(EvenOta.EXPECTED_COMPONENTS, bundle.components.map { it.name })
        assertEquals(EvenOta.EXPECTED_COMPONENT_TYPES, bundle.components.map { it.typeId })
        val main = bundle.components.first { it.typeId == 0 }
        assertEquals(EvenOta.MAIN_SIZE, main.payload.size)
        assertEquals(EvenOta.MAIN_SHA256, EvenOta.sha256Hex(main.payload))
        assertNotNull(main.main)
        assertEquals(0x04, main.main!!.flags)
        assertEquals(0x00438000, main.main!!.runBase)
        assertEquals(0x6A4747A2L, main.main!!.crc32)
        assertTrue(bundle.caseImageSize != null && bundle.caseImageSize!! > 0)
        EvenOta.assertPinnedLatest(bundle)
        val payload = bundle.components.first().payload
        payload[0] = (payload[0].toInt() xor 1).toByte()
        try {
            EvenOta.assertPinnedLatest(bundle)
            fail("Changed component accepted")
        } catch (_: EvenOta.OtaException) {
        }
    }

    @Test
    fun rejectsTamperedBundle() {
        val bytes = bundleFile().readBytes()
        bytes[0x140] = (bytes[0x140].toInt() xor 0x01).toByte()
        try {
            EvenOta.parse(bytes)
            fail("tampered bundle must be rejected")
        } catch (e: EvenOta.OtaException) {
            assertTrue(e.message!!.contains("CRC-32C"))
        }
    }
}
