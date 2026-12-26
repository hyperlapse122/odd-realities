import AVFoundation
import Foundation

enum EvenSpeechPCM {
  static func buffer(base64: String) -> AVAudioPCMBuffer? {
    guard let pcm = Data(base64Encoded: base64), !pcm.isEmpty, pcm.count.isMultiple(of: 2),
          let frames = AVAudioFrameCount(exactly: pcm.count / 2),
          let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true),
          let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames),
          let samples = buffer.int16ChannelData?[0] else { return nil }
    buffer.frameLength = frames
    pcm.copyBytes(to: UnsafeMutableRawBufferPointer(start: samples, count: pcm.count))
    return buffer
  }
}
