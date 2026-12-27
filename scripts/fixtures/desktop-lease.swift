// Test executable only. The shipping app compiles native/desktop-picker.swift instead.
// Accept a window belonging exclusively to scripts/fixtures/desktop-window.swift.
import AppKit
import ScreenCaptureKit

@main
struct SampleLease {
    @MainActor static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        Task { @MainActor in await run(); exit(0) }
        app.run()
    }
    @MainActor private static func run() async {
        guard #available(macOS 15.2, *),
              CommandLine.arguments.count == 3,
              let pid = pid_t(CommandLine.arguments[1]), pid > 0,
              let id = CGWindowID(CommandLine.arguments[2]), id > 0,
              let sample = NSRunningApplication(processIdentifier: pid),
              sample.bundleIdentifier == "org.test.pagesample" else {
            reply(["error":"fixture"])
            return
        }
        guard CGPreflightScreenCaptureAccess() else { reply(["error":"permission"]); return }
        guard let content = try? await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly:true),
              let window = content.windows.first(where: {
                  $0.windowID == id && $0.owningApplication?.processID == pid &&
                  $0.owningApplication?.bundleIdentifier == "org.test.pagesample" &&
                  $0.title == "WorkDay Test Packet"
              }) else { reply(["error":"target"]); return }
        let filter = SCContentFilter(desktopIndependentWindow:window)
        guard let lease = WindowLease(filter) else {
            reply(["error":"lease"])
            return
        }
        lease.hello()
        while let line = await Task.detached(operation: { readLine() }).value {
            await lease.command(line)
        }
    }
}
