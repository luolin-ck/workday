import Foundation
import FluidAudio

// Only the already verified local preset may be loaded. No hub client or token.
@main
struct MeetingSpeakers {
    static func main() async {
        do {
            AppLogger.mirrorsToConsole = false
            AppLogger.minimumLevel = .fault
            if CommandLine.arguments.count == 3, CommandLine.arguments[2] == "--review" {
                try await review(directory: URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true))
                return
            }
            guard CommandLine.arguments.count == 2 else { exit(2) }
            let config = Nemotron3Config.fast32
            let models = try await Nemotron3Models.load(
                config: config, directory: URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true))
            let engine = Nemotron3Diarizer(config: config, models: models)
            FileHandle.standardOutput.write(Data("ready\n".utf8))
            var residual = Data()
            defer { residual.resetBytes(in: residual.startIndex..<residual.endIndex) }
            var totalSamples = 0
            while var data = try FileHandle.standardInput.read(upToCount: 8192), !data.isEmpty {
                residual.append(data)
                data.resetBytes(in: data.startIndex..<data.endIndex)
                let count = residual.count / 2
                guard count > 0 else { continue }
                var samples: [Float] = residual.withUnsafeBytes { raw in
                    (0..<count).map { Float(raw.loadUnaligned(fromByteOffset: $0 * 2, as: Int16.self)) / 32768 }
                }
                let tail = residual.count % 2 == 1 ? residual.last : nil
                residual.resetBytes(in: residual.startIndex..<residual.endIndex)
                residual.removeAll(keepingCapacity: true)
                if let tail { residual.append(tail) }
                totalSamples += count
                engine.appendAudio(samples)
                samples.withUnsafeMutableBytes { raw in
                    if let p = raw.baseAddress { _ = memset_s(p, raw.count, 0, raw.count) }
                }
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

    // Framed s16le. Zero ends a capture section, UINT32_MAX - N finishes
    // with N speakers (0 = automatic). EOF without finish discards everything.
    private static func review(directory: URL) async throws {
        // EOF alone cannot interrupt a blocked model call if the app crashes.
        // Reclaim this process even when the parent can no longer enforce a deadline.
        let owner = getppid()
        guard owner != 1 else { return }
        let watchdog = DispatchSource.makeTimerSource(queue: .global(qos: .utility))
        watchdog.schedule(deadline: .now() + 1, repeating: 1)
        watchdog.setEventHandler {
            if getppid() != owner { _exit(0) }
        }
        watchdog.resume()
        defer { watchdog.cancel() }
        let session = try MeetingVoiceReview(directory: directory)
        defer { session.clear() }
        FileHandle.standardOutput.write(Data("ready\n".utf8))
        while let header = try readExactly(4) {
            let count = header.withUnsafeBytes { $0.loadUnaligned(as: UInt32.self) }
            if count >= UInt32.max - 8 {
                let spans = try await session.finish(speakers: Int(UInt32.max - count))
                var output = try JSONEncoder().encode(spans)
                output.append(10)
                FileHandle.standardOutput.write(output)
                return
            }
            if count == 0 {
                try await session.endSection()
                FileHandle.standardOutput.write(Data("paused\n".utf8))
                continue
            }
            guard count <= 1_920_000, var data = try readExactly(Int(count)) else {
                throw DiarizerError.invalidAudioData
            }
            defer { data.resetBytes(in: 0..<data.count) }
            try await session.append(data)
        }
    }

    private static func readExactly(_ count: Int) throws -> Data? {
        var result = Data()
        while result.count < count {
            guard var part = try FileHandle.standardInput.read(upToCount: count - result.count),
                  !part.isEmpty else {
                result.resetBytes(in: 0..<result.count)
                return nil
            }
            result.append(part)
            part.resetBytes(in: 0..<part.count)
        }
        return result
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
