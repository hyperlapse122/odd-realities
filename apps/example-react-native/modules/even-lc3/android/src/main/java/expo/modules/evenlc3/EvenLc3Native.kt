package expo.modules.evenlc3

internal class EvenLc3Native private constructor() {
  companion object {
    init {
      System.loadLibrary("even_lc3")
    }

    @JvmStatic
    external fun nativeOpen(dtUs: Int, srHz: Int, channels: Int, frameBytes: Int): Long

    @JvmStatic
    external fun nativeReset(handle: Long): Int

    @JvmStatic
    external fun nativeClose(handle: Long): Int

    @JvmStatic
    external fun nativeDecodePacket(
      handle: Long,
      packet: ByteArray,
      pcmOut: ByteArray,
      rawOut: ByteArray,
      streamOut: ByteArray,
      metadataOut: ByteArray,
      statsOut: IntArray
    ): Int
  }
}
