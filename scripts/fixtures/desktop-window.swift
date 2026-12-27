// Real AppKit target with no accounts, network, file access or system actions.
// Usage: swiftc scripts/fixtures/desktop-window.swift -o <temporary path>
import AppKit
let app = NSApplication.shared
final class Pages: NSObject {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 460, height: 240),
                          styleMask: [.titled, .closable], backing: .buffered, defer: false)
    let label = NSTextField(labelWithString: "样本第 1 页")
    var page = 1
    func show() {
        window.title = "WorkDay Test Packet"
        window.isReleasedWhenClosed = false
        let next = NSButton(title: "下一页", target: self, action: #selector(turn))
        next.setAccessibilityLabel("下一页")
        next.frame = NSRect(x: 170, y: 36, width: 120, height: 36)
        label.frame = NSRect(x: 60, y: 125, width: 340, height: 48)
        label.alignment = .center
        label.font = .systemFont(ofSize: 24)
        window.contentView!.addSubview(label)
        window.contentView!.addSubview(next)
        window.center()
        window.orderFrontRegardless()
        report()
    }
    @objc func turn() {
        page += 1
        label.stringValue = "样本第 \(page) 页"
        report()
    }
    func report() {
        print("{\"pid\":\(getpid()),\"windowId\":\(window.windowNumber),\"page\":\(page)}")
        fflush(stdout)
    }
}
app.setActivationPolicy(.regular)
let pages = Pages()
pages.show()
DispatchQueue.global().async {
    while readLine() != nil {}
    DispatchQueue.main.async { app.terminate(nil) }
}
DispatchQueue.main.asyncAfter(deadline:.now()+180) { app.terminate(nil) }
app.run()
