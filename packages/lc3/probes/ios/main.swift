import CryptoKit
import Foundation

func hexValue(_ character: Character) -> UInt8? {
  guard let scalar = character.unicodeScalars.first, scalar.value < 128 else { return nil }
  let value = scalar.value
  if value >= 48 && value <= 57 { return UInt8(value - 48) }
  if value >= 97 && value <= 102 { return UInt8(value - 87) }
  if value >= 65 && value <= 70 { return UInt8(value - 55) }
  return nil
}

func parseHex(_ hex: String) -> Data? {
  let chars = Array(hex)
  if chars.isEmpty || chars.count % 2 != 0 || chars.count / 2 > 205 { return nil }
  var bytes = [UInt8]()
  bytes.reserveCapacity(chars.count / 2)
  var index = 0
  while index < chars.count {
    guard let high = hexValue(chars[index]),
          let low = hexValue(chars[index + 1]) else { return nil }
    bytes.append((high << 4) | low)
    index += 2
  }
  return Data(bytes)
}

func sha256Hex(_ data: Data) -> String {
  return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}

func errorName(_ result: Lc3Result<Lc3DecodedPacket>) -> String {
  if case .failure(let failure) = result {
    return failure.code.rawValue
  }
  return "ok"
}

func errorName(_ result: Lc3Result<Void>) -> String {
  if case .failure(let failure) = result {
    return failure.code.rawValue
  }
  return "ok"
}

func errorName(_ result: Lc3Result<UInt32>) -> String {
  if case .failure(let failure) = result {
    return failure.code.rawValue
  }
  return "ok"
}

func boundariesExact(_ packet: Data, _ decoded: Lc3DecodedPacket) -> Bool {
  let stream = packet.prefix(200)
  let metadata = packet.dropFirst(200)
  return decoded.raw == packet &&
    decoded.stream == Data(stream) &&
    decoded.metadata == Data(metadata) &&
    decoded.rawBytes == packet.count &&
    decoded.streamBytes == 200 &&
    decoded.metadataBytes == metadata.count
}

func decodeCaseJSON(_ name: String, _ result: Lc3Result<Lc3DecodedPacket>, _ packet: Data) -> String {
  switch result {
  case .failure(let failure):
    return "\"\(name)\":{\"ok\":false,\"code\":\"\(failure.code.rawValue)\"}"
  case .success(let decoded):
    let statuses = decoded.frameStatus.map { "\"\($0.rawValue)\"" }.joined(separator: ",")
    return "\"\(name)\":{\"ok\":true,\"pcmSha256\":\"\(sha256Hex(decoded.pcm))\",\"pcmBytes\":\(decoded.pcmBytes),\"frames\":\(decoded.frames),\"okFrames\":\(decoded.okFrames),\"plcFrames\":\(decoded.plcFrames),\"errorFrames\":\(decoded.errorFrames),\"frameStatus\":[\(statuses)],\"rawBytes\":\(decoded.rawBytes),\"streamBytes\":\(decoded.streamBytes),\"metadataBytes\":\(decoded.metadataBytes),\"boundariesExact\":\(boundariesExact(packet, decoded) ? "true" : "false")}"
  }
}

func openErrorName(dt: Int, sr: Int, channels: Int, frameBytes: Int) -> String {
  let result = EvenLc3Core.open(dtUs: dt, srHz: sr, channels: channels, frameBytes: frameBytes)
  switch result {
  case .failure(let failure):
    return failure.code.rawValue
  case .success(let handle):
    _ = EvenLc3Core.close(handle: handle)
    return "ok"
  }
}

func succeed(_ result: Lc3Result<Void>) -> Bool {
  if case .success = result { return true }
  return false
}

func concurrentSameHandle(
  handle: UInt32, packet: Data, expected: String
) -> Bool {
  let lock = NSLock()
  var ok = true
  let group = DispatchGroup()
  let queue = DispatchQueue.global(qos: .userInitiated)
  for _ in 0..<4 {
    group.enter()
    queue.async {
      var localOk = true
      for _ in 0..<25 {
        let result = EvenLc3Core.decodePacket(handle: handle, packet: packet)
        switch result {
        case .failure:
          localOk = false
        case .success(let decoded):
          if decoded.frames != 5 || decoded.pcmBytes != 1600 {
            localOk = false
          }
        }
        if !localOk { break }
      }
      lock.lock()
      if !localOk { ok = false }
      lock.unlock()
      group.leave()
    }
  }
  group.wait()
  if !ok { return false }
  if !succeed(EvenLc3Core.reset(handle: handle)) { return false }
  switch EvenLc3Core.decodePacket(handle: handle, packet: packet) {
  case .failure:
    return false
  case .success(let decoded):
    return sha256Hex(decoded.pcm) == expected
  }
}

func concurrentDistinctHandles(packet: Data, expected: String) -> Bool {
  let lock = NSLock()
  var ok = true
  let group = DispatchGroup()
  let queue = DispatchQueue.global(qos: .userInitiated)
  for _ in 0..<4 {
    group.enter()
    queue.async {
      var localOk = true
      guard case .success(let handle) = EvenLc3Core.open() else {
        lock.lock()
        ok = false
        lock.unlock()
        group.leave()
        return
      }
      for _ in 0..<25 {
        guard succeed(EvenLc3Core.reset(handle: handle)) else {
          localOk = false
          break
        }
        switch EvenLc3Core.decodePacket(handle: handle, packet: packet) {
        case .failure:
          localOk = false
        case .success(let decoded):
          if sha256Hex(decoded.pcm) != expected {
            localOk = false
          }
        }
        if !localOk { break }
      }
      _ = EvenLc3Core.close(handle: handle)
      lock.lock()
      if !localOk { ok = false }
      lock.unlock()
      group.leave()
    }
  }
  group.wait()
  return ok
}

guard (4...5).contains(CommandLine.arguments.count) else {
  FileHandle.standardError.write(Data("usage: ios_probe <packet204hex> <packet205hex> <plchex>\n".utf8))
  exit(2)
}
guard let packet204 = parseHex(CommandLine.arguments[1]),
      let packet205 = parseHex(CommandLine.arguments[2]),
      let plcPacket = parseHex(CommandLine.arguments[3]) else {
  FileHandle.standardError.write(Data("invalid hex input\n".utf8))
  exit(2)
}

guard case .success(let handle) = EvenLc3Core.open() else {
  FileHandle.standardError.write(Data("open failed\n".utf8))
  exit(1)
}

let res204 = EvenLc3Core.decodePacket(handle: handle, packet: packet204)
var hash204 = ""
if case .success(let decoded) = res204 {
  hash204 = sha256Hex(decoded.pcm)
}

_ = EvenLc3Core.reset(handle: handle)
let res205 = EvenLc3Core.decodePacket(handle: handle, packet: packet205)

_ = EvenLc3Core.reset(handle: handle)
let invalidZero = errorName(EvenLc3Core.decodePacket(handle: handle, packet: Data()))
let invalid199 = errorName(EvenLc3Core.decodePacket(handle: handle, packet: Data(packet204.prefix(199))))
let invalid203 = errorName(EvenLc3Core.decodePacket(handle: handle, packet: Data(packet204.prefix(203))))
let invalid206 = errorName(EvenLc3Core.decodePacket(handle: handle, packet: Data(packet204) + Data([0, 0])))
var invalid1000Error: String
do {
  let cResult = packet204.withUnsafeBytes { buffer -> Int32 in
    var result = even_lc3_decode_result_t()
    return even_lc3_decode_packet(
      handle,
      buffer.bindMemory(to: UInt8.self).baseAddress,
      1000,
      &result
    )
  }
  invalid1000Error = String(cString: even_lc3_error_name(cResult))
}
var decodeAfterInvalidSame = false
if case .success(let decoded) = EvenLc3Core.decodePacket(handle: handle, packet: packet204) {
  decodeAfterInvalidSame = sha256Hex(decoded.pcm) == hash204
}

var resetSamePcm = false
var resetSameMetrics = false
var resetSameHandle = false
if succeed(EvenLc3Core.reset(handle: handle)),
   case .success(let decoded) = EvenLc3Core.decodePacket(handle: handle, packet: packet204),
   case .success(let baseline) = res204 {
  resetSameHandle = true
  resetSamePcm = sha256Hex(decoded.pcm) == hash204
  resetSameMetrics = decoded.frames == baseline.frames &&
    decoded.okFrames == baseline.okFrames &&
    decoded.plcFrames == baseline.plcFrames &&
    decoded.errorFrames == baseline.errorFrames &&
    decoded.pcmBytes == baseline.pcmBytes &&
    decoded.rawBytes == baseline.rawBytes &&
    decoded.streamBytes == baseline.streamBytes &&
    decoded.metadataBytes == baseline.metadataBytes
}

_ = EvenLc3Core.reset(handle: handle)
let resPlc = EvenLc3Core.decodePacket(handle: handle, packet: plcPacket)
var validAfterPlcOk = false
var validAfterPlcSame = false
if case .success = resPlc {
  if case .success(let next) = EvenLc3Core.decodePacket(handle: handle, packet: packet204) {
    validAfterPlcOk = next.frames == 5 && next.pcmBytes == 1600
    validAfterPlcSame = sha256Hex(next.pcm) == hash204
  }
}
var resetAfterPlcSame = false
if succeed(EvenLc3Core.reset(handle: handle)),
   case .success(let decoded) = EvenLc3Core.decodePacket(handle: handle, packet: packet204) {
  resetAfterPlcSame = sha256Hex(decoded.pcm) == hash204
}

let closeResult = EvenLc3Core.close(handle: handle)
guard succeed(closeResult) else {
  FileHandle.standardError.write(Data("close failed\n".utf8))
  exit(1)
}
let closedDecodeAfter = errorName(EvenLc3Core.decodePacket(handle: handle, packet: packet204))
let closedReset = errorName(EvenLc3Core.reset(handle: handle))
let closedClose = errorName(EvenLc3Core.close(handle: handle))
let malformedZero = errorName(EvenLc3Core.decodePacket(handle: 0, packet: packet204))
let malformedLarge = errorName(EvenLc3Core.decodePacket(handle: UInt32.max, packet: packet204))

var reopenNewHandle = false
var oldAfterReopen = "none"
if case .success(let secondHandle) = EvenLc3Core.open() {
  reopenNewHandle = secondHandle != handle
  oldAfterReopen = errorName(EvenLc3Core.decodePacket(handle: handle, packet: packet204))
  _ = EvenLc3Core.close(handle: secondHandle)
}

var openedHandles = [UInt32]()
var handleLimitError = "none"
for _ in 0..<(EvenLc3Core.maxHandles + 1) {
  switch EvenLc3Core.open() {
  case .success(let newHandle):
    if openedHandles.count < EvenLc3Core.maxHandles {
      openedHandles.append(newHandle)
    }
  case .failure(let failure):
    handleLimitError = failure.code.rawValue
  }
  if handleLimitError != "none" { break }
}
for openHandle in openedHandles {
  _ = EvenLc3Core.close(handle: openHandle)
}

var concurrentSame = false
if case .success(let testHandle) = EvenLc3Core.open() {
  concurrentSame = concurrentSameHandle(handle: testHandle, packet: packet204, expected: hash204)
  _ = EvenLc3Core.close(handle: testHandle)
}
let concurrentDistinct = concurrentDistinctHandles(packet: packet204, expected: hash204)

let output = """
{"platform":"ios-simulator",\(decodeCaseJSON("valid204", res204, packet204)),\(decodeCaseJSON("valid205", res205, packet205)),\(decodeCaseJSON("plc", resPlc, plcPacket)),"checks":{"resetSameHandle":\(resetSameHandle ? "true" : "false"),"resetSamePcm":\(resetSamePcm ? "true" : "false"),"resetSameMetrics":\(resetSameMetrics ? "true" : "false"),"decodeAfterInvalidLengthSamePcm":\(decodeAfterInvalidSame ? "true" : "false"),"validAfterPlcOk":\(validAfterPlcOk ? "true" : "false"),"validAfterPlcSamePcm":\(validAfterPlcSame ? "true" : "false"),"resetAfterPlcSamePcm":\(resetAfterPlcSame ? "true" : "false"),"closedDecode":"\(closedDecodeAfter)","closedReset":"\(closedReset)","closedClose":"\(closedClose)","malformedHandleZero":"\(malformedZero)","malformedHandleLarge":"\(malformedLarge)","reopenNewHandle":\(reopenNewHandle ? "true" : "false"),"oldHandleAfterReopen":"\(oldAfterReopen)","invalidConfig":{"dt":"\(openErrorName(dt: 7500, sr: 16000, channels: 1, frameBytes: 40))","sr":"\(openErrorName(dt: 10000, sr: 8000, channels: 1, frameBytes: 40))","channels":"\(openErrorName(dt: 10000, sr: 16000, channels: 2, frameBytes: 40))","frameBytes":"\(openErrorName(dt: 10000, sr: 16000, channels: 1, frameBytes: 39))"},"invalidLength":{"zero":"\(invalidZero)","199":"\(invalid199)","203":"\(invalid203)","206":"\(invalid206)","1000":"\(invalid1000Error)"},"handleLimit":{"opened":\(openedHandles.count),"error":"\(handleLimitError)"},"concurrentSameHandleSamePcm":\(concurrentSame ? "true" : "false"),"concurrentDistinctHandlesSamePcm":\(concurrentDistinct ? "true" : "false")}}
"""
if CommandLine.arguments.count == 5 {
  let hex = CommandLine.arguments[4]
  guard !hex.isEmpty, hex.count % 410 == 0,
        case .success(let speechHandle) = EvenLc3Core.open() else { exit(1) }
  defer { _ = EvenLc3Core.close(handle: speechHandle) }
  var pcm = Data()
  var remaining = hex[...]
  while !remaining.isEmpty {
    guard let packet = parseHex(String(remaining.prefix(410))),
          case .success(let decoded) = EvenLc3Core.decodePacket(handle: speechHandle, packet: packet)
    else { exit(1) }
    pcm.append(decoded.pcm)
    remaining = remaining.dropFirst(410)
  }
  var result = try JSONSerialization.jsonObject(with: Data(output.utf8)) as! [String: Any]
  result["speechSha256"] = sha256Hex(pcm)
  print(String(decoding: try JSONSerialization.data(withJSONObject: result), as: UTF8.self))
} else {
  print(output)
}
