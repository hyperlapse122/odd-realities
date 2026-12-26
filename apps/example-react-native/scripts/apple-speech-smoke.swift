import AVFoundation
import Foundation
import Speech

@main
struct AppleSpeechSmoke {
  static func main() async throws {
    guard CommandLine.arguments.count == 2 else {
      fputs("Usage: apple-speech-smoke fixture.wav\n", stderr)
      exit(2)
    }
    let file = try AVAudioFile(forReading: URL(fileURLWithPath: CommandLine.arguments[1]), commonFormat: .pcmFormatInt16, interleaved: true)
    guard file.processingFormat.sampleRate == 16000, file.processingFormat.channelCount == 1,
          let frames = AVAudioFrameCount(exactly: file.length),
          let input = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: frames) else {
      fputs("Expected 16 kHz mono PCM WAV\n", stderr)
      exit(2)
    }
    try file.read(into: input)
    guard let samples = input.int16ChannelData?[0],
          let buffer = EvenSpeechPCM.buffer(base64: Data(bytes: samples, count: Int(input.frameLength) * 2).base64EncodedString()),
          EvenSpeechPCM.buffer(base64: "") == nil,
          EvenSpeechPCM.buffer(base64: Data([1]).base64EncodedString()) == nil else {
      fputs("PCM validation failed\n", stderr)
      exit(1)
    }
    let cancelled = Task { try await EvenDictation.transcribe(buffer, language: "en-US") }
    cancelled.cancel()
    do {
      _ = try await cancelled.value
      fputs("Cancellation was not reported\n", stderr)
      exit(1)
    } catch is CancellationError {
      // Expected.
    }
    guard let text = try await EvenDictation.transcribe(buffer, language: "en-US") else {
      fputs("English dictation assets unavailable or incompatible\n", stderr)
      exit(3)
    }
    print(text)
    guard text.lowercased().contains("quick brown fox") else { exit(1) }
  }
}
