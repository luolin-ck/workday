import AppKit
import ScreenCaptureKit
import Security

// Only the system picker can create this process's filter. Never accept a window ID from JavaScript.
@available(macOS 15.2, *)
final class WindowLease {
    private let filter: SCContentFilter
    private let window: SCWindow
    private let process: NSRunningApplication
    private let start: String
    private let info: [String: Any]
    private let code: SecCode
    private let initialTitle: String?

    // NSRunningApplication.launchDate can be nil for directly launched signed bundles.
    // Read the kernel process start time again before every use to detect PID reuse.
    private static func instance(_ pid: pid_t) -> String? {
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size else { return nil }
        return "\(info.pbi_start_tvsec).\(info.pbi_start_tvusec)"
    }

    private static func metadata(_ id: CGWindowID, pid: pid_t) -> [String: Any]? {
        let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow, id) as? [[String: Any]]
        guard let row = rows?.first, rows?.count == 1,
              row[kCGWindowOwnerPID as String] as? Int32 == pid,
              row[kCGWindowNumber as String] as? UInt32 == id,
              row[kCGWindowLayer as String] as? Int == 0,
              row[kCGWindowIsOnscreen as String] as? Bool == true else { return nil }
        return row
    }

    init?(_ filter: SCContentFilter) {
        guard filter.includedWindows.count == 1, let window = filter.includedWindows.first,
              let owner = window.owningApplication, window.windowLayer == 0,
              let app = NSRunningApplication(processIdentifier: owner.processID),
              app.bundleIdentifier == owner.bundleIdentifier, !owner.bundleIdentifier.isEmpty,
              let start = Self.instance(owner.processID),
              let row = Self.metadata(window.windowID, pid: owner.processID) else { return nil }
        var guest: SecCode?
        let attributes = [kSecGuestAttributePid as String: owner.processID] as CFDictionary
        guard SecCodeCopyGuestWithAttributes(nil, attributes, [], &guest) == errSecSuccess,
              let code = guest, SecCodeCheckValidity(code, [], nil) == errSecSuccess else { return nil }
        self.code = code
        self.filter = filter
        self.window = window
        self.process = app
        self.start = start
        self.initialTitle = row[kCGWindowName as String] as? String
        self.info = ["pid":owner.processID, "windowId":window.windowID,
                     "instance":start, "app":owner.applicationName,
                     "bundleId":owner.bundleIdentifier, "title":initialTitle ?? window.title ?? ""]
    }

    func valid() -> Bool {
        guard !process.isTerminated, Self.instance(process.processIdentifier) == start,
              let current = Self.metadata(window.windowID, pid:process.processIdentifier),
              SecCodeCheckValidity(code, [], nil) == errSecSuccess else { return false }
        return current[kCGWindowName as String] as? String == initialTitle
    }

    func capture() async throws -> String {
        guard valid() else { throw CocoaError(.userCancelled) }
        let size = filter.contentRect.size
        guard size.width >= 8, size.height >= 8 else { throw CocoaError(.userCancelled) }
        let scale = min(CGFloat(filter.pointPixelScale), 1600 / max(size.width, size.height))
        let config = SCStreamConfiguration()
        config.width = Int(size.width * scale)
        config.height = Int(size.height * scale)
        config.includeChildWindows = false
        config.ignoreShadowsSingleWindow = true
        config.showsCursor = false
        config.capturesAudio = false
        let frame = try await SCScreenshotManager.captureImage(contentFilter:filter, configuration:config)
        guard valid(),
              let data = NSBitmapImageRep(cgImage:frame).representation(using:.png, properties:[:]),
              data.count <= 8 * 1024 * 1024 else { throw CocoaError(.userCancelled) }
        return "data:image/png;base64," + data.base64EncodedString()
    }

    func hello() { reply(["target": info]) }
    func command(_ line: String) async {
        switch line {
        case "validate": reply(["valid":valid()])
        case "capture":
            do { reply(["image":try await capture()]) }
            catch { reply(["error":"capture"]) }
        default: exit(1)
        }
    }
}

func reply(_ fields: [String:Any]) {
    guard var data = try? JSONSerialization.data(withJSONObject:fields, options:[.withoutEscapingSlashes]) else { exit(1) }
    data.append(10)
    FileHandle.standardOutput.write(data)
}
