package com.even.kotlin.protocol

import java.security.MessageDigest

/**
 * EVENOTA G2 firmware bundle parser/validator, ported from
 * the public repository evenRealities-webflasher's firmware.js (analysis reference)
 * (commit 946d619).
 *
 * Validates the outer magic, TOC, trailer, contiguity, expected component
 * topology, the per-component custom CRC-32C, and the inner Apollo main /
 * bootloader / charging-case wrappers before any BLE transfer.
 */
object EvenOta {
    const val VERSION = "2.5.1.12"
    const val BUNDLE_SHA256 = "1d839251ef2e765e5a67c6316e7154860a2c60978ef3fa3710488d1a2c5ba5ce"
    const val MAIN_SHA256 = "f2941280beab41f7b3ca0f17b6943910c42492767f963a1805d136f2fba82767"
    const val MAIN_SIZE = 3_844_116
    const val APOLLO_BOOTLOADER_BASE = 0x00410000
    const val APOLLO_APPLICATION_BASE = 0x00438000
    const val APOLLO_UPDATE_FLAG_ADDRESS = 0x007FE000

    val MAGIC = byteArrayOf(0x45, 0x56, 0x45, 0x4E, 0x4F, 0x54, 0x41, 0x00)
    val TOC_TRAILER = byteArrayOf(
        0x65, 0x76, 0x65, 0x6E, 0x6F, 0x74, 0x61, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00
    )
    val EXPECTED_COMPONENTS = listOf(
        "firmware/codec.bin", "firmware/ble_em9305.bin", "firmware/touch.bin",
        "firmware/box.bin", "ota/s200_bootloader.bin", "ota/s200_firmware_ota.bin"
    )
    val EXPECTED_COMPONENT_TYPES = listOf(4, 5, 3, 6, 1, 0)

    class OtaException(message: String) : Exception(message)

    data class MainInfo(
        val declaredTotalSize: Int, val flags: Int, val crc32: Long, val firmwareDataType: Int,
        val runBase: Int, val installedImageSize: Int, val installedImageEnd: Int,
        val initialStackPointer: Long, val resetHandler: Long, val crcCheckEnabled: Boolean
    )
    data class Component(
        val index: Int, val entryId: Int, val typeId: Int, val name: String, val offset: Int,
        val payloadSize: Int, val crc32c: Long, val header: ByteArray, val payload: ByteArray,
        val main: MainInfo? = null, val bootloaderRunBase: Int? = null, val caseImageSize: Int? = null
    )
    data class Bundle(
        val version: String, val bytes: ByteArray, val sha256: String,
        val components: List<Component>, val main: MainInfo?, val caseImageSize: Int?,
        val caseVersion: String
    )

    /** Custom CRC-32C used by Even: MSB-first, poly 0x1EDC6F41, init 0, no final xor. */
    fun crc32c(data: ByteArray, offset: Int = 0, length: Int = data.size - offset): Long {
        var crc = 0L
        var i = offset
        val end = offset + length
        while (i < end) {
            crc = (crc xor ((data[i].toLong() and 0xFF) shl 24)) and 0xFFFFFFFFL
            var bit = 0
            while (bit < 8) {
                crc = if ((crc and 0x80000000L) != 0L) {
                    ((crc shl 1) xor 0x1EDC6F41L) and 0xFFFFFFFFL
                } else {
                    (crc shl 1) and 0xFFFFFFFFL
                }
                bit++
            }
            i++
        }
        return crc
    }

    fun crc32(data: ByteArray): Long = java.util.zip.CRC32().apply { update(data) }.value

    fun sha256Hex(data: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(data).joinToString("") { "%02x".format(it.toInt() and 0xFF) }

    private fun u32le(b: ByteArray, off: Int): Long =
        (b[off].toLong() and 0xFF) or ((b[off + 1].toLong() and 0xFF) shl 8) or
            ((b[off + 2].toLong() and 0xFF) shl 16) or ((b[off + 3].toLong() and 0xFF) shl 24)

    private fun u32be(b: ByteArray, off: Int): Long =
        ((b[off].toLong() and 0xFF) shl 24) or ((b[off + 1].toLong() and 0xFF) shl 16) or
            ((b[off + 2].toLong() and 0xFF) shl 8) or (b[off + 3].toLong() and 0xFF)

    private fun cString(b: ByteArray, off: Int, max: Int): String {
        var end = off
        val limit = minOf(b.size, off + max)
        while (end < limit && b[end].toInt() != 0) end++
        return String(b, off, end - off, Charsets.US_ASCII)
    }

    private fun hasMagic(b: ByteArray, magic: ByteArray): Boolean {
        if (b.size < magic.size) return false
        for (i in magic.indices) if (b[i] != magic[i]) return false
        return true
    }

    private fun equalBytes(a: ByteArray, off: Int, b: ByteArray): Boolean {
        if (off < 0 || off + b.size > a.size) return false
        for (i in b.indices) if (a[off + i] != b[i]) return false
        return true
    }

    private fun parseMain(payload: ByteArray): MainInfo {
        if (payload.size < 0x28) throw OtaException("Apollo main preamble truncated")
        val sizeAndFlags = u32le(payload, 0)
        val declared = (sizeAndFlags and 0x00FFFFFFL).toInt()
        val flags = (sizeAndFlags ushr 24).toInt()
        if (declared != payload.size) throw OtaException("Apollo main declared $declared bytes, actual ${payload.size}")
        if (flags != 0x04) throw OtaException("Apollo main flags ${"%02x".format(flags)} != 04")
        for (off in listOf(0x08, 0x0C, 0x18, 0x1C)) {
            if (u32le(payload, off) != 0L) throw OtaException("Apollo main reserved word @${"%02x".format(off)} not zero")
        }
        val storedCrc = u32le(payload, 4)
        val calcCrc = crc32(payload.copyOfRange(8, payload.size))
        if (storedCrc != calcCrc) throw OtaException("Apollo main inner CRC-32 mismatch stored=${"%08x".format(storedCrc)} calc=${"%08x".format(calcCrc)}")
        val dataType = u32le(payload, 0x10).toInt()
        if (dataType != 0xCB) throw OtaException("Apollo main data type ${"%x".format(dataType)} != CB")
        val runBase = u32le(payload, 0x14).toInt()
        if (runBase != APOLLO_APPLICATION_BASE) throw OtaException("Apollo main runBase ${"%08x".format(runBase)} unexpected")
        val installedSize = payload.size - 0x20
        val installedEnd = runBase + installedSize
        if (installedSize <= 0 || installedEnd > APOLLO_UPDATE_FLAG_ADDRESS) throw OtaException("Apollo main ends beyond update flag")
        val sp = u32le(payload, 0x20)
        val reset = u32le(payload, 0x24)
        val resetAddr = reset and 1L.inv()
        if ((sp and 0xFF000000L) != 0x20000000L || (reset and 1L) != 1L || resetAddr < runBase || resetAddr >= installedEnd) {
            throw OtaException("Apollo main vector implausible")
        }
        return MainInfo(declared, flags, storedCrc, dataType, runBase, installedSize, installedEnd, sp, reset, (sizeAndFlags and (1L shl 26)) != 0L)
    }

    private fun parseCase(payload: ByteArray): Pair<Int, String> {
        if (payload.size < 0x28 || String(payload, 0, 4, Charsets.US_ASCII) != "EVEN") {
            throw OtaException("Charging-case component missing EVEN wrapper")
        }
        val imageSize = u32be(payload, 8).toInt()
        val storedSum = u32be(payload, 12)
        if (imageSize != payload.size - 0x20) throw OtaException("Charging-case wrapper size mismatch")
        val raw = payload.copyOfRange(0x20, payload.size)
        var sum = 0L
        var i = 0
        while (i + 3 < raw.size) {
            sum = (sum + u32be(raw, i)) and 0xFFFFFFFFL
            i += 4
        }
        if (sum != storedSum) throw OtaException("Charging-case checksum mismatch")
        // Plausible Cortex-M vector at raw image start.
        if (raw.size < 8) throw OtaException("Charging-case image truncated")
        val sp = u32le(raw, 0)
        val reset = u32le(raw, 4)
        if ((sp and 0xFF000000L) != 0x20000000L || (reset and 1L) != 1L) throw OtaException("Charging-case vector implausible")
        val text = String(raw, 0, minOf(raw.size, 0x10000), Charsets.ISO_8859_1)
        val m = Regex("(?:^|[^0-9])((?:1|2)\\.\\d{1,3}\\.\\d{1,3})(?:[^0-9]|$)").find(text)
        return imageSize to (m?.groupValues?.getOrNull(1) ?: "Unknown")
    }

    fun parse(bytes: ByteArray): Bundle {
        if (!hasMagic(bytes, MAGIC)) throw OtaException("Not an EVENOTA firmware bundle")
        if (bytes.size < 0x40) throw OtaException("EVENOTA header truncated")
        val count = u32le(bytes, 8).toInt()
        if (count != 5 && count != 6) throw OtaException("Expected 5 or 6 G2 components, got $count")
        val expectedNames = if (count == 6) EXPECTED_COMPONENTS else EXPECTED_COMPONENTS.filter { it != "ota/s200_bootloader.bin" }
        val expectedTypes = if (count == 6) EXPECTED_COMPONENT_TYPES else EXPECTED_COMPONENT_TYPES.filter { it != 1 }
        val tocEnd = 0x40 + count * 16
        val firstOffset = tocEnd + 16
        if (firstOffset > bytes.size || !equalBytes(bytes, tocEnd, TOC_TRAILER)) throw OtaException("EVENOTA TOC trailer missing/corrupt")
        var expectedOffset = firstOffset
        val components = ArrayList<Component>(count)
        for (index in 0 until count) {
            val toc = 0x40 + index * 16
            val entryId = u32le(bytes, toc).toInt()
            val offset = u32le(bytes, toc + 4).toInt()
            val storedSize = u32le(bytes, toc + 8).toInt()
            val tocCrc = u32le(bytes, toc + 12)
            if (offset < tocEnd || offset.toLong() + storedSize > bytes.size || offset + 128 > bytes.size) {
                throw OtaException("Component ${index + 1} outside bundle")
            }
            if (offset != expectedOffset) throw OtaException("Component ${index + 1} not contiguous")
            val payloadSize = u32le(bytes, offset + 8).toInt()
            val echoedCrc = u32le(bytes, offset + 12)
            val typeId = u32le(bytes, offset + 0x24).toInt()
            val name = cString(bytes, offset + 48, 80)
            if (storedSize != payloadSize + 128) throw OtaException("Component ${name.ifEmpty { "$index" }} inconsistent size")
            if (name != expectedNames[index] || typeId != expectedTypes[index]) {
                throw OtaException("Unexpected G2 component topology at entry ${index + 1}: $name type=$typeId")
            }
            val header = bytes.copyOfRange(offset, offset + 128)
            val payload = bytes.copyOfRange(offset + 128, offset + 128 + payloadSize)
            val calcCrc = crc32c(payload)
            if (calcCrc != tocCrc || calcCrc != echoedCrc) {
                throw OtaException("$name failed CRC-32C: calc=${"%08x".format(calcCrc)} toc=${"%08x".format(tocCrc)} hdr=${"%08x".format(echoedCrc)}")
            }
            var main: MainInfo? = null
            var bootBase: Int? = null
            var caseSize: Int? = null
            var caseVer = "Unknown"
            when (typeId) {
                0 -> main = parseMain(payload)
                1 -> {
                    if (payload.size < 8) throw OtaException("Bootloader truncated")
                    val sp = u32le(payload, 0)
                    val reset = u32le(payload, 4)
                    val end = APOLLO_BOOTLOADER_BASE + payload.size
                    val resetAddr = reset and 1L.inv()
                    if (end > APOLLO_APPLICATION_BASE || (sp and 0xFF000000L) != 0x20000000L || (reset and 1L) != 1L ||
                        resetAddr < APOLLO_BOOTLOADER_BASE || resetAddr >= end) {
                        throw OtaException("Apollo bootloader vector/region implausible")
                    }
                    bootBase = APOLLO_BOOTLOADER_BASE
                }
                6 -> {
                    val (sz, ver) = parseCase(payload)
                    caseSize = sz
                    caseVer = ver
                }
            }
            components.add(Component(index, entryId, typeId, name, offset, payloadSize, calcCrc, header, payload, main, bootBase, caseSize))
            expectedOffset = offset + storedSize
        }
        if (expectedOffset != bytes.size) throw OtaException("EVENOTA table does not close at EOF")
        val main = components.firstOrNull { it.typeId == 0 }?.main
            ?: throw OtaException("Missing Apollo main component")
        val caseComponent = components.firstOrNull { it.typeId == 6 }
            ?: throw OtaException("Missing charging-case component")
        val caseVer = parseCase(caseComponent.payload).second
        val version = Regex("s200_v(\\d+\\.\\d+\\.\\d+\\.\\d+)").find(String(bytes, 0, minOf(bytes.size, 0x400), Charsets.ISO_8859_1))
            ?.groupValues?.getOrNull(1) ?: "Unknown"
        return Bundle(version, bytes, sha256Hex(bytes), components, main, caseComponent.caseImageSize, caseVer)
    }

    fun assertPinnedLatest(bundle: Bundle) {
        if (bundle.version != VERSION) throw OtaException("Bundle version ${bundle.version} != pinned $VERSION")
        if (bundle.sha256 != BUNDLE_SHA256 || sha256Hex(bundle.bytes) != BUNDLE_SHA256) throw OtaException("Bundle SHA-256 not pinned")
        if (bundle.components.size != 6) throw OtaException("Pinned latest bundle requires 6 components")
        val original = parse(bundle.bytes)
        bundle.components.zip(original.components).forEach { (part, expected) ->
            if (!part.header.contentEquals(expected.header) || !part.payload.contentEquals(expected.payload) ||
                part.copy(header = expected.header, payload = expected.payload) != expected
            ) throw OtaException("Component differs from pinned bundle")
        }
        val main = bundle.components.first { it.typeId == 0 }
        if (main.payload.size != MAIN_SIZE) throw OtaException("Main component size mismatch")
        if (sha256Hex(main.payload) != MAIN_SHA256) throw OtaException("Main component SHA-256 not pinned")
    }
}
