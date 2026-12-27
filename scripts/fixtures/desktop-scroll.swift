// Isolated AppKit scroll target. Both stdout and AX expose the actual clip-view offset.
import AppKit

final class ListContent: NSView {
    override var isFlipped: Bool { true }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let window = NSWindow(contentRect: NSRect(x:0,y:0,width:480,height:400),
                      styleMask:[.titled,.closable], backing:.buffered, defer:false)
window.title = "WorkDay Scroll Fixture"
window.isReleasedWhenClosed = false
let status = NSTextField(labelWithString:"测试偏移 0")
status.frame = NSRect(x:20,y:363,width:440,height:24)
let scroll = NSScrollView(frame:NSRect(x:0,y:0,width:480,height:345))
scroll.hasVerticalScroller = true
let list = ListContent(frame:NSRect(x:0,y:0,width:450,height:2400))
for i in 0..<40 {
    let row = NSTextField(labelWithString:"合成测试行 \(i+1)")
    row.frame = NSRect(x:20,y:CGFloat(i*60),width:400,height:32)
    list.addSubview(row)
}
scroll.documentView = list
window.contentView!.addSubview(status)
window.contentView!.addSubview(scroll)
window.center()
window.orderFrontRegardless()

func report() {
    let offset = Int(scroll.contentView.bounds.origin.y.rounded())
    status.stringValue = "测试偏移 \(offset)"
    print("{\"pid\":\(getpid()),\"windowId\":\(window.windowNumber),\"offset\":\(offset)}")
    fflush(stdout)
}
scroll.contentView.postsBoundsChangedNotifications = true
let observer = NotificationCenter.default.addObserver(forName:NSView.boundsDidChangeNotification,
                                                      object:scroll.contentView,queue:.main) { _ in report() }
report()
DispatchQueue.global().async {
    while readLine() != nil {}
    DispatchQueue.main.async { app.terminate(nil) }
}
DispatchQueue.main.asyncAfter(deadline:.now()+60) { app.terminate(nil) }
app.run()
