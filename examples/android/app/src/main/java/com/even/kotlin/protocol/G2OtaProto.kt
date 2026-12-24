package com.even.kotlin.protocol

/**
 * G2 BLE OTA wire envelope, ported from
 * the public repository evenRealities-webflasher's G2 BLE OTA implementation (analysis reference).
 *
 * This is NOT the normal app AA codec: header is 8 bytes
 * [0xAA, 0x21, seq, chunkLen, totalFragments, fragIndex, sid, 0x00] with the
 * CRC-16/CCITT-FALSE appended inside the body before chunking. Fragments are
 * rigid 232-byte splits (no tail avoidance), and body CRC is only on the last
 * fragment.
 */
object G2OtaProto {
    const val DATA_SERVICE = "00002760-08c2-11e1-9073-0e8ac72e1001"
    const val DATA_WRITE = "00002760-08c2-11e1-9073-0e8ac72e0001"
    const val DATA_NOTIFY = "00002760-08c2-11e1-9073-0e8ac72e0002"
    const val CTRL_SERVICE = "00002760-08c2-11e1-9073-0e8ac72e5450"
    const val CTRL_WRITE = "00002760-08c2-11e1-9073-0e8ac72e5401"
    const val CTRL_NOTIFY = "00002760-08c2-11e1-9073-0e8ac72e5402"

    const val SID_CONTROL = 0xC0
    const val SID_BLOCK = 0xC1
    const val SID_HEARTBEAT = 0x80
    const val BLOCK_BYTES = 4096
    const val FRAG_BYTES = 232

    object Op {
        const val BEGIN = 0x00
        const val FILE_CHECK = 0x01
        const val BLOCK = 0x02
        const val END = 0x03
    }
    object Status {
        const val SUCCESS = 0
        const val HEADER_ERR = 1
        const val PATH_ERR = 2
        const val CRC_ERR = 3
        const val TIMEOUT = 4
        const val NO_RESOURCES = 5
        const val FLASH_WRITE_ERR = 6
        const val CHECK_FAIL = 7
        const val UPDATING = 8
        const val SYS_RESTART = 9
        const val FAIL = 10
        fun label(code: Int): String = when (code) {
            SUCCESS -> "SUCCESS"; HEADER_ERR -> "HEADER_ERR"; PATH_ERR -> "PATH_ERR"; CRC_ERR -> "CRC_ERR"
            TIMEOUT -> "TIMEOUT"; NO_RESOURCES -> "NO_RESOURCES"; FLASH_WRITE_ERR -> "FLASH_WRITE_ERR"
            CHECK_FAIL -> "CHECK_FAIL"; UPDATING -> "UPDATING"; SYS_RESTART -> "SYS_RESTART"; FAIL -> "FAIL"
            else -> "UNKNOWN($code)"
        }
    }
    val END_OK = setOf(Status.SUCCESS, Status.UPDATING, Status.SYS_RESTART)

    data class Ack(val sequence: Int, val sid: Int, val flag: Int, val opcode: Int, val status: Int)

    /** Builds OTA AA frames for a payload; seq is shared by all fragments of this body. */
    fun envelope(sid: Int, payload: ByteArray, seq: Int): List<ByteArray> {
        val crc = Crc16.compute(payload)
        val body = ByteArray(payload.size + 2)
        System.arraycopy(payload, 0, body, 0, payload.size)
        body[payload.size] = (crc and 0xFF).toByte()
        body[payload.size + 1] = ((crc shr 8) and 0xFF).toByte()
        val total = maxOf(1, (body.size + FRAG_BYTES - 1) / FRAG_BYTES)
        val out = ArrayList<ByteArray>(total)
        for (i in 0 until total) {
            val start = i * FRAG_BYTES
            val end = minOf(start + FRAG_BYTES, body.size)
            val chunk = body.copyOfRange(start, end)
            val frame = ByteArray(8 + chunk.size)
            frame[0] = 0xAA.toByte()
            frame[1] = 0x21
            frame[2] = (seq and 0xFF).toByte()
            frame[3] = chunk.size.toByte()
            frame[4] = total.toByte()
            frame[5] = (i + 1).toByte()
            frame[6] = (sid and 0xFF).toByte()
            frame[7] = 0x00
            System.arraycopy(chunk, 0, frame, 8, chunk.size)
            out.add(frame)
        }
        return out
    }

    fun control(opcode: Int, data: ByteArray = ByteArray(0), seq: Int): List<ByteArray> {
        val payload = ByteArray(1 + data.size)
        payload[0] = (opcode and 0xFF).toByte()
        System.arraycopy(data, 0, payload, 1, data.size)
        return envelope(SID_CONTROL, payload, seq)
    }

    fun begin(seq: Int): List<ByteArray> = control(Op.BEGIN, ByteArray(0), seq)
    fun fileCheck(header: ByteArray, seq: Int): List<ByteArray> {
        require(header.size == 128) { "component header must be 128 bytes" }
        return control(Op.FILE_CHECK, header, seq)
    }
    fun end(seq: Int): List<ByteArray> = control(Op.END, ByteArray(0), seq)

    /** Marker on 0xC0 followed by block data on 0xC1, both sharing one seq. */
    fun block(block: ByteArray, seq: Int): List<ByteArray> {
        val out = ArrayList<ByteArray>()
        out.addAll(control(Op.BLOCK, ByteArray(0), seq))
        out.addAll(envelope(SID_BLOCK, block, seq))
        return out
    }

    /** Heartbeat frame on sid 0x80, payload 08 0e 10 26 6a 00. */
    fun heartbeat(seq: Int): List<ByteArray> =
        envelope(SID_HEARTBEAT, byteArrayOf(0x08, 0x0E, 0x10, 0x26, 0x6A, 0x00), seq)

    fun parseAck(frame: ByteArray): Ack? {
        if (frame.size < 10) return null
        if ((frame[0].toInt() and 0xFF) != 0xAA || (frame[1].toInt() and 0xFF) != 0x12) return null
        val payloadLen = (frame[3].toInt() and 0xFF) - 2
        if (payloadLen < 2 || 8 + 2 > frame.size) return null
        return Ack(
            sequence = frame[2].toInt() and 0xFF,
            sid = frame[6].toInt() and 0xFF,
            flag = frame[7].toInt() and 0xFF,
            opcode = frame[8].toInt() and 0xFF,
            status = frame[9].toInt() and 0xFF
        )
    }
}
