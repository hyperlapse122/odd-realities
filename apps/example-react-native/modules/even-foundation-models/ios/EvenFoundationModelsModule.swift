import ExpoModulesCore
#if canImport(FoundationModels)
import FoundationModels
#endif

public final class EvenFoundationModelsModule: Module {
  private let lock = NSLock()
  private var requests: [String: Task<Void, Never>] = [:]

  public func definition() -> ModuleDefinition {
    Name("EvenFoundationModels")

    AsyncFunction("availability") {
      Self.unavailability() ?? "available"
    }

    AsyncFunction("generate") {
      (id: String, operation: String, text: String, language: String, promise: Promise) in
      self.start(id: id, operation: operation, text: text, language: language, promise: promise)
    }

    AsyncFunction("cancel") { (id: String) in
      self.lock.lock()
      defer { self.lock.unlock() }
      self.requests[id]?.cancel()
    }

    OnDestroy {
      self.lock.lock()
      defer { self.lock.unlock() }
      for request in self.requests.values { request.cancel() }
    }
  }

  private static func unavailability() -> String? {
    #if canImport(FoundationModels)
    if #available(iOS 26.0, *) {
      switch SystemLanguageModel.default.availability {
      case .available: return nil
      case .unavailable(.deviceNotEligible): return "This device is unavailable for Apple Intelligence."
      case .unavailable(.appleIntelligenceNotEnabled): return "Enable Apple Intelligence in Settings."
      case .unavailable(.modelNotReady): return "The on-device model is preparing. Try again shortly."
      default: return "Apple Foundation Models is currently unavailable."
      }
    }
    #endif
    return "Apple Foundation Models requires iOS 26 or later and a compatible native build."
  }

  #if canImport(FoundationModels)
  @available(iOS 26.0, *)
  private static func missingAssets(_ error: Error) -> Bool {
    #if compiler(>=6.4)
    if #available(iOS 27.0, *) {
      if case SystemLanguageModel.Error.assetsUnavailable = error { return true }
    } else if case LanguageModelSession.GenerationError.assetsUnavailable = error {
      return true
    }
    #else
    if case LanguageModelSession.GenerationError.assetsUnavailable = error { return true }
    #endif
    return false
  }
  #endif

  private func start(id: String, operation: String, text: String, language: String, promise: Promise) {
    if let reason = Self.unavailability() {
      promise.reject("ERR_MODEL_UNAVAILABLE", reason)
      return
    }

    #if canImport(FoundationModels)
    if #available(iOS 26.0, *) {
      let instructions: String
      let prompt: String
      switch operation {
      case "answer":
        instructions = "Answer the user's question concisely."
        prompt = text
      case "translate":
        instructions = "Translate the supplied text into the requested language. Return only the translation."
        prompt = "Target language: \(language)\nText: \(text)"
      case "summarize":
        instructions = "Summarize the supplied conversation concisely."
        prompt = text
      default:
        promise.reject("ERR_MODEL_OPERATION", "Unknown generation operation.")
        return
      }

      lock.lock()
      defer { lock.unlock() }
      guard requests[id] == nil else {
        promise.reject("ERR_MODEL_REQUEST", "Duplicate generation request.")
        return
      }
      requests[id] = Task {
        defer { self.finish(id) }
        do {
          try Task.checkCancellation()
          let session = LanguageModelSession(instructions: Instructions { instructions })
          let response = try await session.respond(to: prompt)
          try Task.checkCancellation()
          promise.resolve(response.content)
        } catch {
          if Task.isCancelled {
            promise.reject("ERR_MODEL_CANCELLED", "Generation cancelled.")
          } else if Self.missingAssets(error) {
            promise.reject("ERR_MODEL_UNAVAILABLE", "The on-device model is preparing. Try again shortly.")
          } else if let reason = Self.unavailability() {
            promise.reject("ERR_MODEL_UNAVAILABLE", reason)
          } else {
            promise.reject("ERR_MODEL_GENERATION", error.localizedDescription)
          }
        }
      }
    }
    #endif
  }

  private func finish(_ id: String) {
    lock.lock()
    defer { lock.unlock() }
    requests.removeValue(forKey: id)
  }
}
