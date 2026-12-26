import Foundation

enum Lc3ErrorCode: String {
  case invalidHandle = "invalid_handle"
  case closedHandle = "closed_handle"
  case invalidConfig = "invalid_config"
  case invalidLength = "invalid_length"
  case invalidArgument = "invalid_argument"
  case invalidBase64 = "invalid_base64"
  case decodeFailed = "decode_failed"
  case handleLimit = "handle_limit"
  case outOfMemory = "out_of_memory"
  case nativeError = "native_error"
}

struct Lc3Failure: Error {
  let code: Lc3ErrorCode
  let message: String
}

enum Lc3Result<T> {
  case success(T)
  case failure(Lc3Failure)
}

enum Lc3FrameStatus: String {
  case ok
  case plc
  case error
}

struct Lc3DecodedPacket {
  let pcm: Data
  let raw: Data
  let stream: Data
  let metadata: Data
  let frameStatus: [Lc3FrameStatus]
  let frames: Int
  let okFrames: Int
  let plcFrames: Int
  let errorFrames: Int
  let pcmBytes: Int
  let rawBytes: Int
  let streamBytes: Int
  let metadataBytes: Int
}

final class EvenLc3Core {
  static let dtUs = 10_000
  static let srHz = 16_000
  static let channels = 1
  static let frameBytes = 40
  static let streamBytes = 200
  static let framesPerPacket = 5
  static let pcmBytesPerPacket = 1_600
  static let maxPacketBytes = 205
  static let maxHandles = 16

  private static let acceptedLengths: Set<Int> = [200, 204, 205]

  private static func failure<T>(_ code: Lc3ErrorCode, _ message: String) -> Lc3Result<T> {
    return .failure(Lc3Failure(code: code, message: message))
  }

  private static func errorFailure(_ raw: Int32) -> Lc3Failure {
    let name = String(cString: even_lc3_error_name(raw))
    let code = Lc3ErrorCode(rawValue: name) ?? .nativeError
    return Lc3Failure(code: code, message: name)
  }

  private static func validatePacketLength(_ length: Int) -> Lc3Failure? {
    if !acceptedLengths.contains(length) {
      return Lc3Failure(code: .invalidLength, message: "invalid_length")
    }
    return nil
  }

  static func open(
    dtUs: Int = EvenLc3Core.dtUs,
    srHz: Int = EvenLc3Core.srHz,
    channels: Int = EvenLc3Core.channels,
    frameBytes: Int = EvenLc3Core.frameBytes
  ) -> Lc3Result<UInt32> {
    if dtUs != EvenLc3Core.dtUs || srHz != EvenLc3Core.srHz ||
      channels != EvenLc3Core.channels || frameBytes != EvenLc3Core.frameBytes {
      return failure(.invalidConfig, "invalid_config")
    }
    var config = even_lc3_config_t(
      dt_us: Int32(dtUs),
      sr_hz: Int32(srHz),
      channels: Int32(channels),
      frame_bytes: Int32(frameBytes)
    )
    var handle: UInt32 = 0
    let error = even_lc3_open(&config, &handle)
    if error != 0 {
      let mapped = errorFailure(error)
      return .failure(mapped)
    }
    return .success(handle)
  }

  static func reset(handle: UInt32) -> Lc3Result<Void> {
    let error = even_lc3_reset(handle)
    if error != 0 {
      return .failure(errorFailure(error))
    }
    return .success(())
  }

  static func close(handle: UInt32) -> Lc3Result<Void> {
    let error = even_lc3_close(handle)
    if error != 0 {
      return .failure(errorFailure(error))
    }
    return .success(())
  }

  static func decodePacket(handle: UInt32, packet: Data) -> Lc3Result<Lc3DecodedPacket> {
    if let invalid = validatePacketLength(packet.count) {
      return .failure(invalid)
    }
    var result = even_lc3_decode_result_t()
    let error = packet.withUnsafeBytes { buffer -> Int32 in
      let bytes = buffer.bindMemory(to: UInt8.self).baseAddress
      return even_lc3_decode_packet(handle, bytes, packet.count, &result)
    }
    if error != 0 {
      return .failure(errorFailure(error))
    }
    let frames = Int(result.frames)
    let okFrames = Int(result.ok_frames)
    let plcFrames = Int(result.plc_frames)
    let errorFrames = Int(result.error_frames)
    let pcmBytes = Int(result.pcm_bytes)
    let rawBytes = Int(result.raw_bytes)
    let streamBytes = Int(result.stream_bytes)
    let metadataBytes = Int(result.metadata_bytes)
    if frames != framesPerPacket ||
      okFrames + plcFrames + errorFrames != framesPerPacket ||
      pcmBytes < 0 || pcmBytes > pcmBytesPerPacket ||
      rawBytes < 0 || rawBytes > packet.count ||
      streamBytes < 0 || streamBytes > EvenLc3Core.streamBytes ||
      metadataBytes < 0 || metadataBytes > 5 {
      return failure(.nativeError, "native_error")
    }
    let statusBytes: [UInt8] = withUnsafeBytes(of: &result.frame_status) { Array($0) }
    let statuses = statusBytes.prefix(framesPerPacket).map { value -> Lc3FrameStatus in
      switch value {
      case 0:
        return .ok
      case 1:
        return .plc
      default:
        return .error
      }
    }
    let pcm = withUnsafeBytes(of: &result.pcm) { Data($0.prefix(pcmBytes)) }
    let raw = withUnsafeBytes(of: &result.raw) { Data($0.prefix(rawBytes)) }
    let stream = withUnsafeBytes(of: &result.stream) { Data($0.prefix(streamBytes)) }
    let metadata = withUnsafeBytes(of: &result.metadata) { Data($0.prefix(metadataBytes)) }
    return .success(Lc3DecodedPacket(
      pcm: pcm,
      raw: raw,
      stream: stream,
      metadata: metadata,
      frameStatus: statuses,
      frames: frames,
      okFrames: okFrames,
      plcFrames: plcFrames,
      errorFrames: errorFrames,
      pcmBytes: pcmBytes,
      rawBytes: rawBytes,
      streamBytes: streamBytes,
      metadataBytes: metadataBytes
    ))
  }
}
