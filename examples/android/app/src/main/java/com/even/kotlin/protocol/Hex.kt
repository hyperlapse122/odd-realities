package com.even.kotlin.protocol

object Hex {
    private const val DIGITS = "0123456789ABCDEF"

    fun encode(bytes: ByteArray): String {
        val sb = StringBuilder(bytes.size * 2)
        for (b in bytes) {
            val v = b.toInt() and 0xFF
            sb.append(DIGITS[v shr 4]).append(DIGITS[v and 0x0F])
        }
        return sb.toString()
    }

    fun encodeSpaced(bytes: ByteArray): String = bytes.joinToString(" ") { b ->
        val v = b.toInt() and 0xFF
        "" + DIGITS[v shr 4] + DIGITS[v and 0x0F]
    }

    fun decode(text: String): ByteArray? {
        val cleaned = text.filterNot { it.isWhitespace() || it == ':' || it == ',' || it == '-' || it == '_' }
        if (cleaned.length % 2 != 0) return null
        val out = ByteArray(cleaned.length / 2)
        for (i in out.indices) {
            val hi = Character.digit(cleaned[2 * i], 16)
            val lo = Character.digit(cleaned[2 * i + 1], 16)
            if (hi < 0 || lo < 0) return null
            out[i] = ((hi shl 4) or lo).toByte()
        }
        return out
    }
}
