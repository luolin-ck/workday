import CoreML
import Foundation

// Built in the local FluidAudio target so we can detach its internal prepared
// features from their AudioSampleSource. Never keep a PreparedDiarization alive
// between batches. Only this single-meeting process has access to embeddings.
package final class MeetingVoiceReview {
    private let models: OfflineDiarizerModels
    private let extractor: OfflineDiarizerManager
    private let config: OfflineDiarizerConfig
    private var offsets: [Double] = []
    private var weights: [[[Float]]] = []
    private var features: [TimedEmbedding] = []
    private var frameSeconds = 0.0
    private var origin = 0
    private var pcm = Data()
    private var sections: [Range<Int>] = []
    private var sectionStart = 0

    package init(directory: URL) throws {
        func load(_ name: String, cpu: Bool = false) throws -> MLModel {
            let settings = MLModelConfiguration()
            settings.computeUnits = cpu ? .cpuOnly : .all
            return try MLModel(contentsOf: directory.appendingPathComponent(name + ".mlmodelc"),
                               configuration: settings)
        }
        let psi = try OfflineDiarizerModels.loadPLDAPsi(from: directory)
        guard psi.count == 128 else { throw DiarizerError.invalidAudioData }
        models = try OfflineDiarizerModels(
            segmentationModel: load("Segmentation"), fbankModel: load("FBank", cpu: true),
            embeddingModel: load("Embedding"), pldaRhoModel: load("PldaRho"),
            pldaPsi: psi, compilationDuration: 0)
        var settings = OfflineDiarizerConfig.default
        settings.embedding.minSegmentDurationSeconds = 0.45
        settings.postProcessing.exclusiveSegments = false
        config = settings
        extractor = OfflineDiarizerManager(config: settings)
        extractor.initialize(models: models)
    }

    package func append(_ bytes: Data) async throws {
        pcm.append(bytes)
        // 10 s windows at a 2 s stride. Only the last 8 s are shared with the
        // next batch. Keep partial windows exclusively at a true segment end.
        let advance = 12 * config.samplesPerStep
        let block = advance + config.samplesPerWindow - config.samplesPerStep
        while pcm.count >= block * 2 {
            try await prepare(samples: block, limit: 12)
            pcm.resetBytes(in: pcm.startIndex..<(pcm.startIndex + advance * 2))
            pcm.removeFirst(advance * 2)
            origin += advance
        }
    }

    private func prepare(samples: Int, limit: Int) async throws {
        var audio = pcm.withUnsafeBytes { raw in
            (0..<samples).map { Float(raw.loadUnaligned(fromByteOffset: $0 * 2, as: Int16.self)) / 32768 }
        }
        defer { wipe(&audio) }
        let prepared = try await extractor.prepare(audio: audio)
        let seg = prepared.segmentation
        let count = min(limit, seg.numChunks)
        let base = offsets.count
        let seconds = Double(origin) / Double(config.sampleRate)
        guard seg.numSpeakers == 3, seg.frameDuration > 0,
              count <= seg.chunkOffsets.count, count <= seg.speakerWeights.count else {
            throw DiarizerError.invalidAudioData
        }
        frameSeconds = seg.frameDuration
        offsets.append(contentsOf: seg.chunkOffsets.prefix(count).map { seconds + $0 })
        weights.append(contentsOf: seg.speakerWeights.prefix(count))
        for e in prepared.timedEmbeddings where e.chunkIndex < count {
            guard e.embedding256.allSatisfy(\.isFinite), e.rho128.allSatisfy(\.isFinite) else { continue }
            features.append(TimedEmbedding(
                chunkIndex: base + e.chunkIndex, speakerIndex: e.speakerIndex,
                startFrame: e.startFrame, endFrame: e.endFrame, frameWeights: [],
                startTime: seconds + e.startTime, endTime: seconds + e.endTime,
                embedding256: e.embedding256, rho128: e.rho128))
        }
    }

    package func endSection() async throws {
        defer { clearAudio() }
        let samples = pcm.count / 2
        if samples > 0 { try await prepare(samples: samples, limit: Int.max) }
        origin += samples
        sections.append(sectionStart..<origin)
        // Keep the segmentation model's padded tail away from resumed audio.
        // These virtual ten seconds never enter the meeting clock.
        origin += config.samplesPerWindow
        sectionStart = origin
    }

    package func finish(speakers: Int) async throws -> [[Int]] {
        try await endSection()
        guard !features.isEmpty, let first = weights.first else { return [] }
        let clustering = speakers > 0 ? config.withSpeakers(exactly: speakers) : config.withSpeakers(max: 8)
        let manager = OfflineDiarizerManager(config: clustering)
        manager.initialize(models: models)
        let segmentation = SegmentationOutput(
            logProbs: [], speakerWeights: weights, numChunks: offsets.count,
            numFrames: first.count, numSpeakers: 3, chunkOffsets: offsets, frameDuration: frameSeconds)
        let prepared = PreparedDiarization(
            audioSource: ArrayAudioSampleSource(samples: []), segmentation: segmentation,
            timedEmbeddings: features, audioLoadingSeconds: 0, segmentationSeconds: 0,
            embeddingExtractionSeconds: 0, prepareWallSeconds: 0)
        let segments = try manager.cluster(prepared).segments
        var spans: [[Int]] = []
        for s in segments {
            guard let id = Int(s.speakerId.dropFirst()), (1...8).contains(id) else { continue }
            let start = Int((Double(s.startTimeSeconds) * 1000).rounded())
            let end = Int((Double(s.endTimeSeconds) * 1000).rounded())
            for section in sections {
                let a = max(start, section.lowerBound / 16)
                let b = min(end, section.upperBound / 16)
                if b > a { spans.append([a, b, id]) }
            }
        }
        return spans
    }

    private func clearAudio() {
        pcm.resetBytes(in: pcm.startIndex..<pcm.endIndex)
        pcm.removeAll(keepingCapacity: false)
    }

    package func clear() {
        clearAudio()
        for i in features.indices {
            wipe(&features[i].embedding256)
            wipe(&features[i].rho128)
        }
        features.removeAll()
        weights.removeAll()
        offsets.removeAll()
        sections.removeAll()
    }

    private func wipe<T>(_ values: inout [T]) {
        values.withUnsafeMutableBytes { raw in
            if let p = raw.baseAddress { _ = memset_s(p, raw.count, 0, raw.count) }
        }
    }
}
