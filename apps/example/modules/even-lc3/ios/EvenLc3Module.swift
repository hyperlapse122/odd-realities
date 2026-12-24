import ExpoModulesCore
import Foundation

private let maxHandle = 0xFFFF_FFFF as Double

private func failureMap(_ failure: Lc3Failure) -> [String: Any] {
  return [
    "ok": false,
    "code": failure.code.rawValue,
    "message": failure.message
  ]
}

private func handleFromJs(_ value: Double) -> UInt32? {
  if !value.isFinite || value < 1 || value > maxHandle || value.rounded() != value {
    return nil
  }
  return UInt32(value)
}

private func decodeMap(_ result: Lc3Result<Lc3DecodedPacket>) -> [String: Any] {
  switch result {
  case .failure(let failure):
    return failureMap(failure)
  case .success(let value):
    return [
      "ok": true,
      "pcmBase64": value.pcm.base64EncodedString(),
      "pcmBytes": value.pcmBytes,
      "frames": value.frames,
      "okFrames": value.okFrames,
      "plcFrames": value.plcFrames,
      "frameStatus": value.frameStatus.map { $0.rawValue },
      "rawBase64": value.raw.base64EncodedString(),
      "rawBytes": value.rawBytes,
      "streamBase64": value.stream.base64EncodedString(),
      "streamBytes": value.streamBytes,
      "metadataBase64": value.metadata.base64EncodedString(),
      "metadataBytes": value.metadataBytes
    ]
  }
}

public class EvenLc3Module: Module {
  private let lock = NSLock()
  private var handles = Set<UInt32>()

  public func definition() -> ModuleDefinition {
    Name("EvenLc3")

    AsyncFunction("open") { (dtUs: Int, srHz: Int, channels: Int, frameBytes: Int) -> [String: Any] in
      switch EvenLc3Core.open(dtUs: dtUs, srHz: srHz, channels: channels, frameBytes: frameBytes) {
      case .failure(let failure):
        return failureMap(failure)
      case .success(let handle):
        self.lock.lock()
        self.handles.insert(handle)
        self.lock.unlock()
        return ["ok": true, "handle": Double(handle)]
      }
    }

    AsyncFunction("reset") { (handle: Double) -> [String: Any] in
      guard let parsed = handleFromJs(handle) else {
        return failureMap(Lc3Failure(code: .invalidHandle, message: "invalid_handle"))
      }
      switch EvenLc3Core.reset(handle: parsed) {
      case .success:
        return ["ok": true]
      case .failure(let failure):
        return failureMap(failure)
      }
    }

    AsyncFunction("decodePacket") { (handle: Double, packetBase64: String) -> [String: Any] in
      guard let parsed = handleFromJs(handle) else {
        return failureMap(Lc3Failure(code: .invalidHandle, message: "invalid_handle"))
      }
      guard let packet = Data(base64Encoded: packetBase64, options: []),
            packet.base64EncodedString() == packetBase64 else {
        return failureMap(Lc3Failure(code: .invalidBase64, message: "invalid_base64"))
      }
      return decodeMap(EvenLc3Core.decodePacket(handle: parsed, packet: packet))
    }

    AsyncFunction("close") { (handle: Double) -> [String: Any] in
      guard let parsed = handleFromJs(handle) else {
        return failureMap(Lc3Failure(code: .invalidHandle, message: "invalid_handle"))
      }
      let result = EvenLc3Core.close(handle: parsed)
      if case .success = result {
        self.lock.lock()
        self.handles.remove(parsed)
        self.lock.unlock()
      }
      switch result {
      case .success:
        return ["ok": true]
      case .failure(let failure):
        return failureMap(failure)
      }
    }

    OnDestroy {
      self.lock.lock()
      let remaining = self.handles
      self.handles.removeAll()
      self.lock.unlock()
      for handle in remaining {
        _ = EvenLc3Core.close(handle: handle)
      }
    }
  }
}
