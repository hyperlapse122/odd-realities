package com.even.kotlin.protocol

/**
 * CRC-16/CCITT-FALSE (init 0xFFFF, poly 0x1021), verified against the Even Realities G2
 * wire protocol (blutter asm of EvenBleTransport and G2CC docs: payload `080c104f7200`
 * -> 0xcc79, on-wire 79 cc).
 */
object Crc16 {
    fun compute(data: ByteArray, offset: Int = 0, length: Int = data.size - offset): Int {
        var crc = 0xFFFF
        var i = offset
        val end = offset + length
        while (i < end) {
            crc = crc xor ((data[i].toInt() and 0xFF) shl 8)
            var bit = 0
            while (bit < 8) {
                crc = if ((crc and 0x8000) != 0) ((crc shl 1) xor 0x1021) else (crc shl 1)
                crc = crc and 0xFFFF
                bit++
            }
            i++
        }
        return crc and 0xFFFF
    }

    fun compute(vararg parts: ByteArray): Int {
        var crc = 0xFFFF
        for (part in parts) {
            for (b in part) {
                crc = crc xor ((b.toInt() and 0xFF) shl 8)
                var bit = 0
                while (bit < 8) {
                    crc = if ((crc and 0x8000) != 0) ((crc shl 1) xor 0x1021) else (crc shl 1)
                    crc = crc and 0xFFFF
                    bit++
                }
            }
        }
        return crc and 0xFFFF
    }
}
