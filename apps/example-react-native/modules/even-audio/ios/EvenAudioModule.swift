import AVFoundation
import ExpoModulesCore

private let sampleRate = 16_000.0
private let chunkBytes = Int(sampleRate) * 2 / 10 // 100 ms of mono PCM16

private func failure(_ code: String, _ message: String) -> [String: Any] {
  return ["ok": false, "code": code, "message": message]
}

private func currentPermission() -> String {
  if #available(iOS 17.0, *) {
    switch AVAudioApplication.shared.recordPermission {
    case .granted: return "granted"
    case .denied: return "denied"
    default: return "undetermined"
    }
  }
  switch AVAudioSession.sharedInstance().recordPermission {
  case .granted: return "granted"
  case .denied: return "denied"
  default: return "undetermined"
  }
}

private func hasUsageDescription() -> Bool {
  return Bundle.main.object(forInfoDictionaryKey: "NSMicrophoneUsageDescription") != nil
}

/// Phone microphone capture as 16 kHz mono PCM16. One capture at a time; every exit path
/// (stop, interruption, engine reconfiguration, module destroy) removes the tap, stops the
/// engine and deactivates the session before anything else is reported.
public class EvenAudioModule: Module {
  private let lock = NSLock()
  private var capture: Capture?

  public func definition() -> ModuleDefinition {
    Name("EvenAudio")
    Events("onPcm", "onEnded")

    AsyncFunction("getPermission") { () -> [String: Any] in
      return ["ok": true, "permission": currentPermission()]
    }

    AsyncFunction("requestPermission") { (promise: Promise) in
      guard hasUsageDescription() else {
        promise.resolve(failure("unavailable", "NSMicrophoneUsageDescription is missing from Info.plist"))
        return
      }
      let done: (Bool) -> Void = { _ in promise.resolve(["ok": true, "permission": currentPermission()]) }
      if #available(iOS 17.0, *) {
        AVAudioApplication.requestRecordPermission(completionHandler: done)
      } else {
        AVAudioSession.sharedInstance().requestRecordPermission(done)
      }
    }

    AsyncFunction("start") { () -> [String: Any] in
      return self.start()
    }

    AsyncFunction("stop") { () -> [String: Any] in
      return ["wasRunning": self.stopCapture()]
    }

    OnDestroy {
      _ = self.stopCapture()
    }
  }

  private func start() -> [String: Any] {
    lock.lock()
    defer { lock.unlock() }
    if capture != nil {
      return failure("already_running", "Phone microphone capture is already running")
    }
    guard currentPermission() == "granted" else {
      return failure("permission_denied", "Microphone permission is not granted")
    }
    let session = AVAudioSession.sharedInstance()
    do {
      try session.setCategory(.playAndRecord, mode: .default, options: [.mixWithOthers, .defaultToSpeaker])
      try session.setActive(true)
    } catch {
      return failure("unavailable", "AVAudioSession activation failed: \(error.localizedDescription)")
    }
    guard session.isInputAvailable else {
      try? session.setActive(false, options: .notifyOthersOnDeactivation)
      return failure("unavailable", "No audio input is available")
    }
    let started = Capture(module: self)
    capture = started
    if let message = started.begin() {
      capture = nil
      return failure("unavailable", message)
    }
    return ["ok": true]
  }

  private func stopCapture() -> Bool {
    lock.lock()
    let current = capture
    capture = nil
    lock.unlock()
    guard let current else { return false }
    current.release()
    return true
  }

  /// Ends `ended` from its own notification or tap, unless stop already claimed it.
  fileprivate func end(_ ended: Capture, code: String, message: String) {
    lock.lock()
    let claimed = capture === ended
    if claimed { capture = nil }
    lock.unlock()
    guard claimed else { return }
    ended.release()
    sendEvent("onEnded", ["code": code, "message": message])
  }

  fileprivate func emit(_ ended: Capture, sequence: Int, pcm: Data) {
    lock.lock()
    let live = capture === ended
    lock.unlock()
    guard live else { return }
    sendEvent("onPcm", ["sequence": sequence, "pcmBase64": pcm.base64EncodedString()])
  }
}

private final class Capture {
  private weak var module: EvenAudioModule?
  private let engine = AVAudioEngine()
  private var observers: [NSObjectProtocol] = []
  private var pending = Data()
  private var sequence = 0

  init(module: EvenAudioModule) {
    self.module = module
  }

  /// Returns a failure message, after releasing everything it acquired.
  func begin() -> String? {
    let input = engine.inputNode
    let inputFormat = input.outputFormat(forBus: 0)
    guard inputFormat.sampleRate > 0, inputFormat.channelCount > 0 else {
      release()
      return "Audio input reports no usable format"
    }
    guard
      let target = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: sampleRate, channels: 1, interleaved: true),
      let converter = AVAudioConverter(from: inputFormat, to: target)
    else {
      release()
      return "Cannot convert \(inputFormat) to 16 kHz mono PCM16"
    }
    input.installTap(onBus: 0, bufferSize: 4096, format: inputFormat) { [weak self] buffer, _ in
      self?.convert(buffer, with: converter, to: target)
    }
    let center = NotificationCenter.default
    observers.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: nil) { [weak self] note in
      let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
      guard raw == AVAudioSession.InterruptionType.began.rawValue else { return }
      self?.finish("interrupted", "The audio session was interrupted")
    })
    observers.append(center.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { [weak self] _ in
      self?.finish("interrupted", "The audio input route changed and the engine stopped")
    })
    observers.append(center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: nil) { [weak self] _ in
      self?.finish("interrupted", "iOS media services were reset")
    })
    engine.prepare()
    do {
      try engine.start()
    } catch {
      release()
      return "AVAudioEngine failed to start: \(error.localizedDescription)"
    }
    return nil
  }

  func release() {
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
    observers.removeAll()
    engine.inputNode.removeTap(onBus: 0)
    engine.stop()
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }

  /// Hops to main: the tap block must not remove its own tap.
  private func finish(_ code: String, _ message: String) {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.module?.end(self, code: code, message: message)
    }
  }

  private func convert(_ buffer: AVAudioPCMBuffer, with converter: AVAudioConverter, to target: AVAudioFormat) {
    let ratio = target.sampleRate / buffer.format.sampleRate
    let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 32
    guard let output = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else {
      finish("interrupted", "Could not allocate a 16 kHz conversion buffer")
      return
    }
    var supplied = false
    var conversionError: NSError?
    let status = converter.convert(to: output, error: &conversionError) { _, inputStatus in
      if supplied {
        inputStatus.pointee = .noDataNow
        return nil
      }
      supplied = true
      inputStatus.pointee = .haveData
      return buffer
    }
    guard status != .error, let samples = output.int16ChannelData else {
      finish("interrupted", "16 kHz conversion failed: \(conversionError?.localizedDescription ?? "unknown error")")
      return
    }
    pending.append(Data(bytes: samples[0], count: Int(output.frameLength) * 2))
    while pending.count >= chunkBytes {
      let chunk = pending.prefix(chunkBytes)
      pending.removeFirst(chunkBytes)
      module?.emit(self, sequence: sequence, pcm: Data(chunk))
      sequence += 1
    }
  }
}
