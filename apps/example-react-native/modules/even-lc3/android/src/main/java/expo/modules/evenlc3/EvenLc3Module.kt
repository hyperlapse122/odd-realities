package expo.modules.evenlc3

import android.util.Base64
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlin.math.floor

private const val MAX_HANDLE = 0xFFFFFFFFL

private fun failureMap(failure: Lc3Failure): Map<String, Any?> = mapOf(
  "ok" to false,
  "code" to failure.code.wire,
  "message" to failure.message
)

private fun handleFromJs(value: Double): Long? {
  if (!value.isFinite() || value <= 0.0 || value > MAX_HANDLE.toDouble()) return null
  if (value != floor(value)) return null
  return value.toLong()
}

private fun encodeResult(result: Lc3Result<Unit>): Map<String, Any?> = when (result) {
  is Lc3Result.Ok -> mapOf("ok" to true)
  is Lc3Result.Err -> failureMap(result.failure)
}

private fun decodeResult(result: Lc3Result<Lc3DecodedPacket>): Map<String, Any?> =
  when (result) {
    is Lc3Result.Err -> failureMap(result.failure)
    is Lc3Result.Ok -> {
      val value = result.value
      mapOf(
        "ok" to true,
        "pcmBase64" to Base64.encodeToString(value.pcm, Base64.NO_WRAP),
        "pcmBytes" to value.pcmBytes,
        "frames" to value.frames,
        "okFrames" to value.okFrames,
        "plcFrames" to value.plcFrames,
        "frameStatus" to value.frameStatus.map { it.wire },
        "rawBase64" to Base64.encodeToString(value.raw, Base64.NO_WRAP),
        "rawBytes" to value.rawBytes,
        "streamBase64" to Base64.encodeToString(value.stream, Base64.NO_WRAP),
        "streamBytes" to value.streamBytes,
        "metadataBase64" to Base64.encodeToString(value.metadata, Base64.NO_WRAP),
        "metadataBytes" to value.metadataBytes
      )
    }
  }

class EvenLc3Module : Module() {
  private val lock = Any()
  private val handles = mutableSetOf<Long>()

  override fun definition() = ModuleDefinition {
    Name("EvenLc3")

    AsyncFunction("open") { dtUs: Int, srHz: Int, channels: Int, frameBytes: Int ->
      when (val result = EvenLc3Core.open(dtUs, srHz, channels, frameBytes)) {
        is Lc3Result.Ok -> {
          synchronized(lock) { handles.add(result.value) }
          mapOf("ok" to true, "handle" to result.value.toDouble())
        }
        is Lc3Result.Err -> failureMap(result.failure)
      }
    }

    AsyncFunction("reset") { handle: Double ->
      val parsed = handleFromJs(handle)
        ?: return@AsyncFunction failureMap(
          Lc3Failure(Lc3ErrorCode.INVALID_HANDLE, "invalid_handle")
        )
      encodeResult(EvenLc3Core.reset(parsed))
    }

    AsyncFunction("decodePacket") { handle: Double, packetBase64: String ->
      val parsed = handleFromJs(handle)
        ?: return@AsyncFunction failureMap(
          Lc3Failure(Lc3ErrorCode.INVALID_HANDLE, "invalid_handle")
        )
      val packet = try {
        Base64.decode(packetBase64, Base64.DEFAULT)
      } catch (_: IllegalArgumentException) {
        return@AsyncFunction failureMap(
          Lc3Failure(Lc3ErrorCode.INVALID_BASE64, "invalid_base64")
        )
      }
      if (Base64.encodeToString(packet, Base64.NO_WRAP) != packetBase64) {
        return@AsyncFunction failureMap(
          Lc3Failure(Lc3ErrorCode.INVALID_BASE64, "invalid_base64")
        )
      }
      decodeResult(EvenLc3Core.decodePacket(parsed, packet))
    }

    AsyncFunction("close") { handle: Double ->
      val parsed = handleFromJs(handle)
        ?: return@AsyncFunction failureMap(
          Lc3Failure(Lc3ErrorCode.INVALID_HANDLE, "invalid_handle")
        )
      val result = EvenLc3Core.close(parsed)
      if (result is Lc3Result.Ok) {
        synchronized(lock) { handles.remove(parsed) }
      }
      encodeResult(result)
    }

    OnDestroy {
      val remaining = synchronized(lock) {
        val copy = handles.toList()
        handles.clear()
        copy
      }
      for (handle in remaining) {
        EvenLc3Core.close(handle)
      }
    }
  }
}
