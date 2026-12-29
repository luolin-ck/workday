import AVFoundation
import CoreAudio
import Foundation

// This target replaces the capture entry point and cannot access a microphone.
@main
struct SyntheticInput {
    static func main() throws {
        let mode = CommandLine.arguments[1]
        let rate: Double = mode == "mono" ? 44100 : 48000
        let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: mode == "mono" ? 1 : 2)!
        let frames = AVAudioFrameCount(rate / 20)
        let pcm = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames)!
        pcm.frameLength = frames
        for ch in 0..<Int(format.channelCount) {
            for i in 0..<Int(frames) {
                let tone = Float(sin(2 * .pi * 440 * Double(i) / rate)) / 2
                pcm.floatChannelData![ch][i] = mode == "quiet" || (format.channelCount == 2 && ch == 0) ? 0 : tone
            }
        }
        var route = InputRoute(initialDefault: 51)
        var current: AudioDeviceID = mode == "lost" ? 52 : mode == "missing" ? 0 : 51
        var unit: AudioDeviceID = mode == "separateIds" ? 83 : mode == "unitStarting" ? 0 : 51
        let initial = mode == "negotiated" ? AVAudioFormat(standardFormatWithSampleRate: 44100, channels: 1)! : format
        let output = try AudioPipe(format: initial, name: "Synthetic", check: {
            route.check(currentDefault: current, unit: unit)
        })
        output.start()
        if mode != "stalled" {
            output.consume(pcm)
            if mode == "changedDefault" { current = 52 }
            if mode == "changedUnit" || mode == "unitStarting" { unit = 84 }
            output.consume(pcm)
        }
        withExtendedLifetime(output) { dispatchMain() }
    }
}
