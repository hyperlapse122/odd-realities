import AVFoundation
import Foundation
import Speech

#if compiler(>=6.2)
@available(iOS 26.0, macOS 26.0, *)
enum EvenDictation {
  // A nil result means the installed assets cannot process this input.
  static func transcribe(_ buffer: AVAudioPCMBuffer, language: String) async throws -> String? {
    let requested = language.isEmpty ? Locale.current : Locale(identifier: language)
    guard let locale = await DictationTranscriber.supportedLocale(equivalentTo: requested),
          await DictationTranscriber.installedLocales.contains(where: { $0.identifier == locale.identifier }) else {
      return nil
    }
    let transcriber = DictationTranscriber(locale: locale, preset: .shortDictation)
    guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]),
          format == buffer.format else { return nil }
    try Task.checkCancellation()
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    return try await withTaskCancellationHandler {
      let results = Task {
        var text = ""
        for try await result in transcriber.results { text += String(result.text.characters) }
        return text
      }
      do {
        let (stream, continuation) = AsyncStream.makeStream(of: AnalyzerInput.self)
        continuation.yield(AnalyzerInput(buffer: buffer))
        continuation.finish()
        if let end = try await analyzer.analyzeSequence(stream) {
          try await analyzer.finalizeAndFinish(through: end)
        } else {
          await analyzer.cancelAndFinishNow()
        }
        let text = try await results.value
        try Task.checkCancellation()
        return text
      } catch {
        results.cancel()
        await analyzer.cancelAndFinishNow()
        throw error
      }
    } onCancel: {
      Task { await analyzer.cancelAndFinishNow() }
    }
  }
}
#endif
