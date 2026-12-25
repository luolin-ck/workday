import Foundation
import Darwin
import PDFKit
import ImageIO
import CoreGraphics
import UniformTypeIdentifiers

struct AttachmentFailure: Error { let code: String }
func fail(_ code: String) throws -> Never { throw AttachmentFailure(code: code) }
func image(_ data: Data, local: Bool = false) throws -> [String: Any] {
    guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
          let type = CGImageSourceGetType(source) as String?,
          [UTType.png.identifier, UTType.jpeg.identifier, UTType.webP.identifier].contains(type),
          let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue,
          let height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue,
          width.isFinite, height.isFinite, width > 0, height > 0 else { try fail("INVALID") }
    guard width <= 40_000_000, height <= 40_000_000, width * height <= 40_000_000 else { try fail("LIMIT") }
    if local, let result = try thumbnail(source, type: type, edge: 2048) { return result }
    // A noisy PNG can exceed the model's per-image budget even at 2048 px.
    guard let result = try thumbnail(source, type: type, edge: local ? 768 : 2048) else { try fail("LIMIT") }
    return result
}
func thumbnail(_ source: CGImageSource, type: String, edge: Int) throws -> [String: Any]? {
    let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: edge, kCGImageSourceShouldCacheImmediately: true]
    guard let frame = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary), frame.width <= 2048, frame.height <= 2048 else { try fail("INVALID") }
    // Re-render into a new bitmap so embedded profiles, EXIF and source metadata are not copied.
    guard let context = CGContext(data: nil, width: frame.width, height: frame.height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { try fail("INVALID") }
    context.draw(frame, in: CGRect(x: 0, y: 0, width: frame.width, height: frame.height))
    guard let clean = context.makeImage() else { try fail("INVALID") }
    let mime = type == UTType.jpeg.identifier ? "image/jpeg" : "image/png"
    let encoded = NSMutableData()
    guard let target = CGImageDestinationCreateWithData(encoded, (mime == "image/jpeg" ? UTType.jpeg.identifier : UTType.png.identifier) as CFString, 1, nil) else { try fail("INVALID") }
    CGImageDestinationAddImage(target, clean, [kCGImageDestinationLossyCompressionQuality: 0.82] as CFDictionary)
    guard CGImageDestinationFinalize(target) else { try fail("INVALID") }
    guard encoded.length <= 4 * 1024 * 1024 else { return nil }
    return ["ok": true, "mime": mime, "data": (encoded as Data).base64EncodedString()]
}
func pdf(_ data: Data) throws -> [String: Any] {
    guard let document = PDFDocument(data: data) else { try fail("INVALID") }
    guard !document.isEncrypted else { try fail("ENCRYPTED") }
    guard document.pageCount > 0 else { try fail("NO_TEXT") }
    guard document.pageCount <= 50 else { try fail("LIMIT") }
    var text = ""
    for index in 0..<document.pageCount {
        let pageText = document.page(at: index)?.string ?? ""
        let addition = (index > 0 ? "\n\n" : "") + pageText
        guard text.utf16.count + addition.utf16.count <= 30000 else { try fail("LIMIT") }
        text += addition
    }
    guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { try fail("NO_TEXT") }
    return ["ok": true, "mime": "application/pdf", "text": text]
}
func pdfExcerpt(_ data: Data, offset: Int) throws -> [String: Any] {
    guard data.starts(with: "%PDF-".utf8), let document = PDFDocument(data: data) else { try fail("INVALID") }
    guard !document.isEncrypted else { try fail("ENCRYPTED") }
    let limit = 12_000
    var cursor = 0
    var units: [UInt16] = []
    var foundText = false
    for index in 0..<document.pageCount {
        try autoreleasepool {
            guard let page = document.page(at: index) else { try fail("INVALID") }
            let text = page.string ?? ""
            if !foundText && text.rangeOfCharacter(from: CharacterSet.whitespacesAndNewlines.inverted) != nil {
                foundText = true
            }
            // Preserve the legacy double-newline separators. One unit of lookahead distinguishes EOF.
            let part = (index == 0 ? "" : "\n\n") + text
            let count = part.utf16.count
            guard count <= Int.max - cursor else { try fail("LIMIT") }
            if cursor + count > offset && units.count <= limit {
                units.append(contentsOf: part.utf16.dropFirst(max(0, offset - cursor)).prefix(limit + 1 - units.count))
            }
            cursor += count
        }
        if units.count > limit && foundText { break }
    }
    guard foundText else { try fail("NO_TEXT") }
    guard offset <= cursor, units.first.map({ !UTF16.isTrailSurrogate($0) }) ?? true else { try fail("OFFSET") }
    let more = units.count > limit
    if more {
        units.removeLast()
        if let last = units.last, UTF16.isLeadSurrogate(last) { units.removeLast() }
    }
    let next: Any = more ? (offset + units.count) as Any : NSNull()
    return ["ok": true, "mime": "application/pdf", "text": String(decoding: units, as: UTF16.self), "nextOffset": next]
}

func localMedia(_ args: [String]) throws -> [String: Any] {
    guard args.count == 5, args[1] == "--local", ["pdf", "image"].contains(args[2]),
          let size = Int(args[3]), size > 0, let offset = Int(args[4]), offset >= 0,
          args[2] == "pdf" || offset == 0 else { try fail("INVALID") }
    let fd: Int32 = 3
    var info = stat()
    let flags = fcntl(fd, F_GETFL)
    guard flags >= 0, (flags & O_ACCMODE) == O_RDONLY, fstat(fd, &info) == 0,
          (info.st_mode & S_IFMT) == S_IFREG, info.st_size == size,
          let address = mmap(nil, size, PROT_READ, MAP_PRIVATE, fd, 0), address != MAP_FAILED else {
        try fail("INVALID")
    }
    let data = Data(bytesNoCopy: address, count: size, deallocator: .unmap)
    return try args[2] == "pdf" ? pdfExcerpt(data, offset: offset) : image(data, local: true)
}

func pastedMedia() throws -> [String: Any] {
    var input = Data()
    while true {
        let part = FileHandle.standardInput.readData(ofLength: 65536)
        if part.isEmpty { break }
        guard input.count + part.count <= 14 * 1024 * 1024 else { try fail("LIMIT") }
        input.append(part)
    }
    guard CommandLine.arguments.count == 1,
          let request = try JSONSerialization.jsonObject(with: input) as? [String: Any],
          Set(request.keys) == Set(["kind", "data"]),
          let kind = request["kind"] as? String, ["pdf", "image"].contains(kind),
          let encoded = request["data"] as? String, let data = Data(base64Encoded: encoded),
          data.count <= 10 * 1024 * 1024 else { try fail("INVALID") }
    return try kind == "pdf" ? pdf(data) : image(data)
}
do {
    let args = CommandLine.arguments
    let result = try args.count == 1 ? pastedMedia() : localMedia(args)
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]))
} catch {
    let result: [String: Any] = ["ok": false, "code": (error as? AttachmentFailure)?.code ?? "INVALID"]
    FileHandle.standardOutput.write((try? JSONSerialization.data(withJSONObject: result, options: [.sortedKeys])) ?? Data())
    exit(1)
}
