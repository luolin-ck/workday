import AVFoundation
import CoreAudio
import Foundation

enum InputFailure: String, Error {
    case permission, deviceChanged, unavailable, stalled, overrun, conversion
}

struct InputRoute {
    let initialDefault: AudioDeviceID
    private var initialUnit: AudioDeviceID?

    init(initialDefault: AudioDeviceID) {
        self.initialDefault = initialDefault
    }

    mutating func check(currentDefault: AudioDeviceID, unit: AudioDeviceID) -> InputFailure? {
        guard currentDefault != kAudioObjectUnknown else { return .unavailable }
        guard currentDefault == initialDefault else { return .deviceChanged }
        // AVAudioEngine's I/O unit may use a different device ID from the system
        // input. Track each independently and let the unit settle at startup.
        if let initialUnit {
            guard unit != kAudioObjectUnknown else { return .unavailable }
            guard unit == initialUnit else { return .deviceChanged }
        } else if unit != kAudioObjectUnknown {
            initialUnit = unit
        }
        return nil
    }
}

// stdout is strictly raw 16 kHz mono Int16 LE. Diagnostics have no sample data.
private func status(_ fields: [String:String]) {
    if var data = try? JSONSerialization.data(withJSONObject: fields) {
        data.append(10)
        try? FileHandle.standardError.write(contentsOf: data)
    }
}

private func fail(_ failure: InputFailure) -> Never {
    status(["type": "error", "code": failure.rawValue])
    exit(1)
}

final class AudioPipe {
    private var converter: AVAudioConverter
    private let device: String
    private let check: () -> InputFailure?
    private let control = DispatchSource.makeReadSource(fileDescriptor: STDIN_FILENO, queue: .main)
    private let watchdog = DispatchSource.makeTimerSource(queue: .main)
    private var lastOutput = DispatchTime.now()
    private var ready = false

    private static func makeConverter(_ format: AVAudioFormat) throws -> AVAudioConverter {
        guard format.sampleRate > 0, format.channelCount > 0,
              let target = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true),
              let converter = AVAudioConverter(from: format, to: target) else { throw InputFailure.conversion }
        converter.downmix = true
        converter.primeMethod = .none
        return converter
    }

    init(format: AVAudioFormat, name: String, check: @escaping () -> InputFailure?) throws {
        self.converter = try Self.makeConverter(format)
        self.device = name
        self.check = check
    }

    func start() {
        signal(SIGPIPE, SIG_IGN)
        // Parent cancellation (any byte) or EOF also works when stdout is backed up.
        guard fcntl(STDOUT_FILENO, F_SETFL, O_NONBLOCK) == 0 else { fail(.unavailable) }
        control.setEventHandler { exit(0) }
        control.resume()
        watchdog.schedule(deadline: .now() + .milliseconds(250), repeating: .milliseconds(250))
        watchdog.setEventHandler { [self] in
            if let reason = check() { fail(reason) }
            if .now() > lastOutput + .seconds(3) { fail(.stalled) }
        }
        watchdog.resume()
    }

    func consume(_ input: AVAudioPCMBuffer) {
        // The first tap buffer can differ from the format advertised before start().
        if input.format != converter.inputFormat {
            if let reason = check() { fail(reason) }
            guard !ready, let actual = try? Self.makeConverter(input.format) else { fail(.conversion) }
            converter = actual
        }
        let frames = ceil(Double(input.frameLength) * 16000 / input.format.sampleRate)
        guard frames > 0, frames <= 16000,
              let out = AVAudioPCMBuffer(pcmFormat: converter.outputFormat,
                                         frameCapacity: AVAudioFrameCount(frames) + 64) else { fail(.conversion) }
        var supplied = false
        var error: NSError?
        let result = converter.convert(to: out, error: &error) { _, flag in
            guard !supplied else { flag.pointee = .noDataNow; return nil }
            supplied = true
            flag.pointee = .haveData
            return input
        }
        guard result != .error, error == nil, let samples = out.int16ChannelData else { fail(.conversion) }
        guard out.frameLength > 0 else { return }
        if let reason = check() { fail(reason) }
        if !ready {
            status(["type": "ready", "device": device])
            ready = true
        }
        let size = Int(out.frameLength) * MemoryLayout<Int16>.size
        guard write(STDOUT_FILENO, samples[0], size) == size else { fail(.overrun) }
        lastOutput = .now()
    }
}

#if !MEETING_INPUT_TESTING
private func defaultInput() -> AudioDeviceID {
    var id = AudioDeviceID(kAudioObjectUnknown)
    var size = UInt32(MemoryLayout.size(ofValue: id))
    var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDefaultInputDevice,
                                             mScope: kAudioObjectPropertyScopeGlobal, mElement: 0)
    let result = AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &id)
    return result == noErr ? id : AudioDeviceID(kAudioObjectUnknown)
}

private func deviceName(_ id: AudioDeviceID) -> String {
    var name: Unmanaged<CFString>?
    var size = UInt32(MemoryLayout.size(ofValue: name))
    var address = AudioObjectPropertyAddress(mSelector: kAudioObjectPropertyName,
                                             mScope: kAudioObjectPropertyScopeGlobal, mElement: 0)
    guard AudioObjectGetPropertyData(id, &address, 0, nil, &size, &name) == noErr,
          let name else { return "系统麦克风" }
    return name.takeRetainedValue() as String
}

@main
struct MeetingInput {
    private static func isPipe(_ fd: Int32) -> Bool {
        var info = stat()
        guard fstat(fd, &info) == 0 else { return false }
        let mode = info.st_mode & S_IFMT
        return mode == S_IFIFO || mode == S_IFSOCK
    }

    static func main() {
        guard CommandLine.arguments.dropFirst() == ["--capture"],
              isPipe(STDIN_FILENO), isPipe(STDOUT_FILENO) else { fail(.unavailable) }
        // The signed host obtains consent, never request it in this process.
        guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else { fail(.permission) }
        let id = defaultInput()
        guard id != kAudioObjectUnknown else { fail(.unavailable) }
        var route = InputRoute(initialDefault: id)
        let engine = AVAudioEngine()
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { fail(.unavailable) }
        do {
            let pipe = try AudioPipe(format: format, name: deviceName(id)) {
                guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else { return .permission }
                return route.check(currentDefault: defaultInput(), unit: input.auAudioUnit.deviceID)
            }
            let slots = DispatchSemaphore(value: 4)
            input.installTap(onBus: 0, bufferSize: AVAudioFrameCount(format.sampleRate / 10), format: nil) { buffer, _ in
                guard buffer.frameLength > 0 else { return }
                // Own only a few short buffers. Never block the tap on IPC or model latency.
                guard slots.wait(timeout: .now()) == .success,
                      let copy = AVAudioPCMBuffer(pcmFormat: buffer.format, frameCapacity: buffer.frameLength) else {
                    DispatchQueue.main.async { fail(.overrun) }
                    return
                }
                copy.frameLength = buffer.frameLength
                for (src, dst) in zip(UnsafeMutableAudioBufferListPointer(buffer.mutableAudioBufferList),
                                      UnsafeMutableAudioBufferListPointer(copy.mutableAudioBufferList)) {
                    guard let from = src.mData, let to = dst.mData, src.mDataByteSize == dst.mDataByteSize else {
                        DispatchQueue.main.async { fail(.conversion) }
                        return
                    }
                    memcpy(to, from, Int(src.mDataByteSize))
                }
                DispatchQueue.main.async {
                    pipe.consume(copy)
                    slots.signal()
                }
            }
            pipe.start()
            try engine.start()
            withExtendedLifetime(engine) { dispatchMain() }
        } catch let error as InputFailure { fail(error) }
          catch { fail(.unavailable) }
    }
}
#endif
