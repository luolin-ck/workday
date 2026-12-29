import Foundation
import FluidAudio

// Only the already verified local preset may be loaded. No hub client or token.
@main
struct MeetingSpeakers {
    static func main() async {
        do {
            guard CommandLine.arguments.count == 2 else { exit(2) }
            AppLogger.mirrorsToConsole = false
            let config = Nemotron3Config.fast32
            let models = try await Nemotron3Models.load(
                config: config, directory: URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true))
            let engine = Nemotron3Diarizer(config: config, models: models)
            FileHandle.standardOutput.write(Data("ready\n".utf8))
            var residual = Data()
            var totalSamples = 0
            while let data = try FileHandle.standardInput.read(upToCount: 8192), !data.isEmpty {
                residual.append(data)
                let count = residual.count / 2
                guard count > 0 else { continue }
                let samples: [Float] = residual.withUnsafeBytes { raw in
                    (0..<count).map { Float(raw.loadUnaligned(fromByteOffset: $0 * 2, as: Int16.self)) / 32768 }
                }
                residual = Data(residual.suffix(residual.count % 2))
                totalSamples += count
                engine.appendAudio(samples)
                for chunk in try engine.processBufferedAudio() { try emit(chunk.probabilities) }
            }
            // Center-padding in the last mel window can add a frame beyond the PCM.
            var remaining = (totalSamples + 159) / 160 - engine.streamedFrameCount
            for chunk in try engine.finishStream() where remaining > 0 {
                let count = min(remaining, chunk.frameCount)
                if count > 0 { try emit(Array(chunk.probabilities.prefix(count * config.numSpeakers))) }
                remaining -= count
            }
        } catch {
            // Never log model data, paths or meeting content.
            exit(1)
        }
    }

    // One index per 10 ms frame. Silence = 0, overlapping activity = -1.
    private static func emit(_ probabilities: [Float]) throws {
        var speakers: [Int] = []
        for offset in stride(from: 0, to: probabilities.count, by: 8) {
            var speaker = 0
            for i in 0..<8 where probabilities[offset+i] >= 0.5 {
                if speaker != 0 { speaker = -1; break }
                speaker = i + 1
            }
            speakers.append(speaker)
        }
        var line = try JSONEncoder().encode(speakers)
        line.append(10)
        FileHandle.standardOutput.write(line)
    }
}
