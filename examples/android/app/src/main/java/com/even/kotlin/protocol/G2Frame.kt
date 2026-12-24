package com.even.kotlin.protocol

import java.io.ByteArrayOutputStream

/**
 * Even G2 AA wire envelope, analyzed from the official Even 2.5.0 app
 * (`package:even_connect/g2/proto/models/even_ble_transport.dart`, class EvenBleTransport)
 * and cross-checked against the G2CC protocol documentation / BTSnoop captures.
 *
 * Header (8 bytes):
 *  0   0xAA magic
 *  1   (destinationId << 4) | sourceId      phone->glasses: 0x21, glasses->phone: 0x12
 *  2   syncId (transport counter 0..255)
 *  3   packetLen = payload length (+2 on the last packet, for CRC)
 *  4   packetTotalNum
 *  5   packetSerialNum (1-based)
 *  6   serviceId (0x80 device settings, 0x09 UI settings, 0xE0 EvenHub, 0x06 teleprompt, ...)
 *  7   flags: bit0 notify | bits1..4 resultCode | bit5 syncBoth/reserve | bits6..7 version
 *
 * Payload follows. On the final packet only, a CRC-16/CCITT-FALSE over the ENTIRE
 * reassembled payload is appended little-endian. Non-final packets carry no CRC.
 */
data class G2Packet(
    val headId: Int,
    val sourceId: Int,
    val destinationId: Int,
    val syncId: Int,
    val packetLen: Int,
    val packetTotalNum: Int,
    val packetSerialNum: Int,
    val serviceId: Int,
    val notify: Boolean,
    val resultCode: Int,
    val syncBoth: Boolean,
    val version: Int,
    val payload: ByteArray,
    val crc: Int?
)

data class G2Message(
    val serviceId: Int,
    val syncId: Int,
    val notify: Boolean,
    val resultCode: Int,
    val sourceId: Int,
    val destinationId: Int,
    val payload: ByteArray,
    val crcOk: Boolean,
    val packetCount: Int = 1
)

object G2FrameCodec {
    const val MAGIC = 0xAA
    const val HEADER_SIZE = 8
    const val CRC_SIZE = 2
    const val MAX_WIRE_PAYLOAD = 253

    /**
     * Splits [payload] and builds AA frames exactly like the official app's
     * `_splitDataIntoPackets`: max chunk = mtu - 15, final-chunk threshold = mtu - 17,
     * so the final packet never leaves a tiny tail and fits with its 2-byte CRC.
     */
    fun encode(
        serviceId: Int,
        payload: ByteArray,
        syncId: Int,
        syncBoth: Boolean = true,
        sourceId: Int = 1,
        destinationId: Int = 2,
        mtu: Int = 247,
        notify: Boolean = false,
        resultCode: Int = 0,
        version: Int = 0
    ): List<ByteArray> {
        if (payload.isEmpty()) return emptyList()
        val maxPayload = minOf(mtu - 15, MAX_WIRE_PAYLOAD).coerceAtLeast(16)
        val threshold = minOf(mtu - 17, MAX_WIRE_PAYLOAD - CRC_SIZE).coerceAtLeast(2).coerceAtMost(maxPayload)
        val ranges = ArrayList<Pair<Int, Int>>()
        var offset = 0
        while (offset < payload.size) {
            val remaining = payload.size - offset
            val size = if (remaining <= threshold) {
                remaining
            } else {
                minOf(remaining - threshold, maxPayload).coerceIn(2, maxPayload)
            }
            ranges.add(offset to (offset + size))
            offset += size
        }
        val total = ranges.size
        val crc = Crc16.compute(payload)
        val frames = ArrayList<ByteArray>(total)
        for (i in ranges.indices) {
            val (start, end) = ranges[i]
            val serial = i + 1
            val isLast = serial == total
            val chunk = payload.copyOfRange(start, end)
            val packetLen = chunk.size + if (isLast) CRC_SIZE else 0
            val out = ByteArrayOutputStream(HEADER_SIZE + packetLen)
            out.write(MAGIC)
            out.write(((destinationId and 0x0F) shl 4) or (sourceId and 0x0F))
            out.write(syncId and 0xFF)
            out.write(packetLen and 0xFF)
            out.write(total and 0xFF)
            out.write(serial and 0xFF)
            out.write(serviceId and 0xFF)
            var flags = 0
            if (notify) flags = flags or 0x01
            flags = flags or ((resultCode and 0x0F) shl 1)
            if (syncBoth) flags = flags or 0x20
            flags = flags or ((version and 0x03) shl 6)
            out.write(flags)
            out.write(chunk)
            if (isLast) {
                out.write(crc and 0xFF)
                out.write((crc ushr 8) and 0xFF)
            }
            frames.add(out.toByteArray())
        }
        return frames
    }

    /** Structural decode of a single AA frame (one BLE notification or one written frame). */
    fun decode(data: ByteArray): G2Packet? {
        if (data.size < HEADER_SIZE) return null
        if ((data[0].toInt() and 0xFF) != MAGIC) return null
        val b1 = data[1].toInt() and 0xFF
        val syncId = data[2].toInt() and 0xFF
        val packetLen = data[3].toInt() and 0xFF
        val total = data[4].toInt() and 0xFF
        val serial = data[5].toInt() and 0xFF
        val serviceId = data[6].toInt() and 0xFF
        val flags = data[7].toInt() and 0xFF
        if (total <= 0 || serial <= 0 || serial > total) return null
        if (data.size < HEADER_SIZE + packetLen) return null
        val isLast = serial == total
        val payloadLen = if (isLast) {
            if (packetLen < CRC_SIZE) return null
            packetLen - CRC_SIZE
        } else packetLen
        val payload = data.copyOfRange(HEADER_SIZE, HEADER_SIZE + payloadLen)
        val crc = if (isLast) {
            val at = HEADER_SIZE + payloadLen
            (data[at].toInt() and 0xFF) or ((data[at + 1].toInt() and 0xFF) shl 8)
        } else null
        return G2Packet(
            headId = MAGIC,
            sourceId = b1 and 0x0F,
            destinationId = (b1 shr 4) and 0x0F,
            syncId = syncId,
            packetLen = packetLen,
            packetTotalNum = total,
            packetSerialNum = serial,
            serviceId = serviceId,
            notify = (flags and 0x01) != 0,
            resultCode = (flags shr 1) and 0x0F,
            syncBoth = (flags and 0x20) != 0,
            version = (flags shr 6) and 0x03,
            payload = payload,
            crc = crc
        )
    }

    fun encodeSingle(
        serviceId: Int,
        payload: ByteArray,
        syncId: Int,
        syncBoth: Boolean = true,
        mtu: Int = 247
    ): ByteArray = encode(serviceId, payload, syncId, syncBoth, mtu = mtu).first()
}

/**
 * Reassembles AA multi-packet messages. Keyed by (syncId, serviceId) since one
 * pending request per syncId/serviceId is in flight at a time in this app.
 */
class G2Reassembler {
    private data class Partial(
        val total: Int,
        val chunks: MutableMap<Int, ByteArray>,
        var lastCrc: Int?
    )

    private val pending = HashMap<Pair<Int, Int>, Partial>()
    var droppedBadFrames: Int = 0
        private set

    fun clear() = pending.clear()

    /** Feed one notification. Returns a complete message when the last missing packet arrives. */
    fun feed(raw: ByteArray): G2Message? {
        val p = G2FrameCodec.decode(raw) ?: run { droppedBadFrames++; return null }
        val key = p.syncId to p.serviceId
        if (p.packetTotalNum == 1) {
            val computed = Crc16.compute(p.payload)
            return G2Message(
                serviceId = p.serviceId,
                syncId = p.syncId,
                notify = p.notify,
                resultCode = p.resultCode,
                sourceId = p.sourceId,
                destinationId = p.destinationId,
                payload = p.payload,
                crcOk = p.crc == computed,
                packetCount = 1
            )
        }
        var partial = pending[key]
        if (partial == null || partial.total != p.packetTotalNum) {
            partial = Partial(p.packetTotalNum, mutableMapOf(), null)
            pending[key] = partial
        }
        partial.chunks[p.packetSerialNum] = p.payload
        if (p.packetSerialNum == p.packetTotalNum) partial.lastCrc = p.crc
        if (partial.chunks.size >= partial.total && partial.lastCrc != null) {
            pending.remove(key)
            val out = ByteArrayOutputStream()
            for (i in 1..partial.total) {
                val chunk = partial.chunks[i] ?: return null
                out.write(chunk)
            }
            val payload = out.toByteArray()
            val crcOk = Crc16.compute(payload) == partial.lastCrc
            return G2Message(
                serviceId = p.serviceId,
                syncId = p.syncId,
                notify = p.notify,
                resultCode = p.resultCode,
                sourceId = p.sourceId,
                destinationId = p.destinationId,
                payload = payload,
                crcOk = crcOk,
                packetCount = partial.total
            )
        }
        return null
    }
}
