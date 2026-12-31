import AppKit
import ScreenCaptureKit
import Security
import Vision

// Process exactly the user-reviewed PNG carried on the private pipe, not a
// second capture. Vision coordinates are bottom-left, the reviewed PNG is top-left.
private struct RecognizedLine: Sendable {
    let text: String
    let x, y, width, height: Int
    var fields: [String: Any] { ["text":text, "x":x, "y":y, "width":width, "height":height] }
}

private func recognizeCrop(_ input: String) throws -> [RecognizedLine] {
    let prefix = "data:image/png;base64,"
    guard input.hasPrefix(prefix), input.utf8.count <= 12 * 1024 * 1024,
          let data = Data(base64Encoded:String(input.dropFirst(prefix.count))),
          let source = CGImageSourceCreateWithData(data as CFData,nil),
          let image = CGImageSourceCreateImageAtIndex(source,0,nil),
          image.width <= 1600, image.height <= 1600 else { throw CocoaError(.fileReadCorruptFile) }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["zh-Hans","en-US"]
    request.usesLanguageCorrection = false
    request.preferBackgroundProcessing = true
    try VNImageRequestHandler(cgImage:image,options:[:]).perform([request])
    guard let observations = request.results, observations.count <= 400 else { throw CocoaError(.fileReadTooLarge) }
    let width = CGFloat(image.width), height = CGFloat(image.height)
    return try observations.compactMap { line in
        guard let best = line.topCandidates(1).first, !best.string.isEmpty else { return nil }
        guard best.string.utf16.count <= 1024 else { throw CocoaError(.fileReadTooLarge) }
        let box = line.boundingBox
        let x = max(0,Int(floor(box.minX * width))), y = max(0,Int(floor((1 - box.maxY) * height)))
        let right = min(image.width,Int(ceil(box.maxX * width)))
        let bottom = min(image.height,Int(ceil((1 - box.minY) * height)))
        guard x < right, y < bottom else { throw CocoaError(.fileReadCorruptFile) }
        return RecognizedLine(text:best.string,x:x,y:y,width:right-x,height:bottom-y)
    }
}

// Only the system picker can create this process's filter. Never accept a window ID from JavaScript.
@available(macOS 15.2, *)
@MainActor
final class WindowLease {
    private let filter: SCContentFilter
    private let window: SCWindow
    private let process: NSRunningApplication
    private let start: String
    private let info: [String: Any]
    private let code: SecCode
    private let initialTitle: String?
    private let bounds: CGRect
    private var armedAt: TimeInterval?
    private var pointer = CGPoint.zero
    private var timer: Timer?
    private var stopped = false
    private var search: (String, AXUIElement)?
    private var marker: NSPanel?
    private var markerArea: CGRect?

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

    private static func rect(_ row: [String:Any]) -> CGRect? {
        guard let bounds = row[kCGWindowBounds as String] as? [String:Any] else { return nil }
        return CGRect(dictionaryRepresentation:bounds as CFDictionary)
    }

    init?(_ filter: SCContentFilter) {
        guard filter.includedWindows.count == 1, let window = filter.includedWindows.first,
              let owner = window.owningApplication, window.windowLayer == 0,
              let app = NSRunningApplication(processIdentifier: owner.processID),
              app.bundleIdentifier == owner.bundleIdentifier, !owner.bundleIdentifier.isEmpty,
              let start = Self.instance(owner.processID),
              let row = Self.metadata(window.windowID, pid: owner.processID),
              let frame = Self.rect(row), frame.width > 0, frame.height > 0 else { return nil }
        var guest: SecCode?
        let attributes = [kSecGuestAttributePid as String: owner.processID] as CFDictionary
        guard SecCodeCopyGuestWithAttributes(nil, attributes, [], &guest) == errSecSuccess,
              let code = guest, SecCodeCheckValidity(code, [], nil) == errSecSuccess else { return nil }
        self.bounds = frame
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
        guard !stopped, !process.isTerminated, Self.instance(process.processIdentifier) == start,
              let current = Self.metadata(window.windowID, pid:process.processIdentifier),
              SecCodeCheckValidity(code, [], nil) == errSecSuccess else { return false }
        return Self.rect(current) == bounds && current[kCGWindowName as String] as? String == initialTitle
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

    // Only monitor whether physical input occurred. No key, character,
    // clipboard, screenshot or other application's event body is recorded.
    private func takenOver() -> Bool {
        guard let since = armedAt else { return false }
        let elapsed = ProcessInfo.processInfo.systemUptime - since
        let events: [CGEventType] = [.leftMouseDown,.rightMouseDown,.otherMouseDown,
                                     .leftMouseDragged,.rightMouseDragged,.keyDown,.scrollWheel]
        if events.contains(where:{ CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType:$0) < elapsed }) {
            return true
        }
        let here = NSEvent.mouseLocation
        return hypot(here.x - pointer.x, here.y - pointer.y) > 14
    }

    private func stop() {
        guard !stopped else { return }
        stopped = true
        search = nil
        pause()
        reply(["interrupted":true])
    }

    private func pause() {
        armedAt = nil
        timer?.invalidate()
        timer = nil
        marker?.orderOut(nil)
        marker = nil
        markerArea = nil
    }

    private func arm() {
        pause()
        pointer = NSEvent.mouseLocation
        armedAt = ProcessInfo.processInfo.systemUptime
        timer = Timer.scheduledTimer(withTimeInterval:0.12, repeats:true) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.armedAt != nil else { return }
                if self.takenOver() || !self.valid() { self.stop() }
                else if let area = self.markerArea, !self.uncovered(area) { self.stop() }
            }
        }
    }

    // Never draw a guide over an unrelated window. The panel does not take
    // focus and cannot receive mouse input. The picker filter excludes it.
    private func uncovered(_ area: CGRect) -> Bool {
        guard let windows = CGWindowListCopyWindowInfo([.optionOnScreenAboveWindow,.excludeDesktopElements],
                                                       window.windowID) as? [[String:Any]] else { return false }
        for row in windows {
            if row[kCGWindowOwnerPID as String] as? Int32 == getpid() { continue }
            guard let other = Self.rect(row) else { return false }
            if area.intersects(other) { return false }
        }
        return true
    }

    private func mark(_ rect: [String:Double]) async -> Bool {
        guard armedAt != nil, valid(), !takenOver(), let screen = NSScreen.screens.first,
              let x = rect["x"], let y = rect["y"], let w = rect["width"], let h = rect["height"],
              x >= 0, y >= 0, w > 0, h > 0, x+w <= 1, y+h <= 1 else { return false }
        let area = CGRect(x:bounds.minX + x*bounds.width, y:bounds.minY + y*bounds.height,
                          width:w*bounds.width, height:h*bounds.height)
        guard uncovered(area) else { return false }
        let panel = NSPanel(contentRect:NSRect(x:area.minX,y:screen.frame.maxY-area.maxY,
                                               width:area.width,height:area.height),
                            styleMask:[.borderless,.nonactivatingPanel],backing:.buffered,defer:false)
        panel.ignoresMouseEvents = true
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hidesOnDeactivate = false
        panel.hasShadow = false
        panel.level = .floating
        panel.contentView?.wantsLayer = true
        panel.contentView?.layer?.cornerRadius = 5
        panel.contentView?.layer?.borderWidth = 2
        panel.contentView?.layer?.borderColor = NSColor.labelColor.cgColor
        panel.contentView?.layer?.backgroundColor = NSColor.labelColor.withAlphaComponent(0.12).cgColor
        marker = panel
        markerArea = area
        panel.orderFrontRegardless()
        try? await Task.sleep(nanoseconds:1_800_000_000)
        panel.orderOut(nil)
        marker = nil
        markerArea = nil
        return valid() && !takenOver()
    }

    private func value(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
        var result: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, attribute as CFString, &result) == .success else { return nil }
        return result
    }

    private func element(_ source: AXUIElement, _ attribute: String) -> AXUIElement? {
        guard let item = value(source,attribute), CFGetTypeID(item) == AXUIElementGetTypeID() else { return nil }
        return (item as! AXUIElement)
    }

    private func selectedWindow(_ candidate: AXUIElement) -> Bool {
        guard let title = initialTitle, !title.isEmpty, value(candidate,kAXTitleAttribute) as? String == title,
              let pos = value(candidate,kAXPositionAttribute), CFGetTypeID(pos) == AXValueGetTypeID(),
              let size = value(candidate,kAXSizeAttribute), CFGetTypeID(size) == AXValueGetTypeID() else { return false }
        var origin = CGPoint.zero
        var dimensions = CGSize.zero
        guard AXValueGetValue(pos as! AXValue,.cgPoint,&origin),
              AXValueGetValue(size as! AXValue,.cgSize,&dimensions) else { return false }
        return CGRect(origin:origin,size:dimensions) == bounds
    }

    // Pilot policy: only the signed system Preview's focused, empty,
    // writable search box. Never synthesize keys or use the clipboard.
    private func focusedSearch() -> AXUIElement? {
        guard armedAt != nil, valid(), !takenOver(), process.bundleIdentifier == "com.apple.Preview",
              let url = process.bundleURL, url.path == "/System/Applications/Preview.app",
              Bundle(url:url)?.object(forInfoDictionaryKey:"CFBundleVersion") as? String == "1147.1.10",
              AXIsProcessTrusted() else { return nil }
        let app = AXUIElementCreateApplication(process.processIdentifier)
        AXUIElementSetMessagingTimeout(app,0.4)
        guard let field = element(app,kAXFocusedUIElementAttribute),
              let owner = element(field,kAXWindowAttribute),
              let windows = value(app,kAXWindowsAttribute) as? [AXUIElement],
              windows.filter(selectedWindow).count == 1, selectedWindow(owner),
              let focus = element(app,kAXFocusedWindowAttribute), CFEqual(owner,focus),
              let role = value(field,kAXRoleAttribute) as? String,
              role == "AXSearchField" || (role == kAXTextFieldRole && value(field,kAXSubroleAttribute) as? String == "AXSearchField"),
              value(field,kAXEnabledAttribute) as? Bool == true,
              value(field,kAXFocusedAttribute) as? Bool == true,
              value(field,kAXValueAttribute) as? String == "" else { return nil }
        var writable = DarwinBoolean(false)
        guard AXUIElementIsAttributeSettable(field,kAXValueAttribute as CFString,&writable) == .success,
              writable.boolValue else { return nil }
        return field
    }

    private func insertSearch(_ id: String, text: String) -> String {
        let previous = search
        search = nil
        guard let previous, previous.0 == id, !text.isEmpty, text.utf16.count <= 120,
              text.rangeOfCharacter(from:.controlCharacters.union(.newlines)) == nil,
              let current = focusedSearch(), CFEqual(current,previous.1), valid(), !takenOver() else { return "refused" }
        guard AXUIElementSetAttributeValue(current,kAXValueAttribute as CFString,text as CFString) == .success,
              valid(), !takenOver(), let actual = value(current,kAXValueAttribute) as? String,
              actual.utf16.elementsEqual(text.utf16) else { return "unknown" }
        return "verified"
    }

    func hello() { reply(["target": info]) }
    func command(_ line: String) async {
        if takenOver() { stop(); return }
        if stopped { reply(["error":"target"]); return }
        switch line {
        case "arm":
            guard valid() else { reply(["valid":false]); return }
            arm()
            reply(["valid":true])
        case "pause": pause(); reply(["valid":valid()])
        case "search-field":
            search = focusedSearch().map { (UUID().uuidString,$0) }
            if let search { reply(["field":search.0]) } else { reply([:]) }
        case "validate": reply(["valid":valid()])
        case "capture":
            do { reply(["image":try await capture()]) }
            catch { reply(["error":"capture"]) }
        default:
            guard let request = try? JSONSerialization.jsonObject(with:Data(line.utf8)) as? [String:Any] else { exit(1) }
            if request["op"] as? String == "mark", let rect = request["rect"] as? [String:Double] {
                reply(["marked":await mark(rect)])
            } else if request["op"] as? String == "readText", let image = request["image"] as? String {
                guard armedAt != nil, valid() else { reply(["error":"target"]); return }
                do {
                    // Keep the main actor available for the takeover monitor.
                    let lines = try await Task.detached { try recognizeCrop(image) }.value
                    guard valid(), !takenOver() else { stop(); return }
                    reply(["lines":lines.map(\.fields)])
                } catch { reply(["error":"capture"]) }
            } else if request["op"] as? String == "search", let id = request["id"] as? String,
                      let text = request["text"] as? String {
                reply(["status":insertSearch(id,text:text)])
            } else { exit(1) }
        }
    }
}

func reply(_ fields: [String:Any]) {
    guard var data = try? JSONSerialization.data(withJSONObject:fields, options:[.withoutEscapingSlashes]) else { exit(1) }
    data.append(10)
    FileHandle.standardOutput.write(data)
}
