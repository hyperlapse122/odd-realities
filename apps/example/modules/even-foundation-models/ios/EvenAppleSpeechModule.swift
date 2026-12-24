import AVFoundation
import ExpoModulesCore
import Speech

public final class EvenAppleSpeechModule: Module {
  private struct Request {
    let promise: Promise
    var fallbackReason = ""
    var recognizer: SFSpeechRecognizer?
    var task: SFSpeechRecognitionTask?
    var dictationTask: Task<Void, Never>?
  }

  private static var recovery: String {
    #if targetEnvironment(simulator)
    return " Speech recognition may be unavailable in Simulator. Retry on an iPhone or choose the demo."
    #else
    return " Check speech language assets in Settings, then retry or choose the demo."
    #endif
  }

  private var requests: [String: Request] = [:]

  public func definition() -> ModuleDefinition {
    Name("EvenAppleSpeech")

    AsyncFunction("transcribe") {
      (id: String, audio: String, language: String, promise: Promise) in
      guard self.requests[id] == nil else {
        promise.reject("ERR_SPEECH_REQUEST", "Duplicate speech request.")
        return
      }
      self.requests[id] = Request(promise: promise)
      #if compiler(>=6.2)
      if #available(iOS 26.0, *) {
        guard let buffer = EvenSpeechPCM.buffer(base64: audio) else {
          self.requests.removeValue(forKey: id)
          promise.reject("ERR_SPEECH_AUDIO", "Expected nonempty 16 kHz mono PCM16 audio.")
          return
        }
        self.requests[id]?.dictationTask = Task { @MainActor in
          do {
            let result = try await EvenDictation.transcribe(buffer, language: language)
            guard let request = self.requests[id] else { return }
            if let result {
              self.requests.removeValue(forKey: id)
              request.promise.resolve(result)
            } else {
              let requested = language.isEmpty ? Locale.current : Locale(identifier: language)
              let reason: String
              if let locale = await DictationTranscriber.supportedLocale(equivalentTo: requested) {
                let installed = await DictationTranscriber.installedLocales.contains { $0.identifier == locale.identifier }
                reason = installed ? "Dictation cannot use this audio format." : "Dictation model for \(locale.identifier) is not installed."
              } else {
                reason = "Dictation does not support \(requested.identifier)."
              }
              guard self.requests[id] != nil else { return }
              self.requests[id]?.fallbackReason = reason + " "
              self.authorize(id: id, audio: audio, language: language)
            }
          } catch {
            guard let request = self.requests.removeValue(forKey: id) else { return }
            request.promise.reject("ERR_SPEECH_RECOGNITION", error.localizedDescription + Self.recovery)
          }
        }
        return
      }
      #endif
      self.authorize(id: id, audio: audio, language: language)
    }.runOnQueue(.main)

    AsyncFunction("cancel") { (id: String) in
      self.cancel(id)
    }.runOnQueue(.main)

    OnDestroy {
      DispatchQueue.main.async {
        for id in Array(self.requests.keys) { self.cancel(id) }
      }
    }
  }

  private func authorize(id: String, audio: String, language: String) {
      SFSpeechRecognizer.requestAuthorization { status in
        DispatchQueue.main.async {
          guard let request = self.requests[id] else { return }
          guard status == .authorized else {
            self.requests.removeValue(forKey: id)
            request.promise.reject("ERR_SPEECH_PERMISSION", "Allow Speech Recognition in iOS Settings to transcribe audio.")
            return
          }
          self.recognize(id: id, audio: audio, language: language)
        }
      }
  }

  private func recognize(id: String, audio: String, language: String) {
    guard var request = requests[id] else { return }
    let locale = language.isEmpty ? Locale.current : Locale(identifier: language)
    guard let recognizer = SFSpeechRecognizer(locale: locale) else {
      requests.removeValue(forKey: id)
      request.promise.reject("ERR_SPEECH_LANGUAGE", request.fallbackReason + "Speech recognition does not support \(locale.identifier). Choose a supported language and retry.")
      return
    }
    guard recognizer.supportsOnDeviceRecognition else {
      requests.removeValue(forKey: id)
      request.promise.reject("ERR_SPEECH_MODEL", request.fallbackReason + "On-device speech recognition is unavailable for \(locale.identifier). Check language and speech assets in iOS Settings, then retry or choose the demo.")
      return
    }
    guard recognizer.isAvailable else {
      requests.removeValue(forKey: id)
      request.promise.reject("ERR_SPEECH_UNAVAILABLE", request.fallbackReason + "Speech recognition is temporarily unavailable for \(locale.identifier). Retry or choose the demo.")
      return
    }

    guard let buffer = EvenSpeechPCM.buffer(base64: audio) else {
      requests.removeValue(forKey: id)
      request.promise.reject("ERR_SPEECH_AUDIO", "Expected nonempty 16 kHz mono PCM16 audio.")
      return
    }

    let speech = SFSpeechAudioBufferRecognitionRequest()
    speech.requiresOnDeviceRecognition = true
    speech.shouldReportPartialResults = false
    request.recognizer = recognizer
    request.task = recognizer.recognitionTask(with: speech) { [weak self] result, error in
      DispatchQueue.main.async {
        guard let self, error != nil || result?.isFinal == true,
              let request = self.requests.removeValue(forKey: id) else { return }
        if let result, result.isFinal {
          request.promise.resolve(result.bestTranscription.formattedString)
        } else {
          request.promise.reject("ERR_SPEECH_RECOGNITION", request.fallbackReason + (error?.localizedDescription ?? "Recognition failed.") + Self.recovery)
        }
      }
    }
    requests[id] = request
    speech.append(buffer)
    speech.endAudio()
  }

  private func cancel(_ id: String) {
    guard let request = requests.removeValue(forKey: id) else { return }
    request.dictationTask?.cancel()
    request.task?.cancel()
    request.promise.reject("ERR_SPEECH_CANCELLED", "Transcription cancelled.")
  }
}
