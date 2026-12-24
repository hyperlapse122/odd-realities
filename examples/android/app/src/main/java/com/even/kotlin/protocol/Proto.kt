package com.even.kotlin.protocol

import java.io.ByteArrayOutputStream

/**
 * Minimal protobuf wire writer. Pure Kotlin, no protobuf runtime dependency.
 * Only the wire types used by the Even G2 protocol (varint and length-delimited) are emitted.
 */
class ProtoWriter {
    private val out = ByteArrayOutputStream()

    fun rawVarint(value: Long): ProtoWriter {
        var v = value
        while (true) {
            if ((v and 0x7FL.inv()) == 0L) {
                out.write(v.toInt() and 0x7F)
                break
            }
            out.write(((v.toInt() and 0x7F) or 0x80))
            v = v ushr 7
        }
        return this
    }

    private fun key(field: Int, wireType: Int): ProtoWriter = rawVarint(((field shl 3) or wireType).toLong())

    fun varint(field: Int, value: Long): ProtoWriter {
        key(field, 0)
        rawVarint(value)
        return this
    }

    /** Writes an int32 even when it is zero (for explicit presence in proto3-like messages). */
    fun intAlways(field: Int, value: Int): ProtoWriter = varint(field, value.toLong())

    /** Writes an int32 only when non-zero (matches generated protobuf default omission). */
    fun int(field: Int, value: Int): ProtoWriter {
        if (value != 0) varint(field, value.toLong())
        return this
    }

    fun int64(field: Int, value: Long): ProtoWriter {
        if (value != 0L) varint(field, value)
        return this
    }

    fun int64Always(field: Int, value: Long): ProtoWriter = varint(field, value)

    fun bool(field: Int, value: Boolean): ProtoWriter {
        if (value) varint(field, 1L)
        return this
    }

    fun boolAlways(field: Int, value: Boolean): ProtoWriter = varint(field, if (value) 1L else 0L)

    fun string(field: Int, value: String): ProtoWriter {
        if (value.isNotEmpty()) bytes(field, value.toByteArray(Charsets.UTF_8))
        return this
    }

    fun stringAlways(field: Int, value: String): ProtoWriter =
        message(field, value.toByteArray(Charsets.UTF_8))

    /** Length-delimited field, always emitted even when empty (message fields). */
    fun message(field: Int, body: ByteArray): ProtoWriter {
        key(field, 2)
        rawVarint(body.size.toLong())
        out.write(body)
        return this
    }

    fun bytes(field: Int, value: ByteArray): ProtoWriter {
        if (value.isEmpty()) return this
        return message(field, value)
    }

    fun bytesAlways(field: Int, value: ByteArray): ProtoWriter = message(field, value)

    private fun fixed64Raw(field: Int, bits: Long): ProtoWriter {
        key(field, 1)
        for (i in 0..7) out.write(((bits ushr (8 * i)) and 0xFFL).toInt())
        return this
    }

    private fun fixed32Raw(field: Int, bits: Int): ProtoWriter {
        key(field, 5)
        for (i in 0..3) out.write((bits ushr (8 * i)) and 0xFF)
        return this
    }

    fun double(field: Int, value: Double): ProtoWriter =
        if (value != 0.0) fixed64Raw(field, value.toRawBits()) else this

    fun doubleAlways(field: Int, value: Double): ProtoWriter = fixed64Raw(field, value.toRawBits())

    fun float(field: Int, value: Float): ProtoWriter =
        if (value != 0f) fixed32Raw(field, value.toRawBits()) else this

    fun floatAlways(field: Int, value: Float): ProtoWriter = fixed32Raw(field, value.toRawBits())

    fun fixed64(field: Int, value: Long): ProtoWriter = fixed64Raw(field, value)

    fun packedVarints(field: Int, values: List<Int>): ProtoWriter {
        if (values.isEmpty()) return this
        val inner = ProtoWriter()
        for (v in values) inner.rawVarint(v.toLong())
        return message(field, inner.toByteArray())
    }

    fun toByteArray(): ByteArray = out.toByteArray()
}

class ProtoReader(private val data: ByteArray, private val start: Int = 0, private val end: Int = data.size) {
    data class Field(val number: Int, val wireType: Int, val varint: Long, val bytes: ByteArray?)

    private val fields = mutableListOf<Field>()

    init {
        var pos = start
        while (pos < end) {
            val (tag, next) = readVarint(data, pos, end) ?: break
            pos = next
            val number = (tag ushr 3).toInt()
            val wire = (tag and 0x7L).toInt()
            if (number == 0) break
            when (wire) {
                0 -> {
                    val (v, n2) = readVarint(data, pos, end) ?: break
                    fields.add(Field(number, wire, v, null))
                    pos = n2
                }
                1 -> {
                    if (pos + 8 > end) break
                    val b = data.copyOfRange(pos, pos + 8)
                    fields.add(Field(number, wire, 0, b))
                    pos += 8
                }
                2 -> {
                    val (lenL, n2) = readVarint(data, pos, end) ?: break
                    val len = lenL.toInt()
                    if (len < 0 || n2 + len > end) break
                    fields.add(Field(number, wire, 0, data.copyOfRange(n2, n2 + len)))
                    pos = n2 + len
                }
                5 -> {
                    if (pos + 4 > end) break
                    val b = data.copyOfRange(pos, pos + 4)
                    fields.add(Field(number, wire, 0, b))
                    pos += 4
                }
                else -> break
            }
        }
    }

    fun all(): List<Field> = fields
    fun has(number: Int): Boolean = fields.any { it.number == number }
    fun last(number: Int): Field? = fields.lastOrNull { it.number == number && it.wireType == 0 }
    fun varint(number: Int): Long? = last(number)?.varint
    fun int(number: Int): Int? = varint(number)?.toInt()
    fun double(number: Int): Double? {
        val f = fields.lastOrNull { it.number == number && it.wireType == 1 } ?: return null
        val b = f.bytes ?: return null
        var bits = 0L
        for (i in 0..7) bits = bits or ((b[i].toLong() and 0xFF) shl (8 * i))
        return Double.fromBits(bits)
    }
    fun bool(number: Int): Boolean? = varint(number)?.let { it != 0L }
    fun float(number: Int): Float? {
        val f = fields.lastOrNull { it.number == number && it.wireType == 5 } ?: return null
        val b = f.bytes ?: return null
        var bits = 0
        for (i in 0..3) bits = bits or ((b[i].toInt() and 0xFF) shl (8 * i))
        return Float.fromBits(bits)
    }
    fun fixed64(number: Int): Long? {
        val f = fields.lastOrNull { it.number == number && it.wireType == 1 } ?: return null
        val b = f.bytes ?: return null
        var bits = 0L
        for (i in 0..7) bits = bits or ((b[i].toLong() and 0xFF) shl (8 * i))
        return bits
    }
    fun repeatedDoubles(number: Int): List<Double> =
        fields.filter { it.number == number && it.wireType == 1 }.mapNotNull { f ->
            val b = f.bytes ?: return@mapNotNull null
            var bits = 0L
            for (i in 0..7) bits = bits or ((b[i].toLong() and 0xFF) shl (8 * i))
            Double.fromBits(bits)
        }
    fun bytes(number: Int): ByteArray? = fields.lastOrNull { it.number == number && it.wireType == 2 }?.bytes
    fun string(number: Int): String? = bytes(number)?.toString(Charsets.UTF_8)
    fun message(number: Int): ProtoReader? = bytes(number)?.let { ProtoReader(it) }
    fun messages(number: Int): List<ProtoReader> =
        fields.filter { it.number == number && it.wireType == 2 }.mapNotNull { it.bytes?.let { b -> ProtoReader(b) } }

    fun repeatedInts(number: Int): List<Int> {
        val result = mutableListOf<Int>()
        for (f in fields) {
            if (f.number != number) continue
            when (f.wireType) {
                0 -> result.add(f.varint.toInt())
                2 -> {
                    val b = f.bytes ?: continue
                    var pos = 0
                    while (pos < b.size) {
                        val (v, n) = readVarintIn(b, pos) ?: break
                        result.add(v.toInt())
                        pos = n
                    }
                }
            }
        }
        return result
    }

    fun repeatedVarints(number: Int): List<Long> {
        val result = mutableListOf<Long>()
        for (f in fields) {
            if (f.number != number) continue
            when (f.wireType) {
                0 -> result.add(f.varint)
                2 -> {
                    val b = f.bytes ?: continue
                    var pos = 0
                    while (pos < b.size) {
                        val (v, n) = readVarintIn(b, pos) ?: break
                        result.add(v)
                        pos = n
                    }
                }
            }
        }
        return result
    }

    fun repeatedStrings(number: Int): List<String> =
        fields.filter { it.number == number && it.wireType == 2 }.mapNotNull { it.bytes?.toString(Charsets.UTF_8) }

    companion object {
        private fun readVarintIn(b: ByteArray, start: Int): Pair<Long, Int>? {
            var result = 0L
            var shift = 0
            var pos = start
            while (pos < b.size && shift < 64) {
                val v = b[pos].toInt() and 0xFF
                result = result or ((v and 0x7F).toLong() shl shift)
                pos++
                if ((v and 0x80) == 0) return result to pos
                shift += 7
            }
            return null
        }

        private fun readVarint(data: ByteArray, start: Int, end: Int): Pair<Long, Int>? {
            var result = 0L
            var shift = 0
            var pos = start
            while (pos < end && shift < 64) {
                val v = data[pos].toInt() and 0xFF
                result = result or ((v and 0x7F).toLong() shl shift)
                pos++
                if ((v and 0x80) == 0) return result to pos
                shift += 7
            }
            return null
        }
    }
}
