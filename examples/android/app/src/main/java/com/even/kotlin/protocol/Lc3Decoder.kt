package com.even.kotlin.protocol

/**
 * LC3 → PCM decoder backed by liblc3 (google/liblc3) via a small JNI wrapper.
 *
 * Official Even app uses `flutter_ezw_lc3` (also liblc3 FFI) with the G2 defaults:
 * 10 ms frames, 16 kHz, mono, 16-bit PCM. The G2 mic notification carries 200 bytes
 * of LC3 = 5 frames of 40 bytes (32 kbps); each frame decodes to 160 samples = 320
 * bytes of little-endian S16 PCM.
 */
class Lc3Decoder(
    val dtUs: Int = 10_000,
    val srHz: Int = 16_000,
    val channels: Int = 1,
    val frameBytes: Int = 40
) : AutoCloseable {
    private var handle: Long = 0L
    var lastError: String? = null
        private set

    init {
        try {
            handle = nativeCreate(dtUs, srHz, channels)
            if (handle == 0L) lastError = "lc3_setup_decoder failed (dt=$dtUs, sr=$srHz)"
        } catch (t: Throwable) {
            lastError = "libeven_lc3 load failed: ${t.message}"
        }
    }

    val available: Boolean get() = handle != 0L
    val frameSamples: Int get() = if (srHz == 16_000 && dtUs == 10_000) 160 else nativeFrameSamples(dtUs, srHz)
    val pcmBytesPerFrame: Int get() = frameSamples * 2

    /**
     * Decodes [streamBytes] in fixed [frameBytes] chunks. Trailing bytes smaller
     * than a frame are ignored. Returns S16LE mono PCM, or null when unavailable
     * or liblc3 rejects the frame.
     */
    fun decode(streamBytes: ByteArray, frameBytesOverride: Int = frameBytes): ByteArray? {
        if (handle == 0L) return null
        if (streamBytes.isEmpty() || frameBytesOverride <= 0) return null
        val frames = streamBytes.size / frameBytesOverride
        if (frames <= 0) return null
        val out = ByteArray(frames * pcmBytesPerFrame)
        var inOff = 0
        var outOff = 0
        for (i in 0 until frames) {
            val r = nativeDecodeFrame(handle, streamBytes, inOff, frameBytesOverride, out, outOff)
            if (r < 0) {
                lastError = "lc3_decode failed: frame#$i ($frameBytesOverride B)"
                return null
            }
            // r == 0 success, r == 1 PLC (still produces valid PCM)
            inOff += frameBytesOverride
            outOff += pcmBytesPerFrame
        }
        return out
    }

    override fun close() {
        if (handle != 0L) {
            nativeDestroy(handle)
            handle = 0L
        }
    }

    companion object {
        init {
            System.loadLibrary("even_lc3")
        }

        @JvmStatic private external fun nativeCreate(dtUs: Int, srHz: Int, channels: Int): Long
        @JvmStatic private external fun nativeDecodeFrame(
            handle: Long, input: ByteArray, inOff: Int, frameBytes: Int,
            output: ByteArray, outOff: Int
        ): Int
        @JvmStatic private external fun nativeDestroy(handle: Long)
        @JvmStatic private external fun nativeFrameSamples(dtUs: Int, srHz: Int): Int
    }
}

/** G2 mic notification framing helpers (extracted from `BleG2CmdTransportPrivateExt._handleStreamResponse`). */
object G2MicCodec {
    const val LC3_STREAM_BYTES = 200
    const val LC3_FRAME_BYTES = 40
    const val FRAMES_PER_PACKET = 5
    const val PCM_BYTES_PER_FRAME = 320
    const val PCM_BYTES_PER_PACKET = FRAMES_PER_PACKET * PCM_BYTES_PER_FRAME

    data class Packet(
        val stream: ByteArray,
        val trailing: ByteArray,
        val raw: ByteArray
    )

    /**
     * 2.5.0 official handler accepts 204-byte and 205-byte notifications:
     *   [0..199]  LC3 stream (5 x 40-byte frames)
     *   [200..]   4 or 5 metadata bytes (sequence/timestamp; not used by decoder)
     */
    fun parse(data: ByteArray): Packet? {
        if (data.size < LC3_STREAM_BYTES) return null
        return Packet(
            stream = data.copyOfRange(0, LC3_STREAM_BYTES),
            trailing = if (data.size > LC3_STREAM_BYTES) data.copyOfRange(LC3_STREAM_BYTES, data.size) else ByteArray(0),
            raw = data
        )
    }

    fun isOfficialLength(size: Int): Boolean = size == 204 || size == 205
}
