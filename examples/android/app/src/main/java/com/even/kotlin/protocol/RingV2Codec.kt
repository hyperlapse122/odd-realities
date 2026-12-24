package com.even.kotlin.protocol

/** Best-effort decoders for R1 v2 system responses (deviceInfo etc.). */
object RingV2Codec {
    data class SystemInfo(
        val hw: String? = null,
        val sw: String? = null,
        val serial: String? = null,
        val raw: String = ""
    )

    fun parseSystemInfo(payload: ByteArray): SystemInfo {
        val raw = Hex.encode(payload)
        if (payload.isEmpty()) return SystemInfo(raw = raw)
        // 2.5.0 BleRing1SystemInfo.fromBytes returns a 34-byte null-padded ASCII block:
        // version/hw at 0..15, sw at 16..31, optional serial elsewhere.
        val ascii = String(payload, Charsets.UTF_8).trimEnd('\u0000')
        val texts = Regex("[ -~]{4,}").findAll(ascii).map { it.value.trim() }.filter { it.isNotEmpty() }.toList()
        val serial = Regex("[A-Z0-9]{15,}").find(ascii)?.value
        return SystemInfo(
            hw = texts.getOrNull(0)?.takeIf { it.length <= 32 },
            sw = texts.getOrNull(1)?.takeIf { it.length <= 32 },
            serial = serial,
            raw = raw
        )
    }
}
