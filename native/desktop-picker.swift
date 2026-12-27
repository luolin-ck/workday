import AppKit
import ScreenCaptureKit

@available(macOS 15.2, *)
final class Picker: NSObject, SCContentSharingPickerObserver {
    private var lease: WindowLease?
    func start() {
        let picker = SCContentSharingPicker.shared
        var config = SCContentSharingPickerConfiguration()
        config.allowedPickerModes = [.singleWindow]
        config.excludedBundleIDs = ["local.workday.desktop", "com.github.Electron"]
        config.allowsChangingSelectedContent = false
        picker.defaultConfiguration = config
        picker.add(self)
        picker.isActive = true
        picker.present(using:.window)
        // Read on a background queue so the macOS picker can run on the main thread.
        DispatchQueue.global().async {
            while let line = readLine() {
                let done = DispatchSemaphore(value:0)
                Task { @MainActor in
                    guard let lease = self.lease else { exit(1) }
                    await lease.command(line)
                    done.signal()
                }
                done.wait()
            }
            exit(0)
        }
    }
    func contentSharingPicker(_ picker: SCContentSharingPicker, didUpdateWith filter: SCContentFilter, for stream: SCStream?) {
        DispatchQueue.main.async {
            guard self.lease == nil, let chosen = WindowLease(filter) else { reply(["error":"target"]); exit(1) }
            self.lease = chosen
            chosen.hello()
        }
    }
    func contentSharingPicker(_ picker: SCContentSharingPicker, didCancelFor stream: SCStream?) {
        reply(["error":"cancel"])
        exit(0)
    }
    func contentSharingPickerStartDidFailWithError(_ error: Error) {
        reply(["error":"picker"])
        exit(1)
    }
}

@main
struct Main {
    static func main() {
        guard #available(macOS 15.2, *) else { reply(["error":"version"]); return }
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let delegate = Picker()
        DispatchQueue.main.async { delegate.start() }
        withExtendedLifetime(delegate) { app.run() }
    }
}
