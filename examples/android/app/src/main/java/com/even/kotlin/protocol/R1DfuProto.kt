package com.even.kotlin.protocol

/**
 * R1 Nordic Secure DFU protocol constants/helpers, ported from
 * the public repository evenRealities-webflasher's R1 DFU implementation (analysis reference).
 * Transport is implemented separately from the normal RingProtocol.
 */
object R1DfuProto {
    const val VERSION = "2.5.0.0005"
    const val ARCHIVE_SHA256 = "8f54bee3ae7eea0b3a442dd59201eedf07262a17e54130fa4e018f4cad94a0e8"
    const val APPLICATION_SHA256 = "2cb544e05413dec300f1b6e490af722c7e68c9b308ba085dc6353b1344a7bc1c"
    const val APPLICATION_SIZE = 619_252
    const val DAT_SHA256 = "266029c48a43382f7ccbe3a6ee07683aed2164f3a198ceaa966d96fb0c26a0d1"
    const val DAT_SIZE = 141
    const val PACKET_BYTES = 20
    const val PRN_INTERVAL = 12
    const val FIRST_DATA_OBJECT_SETTLE_MS = 400L
    const val OBJECT_RETRY_SETTLE_MS = 150L
    const val OBJECT_ATTEMPTS = 3
    const val RESPONSE_TIMEOUT_MS = 10_000L

    const val DFU_SERVICE = "0000fe59-0000-1000-8000-00805f9b34fb"
    const val DFU_CONTROL = "8ec90001-f315-4f60-9fb8-838830daea50"
    const val DFU_PACKET = "8ec90002-f315-4f60-9fb8-838830daea50"
    const val DFU_BUTTONLESS = "8ec90003-f315-4f60-9fb8-838830daea50"

    object Op {
        const val CREATE = 0x01
        const val SET_PRN = 0x02
        const val CALC_CRC = 0x03
        const val EXECUTE = 0x04
        const val REQUEST_RECEIPT = 0x05
        const val SELECT = 0x06
    }
    object ObjType { const val COMMAND = 0x01; const val DATA = 0x02 }
    const val RESPONSE_CODE = 0x60
    const val STATUS_SUCCESS = 0x01

    data class Response(val op: Int, val status: Int, val payload: ByteArray) {
        val ok: Boolean get() = status == STATUS_SUCCESS
    }
    data class SelectResult(val maxSize: Int, val offset: Int, val crc: Long)

    fun crc32(data: ByteArray, length: Int = data.size): Long =
        java.util.zip.CRC32().apply { update(data, 0, length) }.value

    fun createObjectPayload(type: Int, size: Int): ByteArray = ByteArray(6).also {
        it[0] = Op.CREATE.toByte(); it[1] = type.toByte()
        it[2] = (size and 0xFF).toByte(); it[3] = ((size ushr 8) and 0xFF).toByte()
        it[4] = ((size ushr 16) and 0xFF).toByte(); it[5] = ((size ushr 24) and 0xFF).toByte()
    }
    fun setPrnPayload(interval: Int): ByteArray = byteArrayOf(
        Op.SET_PRN.toByte(), (interval and 0xFF).toByte(), ((interval shr 8) and 0xFF).toByte()
    )
    fun selectPayload(type: Int): ByteArray = byteArrayOf(Op.SELECT.toByte(), type.toByte())
    fun calcCrcPayload(): ByteArray = byteArrayOf(Op.CALC_CRC.toByte())
    fun executePayload(): ByteArray = byteArrayOf(Op.EXECUTE.toByte())
    fun enterBootloaderPayload(): ByteArray = byteArrayOf(0x01)

    fun parseResponse(bytes: ByteArray): Response? {
        if (bytes.size < 3 || (bytes[0].toInt() and 0xFF) != RESPONSE_CODE) return null
        return Response(
            op = bytes[1].toInt() and 0xFF,
            status = bytes[2].toInt() and 0xFF,
            payload = if (bytes.size > 3) bytes.copyOfRange(3, bytes.size) else ByteArray(0)
        )
    }

    private fun u32le(b: ByteArray, off: Int): Long =
        (b[off].toLong() and 0xFF) or ((b[off + 1].toLong() and 0xFF) shl 8) or
            ((b[off + 2].toLong() and 0xFF) shl 16) or ((b[off + 3].toLong() and 0xFF) shl 24)

    fun parseSelectResult(resp: Response): SelectResult? {
        if (!resp.ok || resp.op != Op.SELECT || resp.payload.size < 12) return null
        return SelectResult(
            maxSize = u32le(resp.payload, 0).toInt(),
            offset = u32le(resp.payload, 4).toInt(),
            crc = u32le(resp.payload, 8)
        )
    }
    fun parseCalcCrcResult(resp: Response): Pair<Int, Long>? {
        if (!resp.ok || resp.op != Op.CALC_CRC || resp.payload.size < 8) return null
        return Pair(u32le(resp.payload, 0).toInt(), u32le(resp.payload, 4))
    }
    fun parseReceipt(resp: Response): Pair<Int, Long>? {
        if (!resp.ok || resp.payload.size < 8) return null
        return Pair(u32le(resp.payload, 0).toInt(), u32le(resp.payload, 4))
    }
    fun packets(data: ByteArray, start: Int = 0, end: Int = data.size): List<ByteArray> {
        val out = ArrayList<ByteArray>()
        var off = start
        while (off < end) {
            val n = minOf(PACKET_BYTES, end - off)
            out.add(data.copyOfRange(off, off + n))
            off += n
        }
        return out
    }
}
