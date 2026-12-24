package expo.modules.evenlc3

enum class Lc3ErrorCode(val wire: String) {
  INVALID_HANDLE("invalid_handle"),
  CLOSED_HANDLE("closed_handle"),
  INVALID_CONFIG("invalid_config"),
  INVALID_LENGTH("invalid_length"),
  INVALID_ARGUMENT("invalid_argument"),
  INVALID_BASE64("invalid_base64"),
  DECODE_FAILED("decode_failed"),
  HANDLE_LIMIT("handle_limit"),
  OUT_OF_MEMORY("out_of_memory"),
  NATIVE_ERROR("native_error")
}

data class Lc3Failure(val code: Lc3ErrorCode, val message: String)

sealed interface Lc3Result<out T> {
  data class Ok<T>(val value: T) : Lc3Result<T>
  data class Err(val failure: Lc3Failure) : Lc3Result<Nothing>
}

enum class Lc3FrameStatus(val wire: String) {
  OK("ok"),
  PLC("plc"),
  ERROR("error")
}

data class Lc3DecodedPacket(
  val pcm: ByteArray,
  val raw: ByteArray,
  val stream: ByteArray,
  val metadata: ByteArray,
  val frameStatus: List<Lc3FrameStatus>,
  val frames: Int,
  val okFrames: Int,
  val plcFrames: Int,
  val errorFrames: Int,
  val pcmBytes: Int,
  val rawBytes: Int,
  val streamBytes: Int,
  val metadataBytes: Int
)

object EvenLc3Core {
  const val DT_US = 10_000
  const val SR_HZ = 16_000
  const val CHANNELS = 1
  const val FRAME_BYTES = 40
  const val STREAM_BYTES = 200
  const val FRAMES_PER_PACKET = 5
  const val PCM_BYTES_PER_PACKET = 1_600
  const val MAX_PACKET_BYTES = 205
  const val MAX_HANDLES = 16

  private val acceptedLengths = setOf(200, 204, 205)
  private const val STATS_LEN = 13

  private fun failure(code: Lc3ErrorCode, message: String): Lc3Result.Err =
    Lc3Result.Err(Lc3Failure(code, message))

  private fun errorCode(value: Int): Lc3ErrorCode = when (value) {
    1 -> Lc3ErrorCode.INVALID_HANDLE
    2 -> Lc3ErrorCode.CLOSED_HANDLE
    3 -> Lc3ErrorCode.INVALID_CONFIG
    4 -> Lc3ErrorCode.INVALID_LENGTH
    5 -> Lc3ErrorCode.INVALID_ARGUMENT
    6 -> Lc3ErrorCode.DECODE_FAILED
    7 -> Lc3ErrorCode.HANDLE_LIMIT
    8 -> Lc3ErrorCode.OUT_OF_MEMORY
    else -> Lc3ErrorCode.NATIVE_ERROR
  }

  private fun fromOpenError(code: Int): Lc3Result<Long> {
    val mapped = errorCode(code)
    return failure(mapped, mapped.wire)
  }

  private fun <T> fromError(code: Int): Lc3Result<T> {
    val mapped = errorCode(code)
    return failure(mapped, mapped.wire)
  }

  private fun <T> failFromNative(error: Throwable): Lc3Result<T> =
    failure(Lc3ErrorCode.NATIVE_ERROR, error.message ?: "native_error")

  fun open(
    dtUs: Int = DT_US,
    srHz: Int = SR_HZ,
    channels: Int = CHANNELS,
    frameBytes: Int = FRAME_BYTES
  ): Lc3Result<Long> {
    if (dtUs != DT_US || srHz != SR_HZ || channels != CHANNELS || frameBytes != FRAME_BYTES) {
      return failure(Lc3ErrorCode.INVALID_CONFIG, "invalid_config")
    }
    return try {
      val handle = EvenLc3Native.nativeOpen(dtUs, srHz, channels, frameBytes)
      if (handle > 0) {
        Lc3Result.Ok(handle)
      } else {
        fromOpenError((-handle).toInt())
      }
    } catch (error: Throwable) {
      failFromNative(error)
    }
  }

  fun reset(handle: Long): Lc3Result<Unit> {
    if (handle <= 0 || handle > 0xFFFFFFFFL) {
      return failure(Lc3ErrorCode.INVALID_HANDLE, "invalid_handle")
    }
    return try {
      val result = EvenLc3Native.nativeReset(handle)
      if (result == 0) Lc3Result.Ok(Unit) else fromError(result)
    } catch (error: Throwable) {
      failFromNative(error)
    }
  }

  fun close(handle: Long): Lc3Result<Unit> {
    if (handle <= 0 || handle > 0xFFFFFFFFL) {
      return failure(Lc3ErrorCode.INVALID_HANDLE, "invalid_handle")
    }
    return try {
      val result = EvenLc3Native.nativeClose(handle)
      if (result == 0) Lc3Result.Ok(Unit) else fromError(result)
    } catch (error: Throwable) {
      failFromNative(error)
    }
  }

  fun decodePacket(handle: Long, packet: ByteArray): Lc3Result<Lc3DecodedPacket> {
    if (handle <= 0 || handle > 0xFFFFFFFFL) {
      return failure(Lc3ErrorCode.INVALID_HANDLE, "invalid_handle")
    }
    if (packet.size !in acceptedLengths) {
      return failure(Lc3ErrorCode.INVALID_LENGTH, "invalid_length")
    }
    val pcmOut = ByteArray(PCM_BYTES_PER_PACKET)
    val rawOut = ByteArray(MAX_PACKET_BYTES)
    val streamOut = ByteArray(STREAM_BYTES)
    val metadataOut = ByteArray(5)
    val stats = IntArray(STATS_LEN)
    return try {
      val result = EvenLc3Native.nativeDecodePacket(
        handle, packet, pcmOut, rawOut, streamOut, metadataOut, stats
      )
      if (result != 0) return fromError(result)
      if (stats[7] !in 0..PCM_BYTES_PER_PACKET ||
        stats[4] !in 0..packet.size ||
        stats[5] !in 0..STREAM_BYTES ||
        stats[6] !in 0..5 ||
        stats[0] != FRAMES_PER_PACKET ||
        stats[1] + stats[2] + stats[3] != FRAMES_PER_PACKET
      ) {
        return failure(Lc3ErrorCode.NATIVE_ERROR, "native_error")
      }
      val statuses = List(FRAMES_PER_PACKET) { index ->
        when (stats[8 + index]) {
          0 -> Lc3FrameStatus.OK
          1 -> Lc3FrameStatus.PLC
          else -> Lc3FrameStatus.ERROR
        }
      }
      val decoded = Lc3DecodedPacket(
        pcm = pcmOut.copyOfRange(0, stats[7]),
        raw = rawOut.copyOfRange(0, stats[4]),
        stream = streamOut.copyOfRange(0, stats[5]),
        metadata = metadataOut.copyOfRange(0, stats[6]),
        frameStatus = statuses,
        frames = stats[0],
        okFrames = stats[1],
        plcFrames = stats[2],
        errorFrames = stats[3],
        pcmBytes = stats[7],
        rawBytes = stats[4],
        streamBytes = stats[5],
        metadataBytes = stats[6]
      )
      Lc3Result.Ok(decoded)
    } catch (error: Throwable) {
      failFromNative(error)
    }
  }
}
