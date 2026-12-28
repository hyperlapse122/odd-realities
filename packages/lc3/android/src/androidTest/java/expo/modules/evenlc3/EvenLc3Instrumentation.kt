package expo.modules.evenlc3

import android.app.Activity
import android.app.Instrumentation
import android.os.Bundle
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean

class EvenLc3Instrumentation : Instrumentation() {
  private var instrumentationArgs: Bundle? = null

  override fun onCreate(arguments: Bundle?) {
    instrumentationArgs = arguments
    super.onCreate(arguments)
    start()
  }

  override fun onStart() {
    super.onStart()
    val result = Bundle()
    try {
      val summary = runProbe(instrumentationArgs ?: Bundle())
      result.putString("lc3Json", summary.toString())
      finish(Activity.RESULT_OK, result)
    } catch (error: Throwable) {
      result.putString("lc3Error", error.toString())
      finish(Activity.RESULT_CANCELED, result)
    }
  }

  private fun runProbe(args: Bundle): JSONObject {
    val packet204 = parseHex(args.getString("packet204Hex") ?: error("missing packet204Hex"))
    val packet205 = parseHex(args.getString("packet205Hex") ?: error("missing packet205Hex"))
    val plcPacket = parseHex(args.getString("plcHex") ?: error("missing plcHex"))

    val openResult = EvenLc3Core.open()
    if (openResult is Lc3Result.Err) error("open failed: ${openResult.failure}")
    val handle = (openResult as Lc3Result.Ok).value

    val res204 = EvenLc3Core.decodePacket(handle, packet204)
    var hash204 = ""
    if (res204 is Lc3Result.Ok) hash204 = sha256Hex(res204.value.pcm)

    check(EvenLc3Core.reset(handle) is Lc3Result.Ok)
    val res205 = EvenLc3Core.decodePacket(handle, packet205)

    check(EvenLc3Core.reset(handle) is Lc3Result.Ok)
    val invalidZero = errorName(EvenLc3Core.decodePacket(handle, ByteArray(0)))
    val invalid199 = errorName(EvenLc3Core.decodePacket(handle, packet204.copyOfRange(0, 199)))
    val invalid203 = errorName(EvenLc3Core.decodePacket(handle, packet204.copyOfRange(0, 203)))
    val invalid206 = errorName(EvenLc3Core.decodePacket(handle, packet204 + byteArrayOf(0, 0)))
    val invalid1000Raw = EvenLc3Native.nativeDecodePacket(
      handle,
      ByteArray(1000),
      ByteArray(1600),
      ByteArray(205),
      ByteArray(200),
      ByteArray(5),
      IntArray(13)
    )
    val invalid1000 = when (invalid1000Raw) {
      4 -> "invalid_length"
      else -> "unexpected_$invalid1000Raw"
    }
    var decodeAfterInvalidSame = false
    val afterInvalid = EvenLc3Core.decodePacket(handle, packet204)
    if (afterInvalid is Lc3Result.Ok) {
      decodeAfterInvalidSame = sha256Hex(afterInvalid.value.pcm) == hash204
    }

    var resetSameHandle = false
    var resetSamePcm = false
    var resetSameMetrics = false
    if (EvenLc3Core.reset(handle) is Lc3Result.Ok) {
      val decoded = EvenLc3Core.decodePacket(handle, packet204)
      val baseline = res204
      if (decoded is Lc3Result.Ok && baseline is Lc3Result.Ok) {
        resetSameHandle = true
        resetSamePcm = sha256Hex(decoded.value.pcm) == hash204
        resetSameMetrics = decoded.value.frames == baseline.value.frames &&
          decoded.value.okFrames == baseline.value.okFrames &&
          decoded.value.plcFrames == baseline.value.plcFrames &&
          decoded.value.errorFrames == baseline.value.errorFrames &&
          decoded.value.pcmBytes == baseline.value.pcmBytes &&
          decoded.value.rawBytes == baseline.value.rawBytes &&
          decoded.value.streamBytes == baseline.value.streamBytes &&
          decoded.value.metadataBytes == baseline.value.metadataBytes
      }
    }

    check(EvenLc3Core.reset(handle) is Lc3Result.Ok)
    val resPlc = EvenLc3Core.decodePacket(handle, plcPacket)
    var validAfterPlcOk = false
    var validAfterPlcSame = false
    if (resPlc is Lc3Result.Ok) {
      val next = EvenLc3Core.decodePacket(handle, packet204)
      if (next is Lc3Result.Ok) {
        validAfterPlcOk = next.value.frames == 5 && next.value.pcmBytes == 1600
        validAfterPlcSame = sha256Hex(next.value.pcm) == hash204
      }
    }
    var resetAfterPlcSame = false
    if (EvenLc3Core.reset(handle) is Lc3Result.Ok) {
      val next = EvenLc3Core.decodePacket(handle, packet204)
      if (next is Lc3Result.Ok) resetAfterPlcSame = sha256Hex(next.value.pcm) == hash204
    }

    check(EvenLc3Core.close(handle) is Lc3Result.Ok)
    val closedDecodeAfter = errorName(EvenLc3Core.decodePacket(handle, packet204))
    val closedReset = errorName(EvenLc3Core.reset(handle))
    val closedClose = errorName(EvenLc3Core.close(handle))
    val malformedZero = errorName(EvenLc3Core.decodePacket(0, packet204))
    val malformedLarge = errorName(EvenLc3Core.decodePacket(0xFFFFFFFFL, packet204))

    var reopenNewHandle = false
    var oldAfterReopen = "none"
    val secondOpen = EvenLc3Core.open()
    if (secondOpen is Lc3Result.Ok) {
      reopenNewHandle = secondOpen.value != handle
      oldAfterReopen = errorName(EvenLc3Core.decodePacket(handle, packet204))
      EvenLc3Core.close(secondOpen.value)
    }

    val openedHandles = mutableListOf<Long>()
    var handleLimitError = "none"
    for (index in 0..EvenLc3Core.MAX_HANDLES) {
      when (val opened = EvenLc3Core.open()) {
        is Lc3Result.Ok -> if (openedHandles.size < EvenLc3Core.MAX_HANDLES) {
          openedHandles.add(opened.value)
        }
        is Lc3Result.Err -> {
          handleLimitError = opened.failure.code.wire
          break
        }
      }
    }
    for (openedHandle in openedHandles) EvenLc3Core.close(openedHandle)

    var concurrentSame = false
    val concurrentOpen = EvenLc3Core.open()
    if (concurrentOpen is Lc3Result.Ok) {
      concurrentSame = concurrentSameHandle(concurrentOpen.value, packet204, hash204)
      EvenLc3Core.close(concurrentOpen.value)
    }
    val concurrentDistinct = concurrentDistinctHandles(packet204, hash204)

    val output = JSONObject()
    args.getString("speechHex")?.let { hex ->
      require(hex.isNotEmpty() && hex.length % 410 == 0)
      val speechHandle = (EvenLc3Core.open() as Lc3Result.Ok).value
      try {
        val digest = MessageDigest.getInstance("SHA-256")
        for (packet in hex.chunked(410)) {
          val decoded = EvenLc3Core.decodePacket(speechHandle, parseHex(packet))
          check(decoded is Lc3Result.Ok)
          digest.update(decoded.value.pcm)
        }
        output.put("speechSha256", digest.digest().joinToString("") { "%02x".format(it) })
      } finally {
        EvenLc3Core.close(speechHandle)
      }
    }
    output.put("platform", "android-emulator")
    output.put("valid204", decodeCase(res204, packet204))
    output.put("valid205", decodeCase(res205, packet205))
    output.put("plc", decodeCase(resPlc, plcPacket))
    val checks = JSONObject()
    checks.put("resetSameHandle", resetSameHandle)
    checks.put("resetSamePcm", resetSamePcm)
    checks.put("resetSameMetrics", resetSameMetrics)
    checks.put("decodeAfterInvalidLengthSamePcm", decodeAfterInvalidSame)
    checks.put("validAfterPlcOk", validAfterPlcOk)
    checks.put("validAfterPlcSamePcm", validAfterPlcSame)
    checks.put("resetAfterPlcSamePcm", resetAfterPlcSame)
    checks.put("closedDecode", closedDecodeAfter)
    checks.put("closedReset", closedReset)
    checks.put("closedClose", closedClose)
    checks.put("malformedHandleZero", malformedZero)
    checks.put("malformedHandleLarge", malformedLarge)
    checks.put("reopenNewHandle", reopenNewHandle)
    checks.put("oldHandleAfterReopen", oldAfterReopen)
    checks.put(
      "invalidConfig",
      JSONObject()
        .put("dt", openErrorName(7500, 16000, 1, 40))
        .put("sr", openErrorName(10000, 8000, 1, 40))
        .put("channels", openErrorName(10000, 16000, 2, 40))
        .put("frameBytes", openErrorName(10000, 16000, 1, 39))
    )
    checks.put(
      "invalidLength",
      JSONObject()
        .put("zero", invalidZero)
        .put("199", invalid199)
        .put("203", invalid203)
        .put("206", invalid206)
        .put("1000", invalid1000)
    )
    checks.put(
      "handleLimit",
      JSONObject().put("opened", openedHandles.size).put("error", handleLimitError)
    )
    checks.put("concurrentSameHandleSamePcm", concurrentSame)
    checks.put("concurrentDistinctHandlesSamePcm", concurrentDistinct)
    output.put("checks", checks)
    return output
  }

  private fun decodeCase(result: Lc3Result<Lc3DecodedPacket>, packet: ByteArray): JSONObject {
    if (result is Lc3Result.Err) {
      return JSONObject().put("ok", false).put("code", result.failure.code.wire)
    }
    val decoded = (result as Lc3Result.Ok).value
    return JSONObject()
      .put("ok", true)
      .put("pcmSha256", sha256Hex(decoded.pcm))
      .put("pcmBytes", decoded.pcmBytes)
      .put("frames", decoded.frames)
      .put("okFrames", decoded.okFrames)
      .put("plcFrames", decoded.plcFrames)
      .put("errorFrames", decoded.errorFrames)
      .put("frameStatus", JSONArray(decoded.frameStatus.map { it.wire }))
      .put("rawBytes", decoded.rawBytes)
      .put("streamBytes", decoded.streamBytes)
      .put("metadataBytes", decoded.metadataBytes)
      .put("boundariesExact", boundariesExact(packet, decoded))
  }

  private fun openErrorName(dt: Int, sr: Int, channels: Int, frameBytes: Int): String {
    return when (val result = EvenLc3Core.open(dt, sr, channels, frameBytes)) {
      is Lc3Result.Err -> result.failure.code.wire
      is Lc3Result.Ok -> {
        EvenLc3Core.close(result.value)
        "ok"
      }
    }
  }

  private fun errorName(result: Lc3Result<*>): String =
    if (result is Lc3Result.Err) result.failure.code.wire else "ok"

  private fun boundariesExact(packet: ByteArray, decoded: Lc3DecodedPacket): Boolean {
    if (decoded.rawBytes != packet.size || decoded.streamBytes != 200 ||
      decoded.metadataBytes != packet.size - 200
    ) {
      return false
    }
    if (!decoded.raw.contentEquals(packet)) return false
    if (!decoded.stream.contentEquals(packet.copyOfRange(0, 200))) return false
    if (decoded.metadataBytes > 0 &&
      !decoded.metadata.contentEquals(packet.copyOfRange(200, packet.size))
    ) {
      return false
    }
    return true
  }

  private fun sha256Hex(bytes: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

  private fun parseHex(hex: String): ByteArray {
    require(hex.isNotEmpty() && hex.length % 2 == 0 && hex.length / 2 <= 205) { "invalid hex" }
    return ByteArray(hex.length / 2) { index ->
      hex.substring(index * 2, index * 2 + 2).toInt(16).toByte()
    }
  }

  private fun concurrentSameHandle(handle: Long, packet: ByteArray, expected: String): Boolean {
    val ok = AtomicBoolean(true)
    val threads = List(4) {
      Thread {
        var localOk = true
        repeat(25) {
          val result = EvenLc3Core.decodePacket(handle, packet)
          if (result !is Lc3Result.Ok || result.value.frames != 5 || result.value.pcmBytes != 1600) {
            localOk = false
          }
          if (!localOk) return@Thread
        }
        if (!localOk) ok.set(false)
      }
    }
    threads.forEach { it.start() }
    threads.forEach { it.join() }
    if (!ok.get()) return false
    if (EvenLc3Core.reset(handle) !is Lc3Result.Ok) return false
    val decoded = EvenLc3Core.decodePacket(handle, packet)
    return decoded is Lc3Result.Ok && sha256Hex(decoded.value.pcm) == expected
  }

  private fun concurrentDistinctHandles(packet: ByteArray, expected: String): Boolean {
    val ok = AtomicBoolean(true)
    val threads = List(4) {
      Thread {
        val opened = EvenLc3Core.open()
        if (opened !is Lc3Result.Ok) {
          ok.set(false)
          return@Thread
        }
        val handle = opened.value
        var localOk = true
        repeat(25) {
          if (EvenLc3Core.reset(handle) !is Lc3Result.Ok) {
            localOk = false
          } else {
            val result = EvenLc3Core.decodePacket(handle, packet)
            if (result !is Lc3Result.Ok || sha256Hex(result.value.pcm) != expected) {
              localOk = false
            }
          }
          if (!localOk) return@Thread
        }
        EvenLc3Core.close(handle)
        if (!localOk) ok.set(false)
      }
    }
    threads.forEach { it.start() }
    threads.forEach { it.join() }
    return ok.get()
  }
}
