package com.even.kotlin.protocol

import java.util.zip.CRC32

/**
 * Even file service (efs_transmit) for G2 SID 0xC4 (command send), 0xC5 (raw
 * file data) and 0xC6 (command export/read).
 *
 * Payload framing is hand-rolled bytes, NOT protobuf:
 *   command payload = [cid u8] ++ data
 *   response payload = [cid u8][rsp u8] (export responses append data[2:])
 *
 * Evidence: even_ble_file_package.dart (fromSendBytes/fromExportBytes),
 * ble_g2_cmd_service_file_ext.dart, G2CC PROTOCOL_NOTES.md file-push capture.
 *
 * Note: the official START metadata serializer (_getSendMetaData) lives in the
 * un-dumped dart:mixin_deduplication library. The 93-byte layout below matches
 * the G2CC hardware capture; the digest algorithm is not confirmed and we use
 * standard CRC-32 (IEEE/zlib).
 */
object EfsTransmitProto {
    object FileType {
        const val NOTIFICATION_JSON_WHITELIST = 0
        const val ANDROID_MSG_JSON_NOTIFICATION = 1
        const val TRACEPOINT_FILE = 3
        const val OTHER_FILE = 170
    }
    object SendCid {
        const val SEND_START = 0
        const val SEND_DATA = 1
        const val SEND_RESULT_CHECK = 2
    }
    object ExportCid {
        const val EXPORT_START = 0
        const val EXPORT_DATA = 1
        const val EXPORT_RESULT_CHECK = 2
        const val EXPORT_CANCEL = 3
    }
    object Rsp {
        const val SUCCESS = 0
        const val START_ERR = 1
        const val DATA_CRC_ERR = 2
        const val FLASH_WRITE_ERR = 3
        const val TIMEOUT = 4
        const val NO_RESOURCES = 5
        const val RESULT_CHECK_FAIL = 6
        const val FAIL = 7
        const val CANCEL = 8

        fun label(code: Int): String = when (code) {
            SUCCESS -> "SUCCESS"
            START_ERR -> "START_ERR"
            DATA_CRC_ERR -> "DATA_CRC_ERR"
            FLASH_WRITE_ERR -> "FLASH_WRITE_ERR"
            TIMEOUT -> "TIMEOUT"
            NO_RESOURCES -> "NO_RESOURCES"
            RESULT_CHECK_FAIL -> "RESULT_CHECK_FAIL"
            FAIL -> "FAIL"
            CANCEL -> "CANCEL"
            else -> "UNKNOWN($code)"
        }
    }

    const val SEND_CHUNK_SIZE = 4096
    const val NOTIFICATION_FILE_PATH = "user/notify_whitelist.json"

    data class FileResponse(val cid: Int, val rsp: Int, val extra: ByteArray = ByteArray(0)) {
        val ok: Boolean get() = rsp == Rsp.SUCCESS
    }

    fun pathFor(fileType: Int, explicitPath: String? = null): String = when {
        !explicitPath.isNullOrBlank() -> explicitPath
        fileType == FileType.NOTIFICATION_JSON_WHITELIST ||
            fileType == FileType.ANDROID_MSG_JSON_NOTIFICATION -> NOTIFICATION_FILE_PATH
        else -> NOTIFICATION_FILE_PATH
    }

    fun crc32(data: ByteArray): Int = CRC32().apply { update(data) }.value.toInt()

    /** [cid=0][reserved4][size u32LE][digest u32LE][path 64B][padding 16B] = 93 bytes. */
    fun buildStartPayload(fileType: Int, data: ByteArray, path: String = pathFor(fileType)): ByteArray {
        val out = ByteArray(93)
        out[0] = SendCid.SEND_START.toByte()
        // 1..4 reserved zero
        putU32LE(out, 5, data.size + 2)
        putU32LE(out, 9, crc32(data))
        val pathBytes = path.toByteArray(Charsets.US_ASCII)
        val copyLen = minOf(pathBytes.size, 63)
        System.arraycopy(pathBytes, 0, out, 13, copyLen)
        // 77..92 padding zero
        return out
    }

    fun buildSendDataHeader(): ByteArray = byteArrayOf(SendCid.SEND_DATA.toByte())

    fun buildResultCheck(): ByteArray = byteArrayOf(SendCid.SEND_RESULT_CHECK.toByte())

    fun chunks(data: ByteArray, chunkSize: Int = SEND_CHUNK_SIZE): List<ByteArray> {
        require(chunkSize > 0) { "chunkSize must be > 0" }
        if (data.isEmpty()) return emptyList()
        val out = ArrayList<ByteArray>((data.size + chunkSize - 1) / chunkSize)
        var off = 0
        while (off < data.size) {
            val end = minOf(off + chunkSize, data.size)
            out.add(data.copyOfRange(off, end))
            off = end
        }
        return out
    }

    fun buildExportStartPayload(cid: Int, data: ByteArray): ByteArray {
        val out = ByteArray(1 + data.size)
        out[0] = cid.toByte()
        System.arraycopy(data, 0, out, 1, data.size)
        return out
    }

    fun parseSendResponse(payload: ByteArray): FileResponse? {
        if (payload.size < 2) return null
        return FileResponse(payload[0].toInt() and 0xFF, payload[1].toInt() and 0xFF)
    }

    fun parseExportResponse(payload: ByteArray): FileResponse? {
        if (payload.size < 2) return null
        val extra = if (payload.size > 2) payload.copyOfRange(2, payload.size) else ByteArray(0)
        return FileResponse(payload[0].toInt() and 0xFF, payload[1].toInt() and 0xFF, extra)
    }

    private fun putU32LE(buf: ByteArray, off: Int, value: Int) {
        buf[off] = (value and 0xFF).toByte()
        buf[off + 1] = ((value ushr 8) and 0xFF).toByte()
        buf[off + 2] = ((value ushr 16) and 0xFF).toByte()
        buf[off + 3] = ((value ushr 24) and 0xFF).toByte()
    }
}
