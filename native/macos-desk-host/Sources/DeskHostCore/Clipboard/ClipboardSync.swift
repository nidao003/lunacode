import AppKit
import Foundation

public enum ClipboardPayload: Equatable, Sendable {
    case text(String)
    case imagePng(Data)
}

public enum ClipboardError: Error, Equatable, Sendable {
    case textTooLarge(actual: Int, limit: Int)
    case imageTooLarge(actual: Int, limit: Int)
    case unsupportedMimeType
}

public final class ClipboardSync: @unchecked Sendable {
    private let pasteboard: NSPasteboard
    private let lock = NSLock()
    private var lastObservedChangeCount: Int

    public init(pasteboard: NSPasteboard = .general) {
        self.pasteboard = pasteboard
        self.lastObservedChangeCount = pasteboard.changeCount
    }

    public func writeText(_ text: String) throws {
        let byteCount = text.utf8.count
        guard byteCount <= DeskProtocol.maxClipboardTextBytes else {
            throw ClipboardError.textTooLarge(actual: byteCount, limit: DeskProtocol.maxClipboardTextBytes)
        }
        pasteboard.clearContents()
        pasteboard.setString(text, forType: .string)
        lock.lock()
        lastObservedChangeCount = pasteboard.changeCount
        lock.unlock()
    }

    public func writeImagePng(_ data: Data) throws {
        guard data.count <= DeskProtocol.maxClipboardImageBytes else {
            throw ClipboardError.imageTooLarge(actual: data.count, limit: DeskProtocol.maxClipboardImageBytes)
        }
        pasteboard.clearContents()
        pasteboard.setData(data, forType: .png)
        lock.lock()
        lastObservedChangeCount = pasteboard.changeCount
        lock.unlock()
    }

    public func pollChangedText() -> String? {
        guard case .text(let text) = pollChangedPayload() else {
            return nil
        }
        return text
    }

    public func pollChangedPayload() -> ClipboardPayload? {
        lock.lock()
        let current = pasteboard.changeCount
        guard current != lastObservedChangeCount else {
            lock.unlock()
            return nil
        }
        lastObservedChangeCount = current
        lock.unlock()

        if let png = pasteboard.data(forType: .png), png.count <= DeskProtocol.maxClipboardImageBytes {
            return .imagePng(png)
        }
        if let tiff = pasteboard.data(forType: .tiff),
           let rep = NSBitmapImageRep(data: tiff),
           let png = rep.representation(using: .png, properties: [:]),
           png.count <= DeskProtocol.maxClipboardImageBytes {
            return .imagePng(png)
        }
        if let text = pasteboard.string(forType: .string),
           text.utf8.count <= DeskProtocol.maxClipboardTextBytes {
            return .text(text)
        }
        return nil
    }

    /// Saves current pasteboard items, executes an injection block, then restores the user's clipboard.
    public func withPreservedPasteboard<T>(_ body: () throws -> T) rethrows -> T {
        let savedItems: [[(NSPasteboard.PasteboardType, Data)]] = (pasteboard.pasteboardItems ?? []).map { item in
            item.types.compactMap { type in
                guard let data = item.data(forType: type) else { return nil }
                return (type, data)
            }
        }
        defer {
            pasteboard.clearContents()
            let restored = savedItems.map { entries -> NSPasteboardItem in
                let item = NSPasteboardItem()
                for (type, data) in entries {
                    item.setData(data, forType: type)
                }
                return item
            }
            if !restored.isEmpty {
                pasteboard.writeObjects(restored)
            }
            lock.lock()
            lastObservedChangeCount = pasteboard.changeCount
            lock.unlock()
        }
        return try body()
    }
}
