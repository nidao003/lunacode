import CryptoKit
import Foundation

public struct DeskFileChunk: Equatable, Sendable {
    public let transferId: String
    public let chunkIndex: UInt32
    public let payload: Data

    public init(transferId: String, chunkIndex: UInt32, payload: Data) {
        self.transferId = transferId
        self.chunkIndex = chunkIndex
        self.payload = payload
    }
}

public struct DeskActiveFileTransfer: Equatable, Sendable {
    public let transferId: String
    public let windowId: String
    public let kind: String // "image" | "file"
    public let fileName: String
    public let mimeType: String
    public let sizeBytes: Int
    public let sha256: String
    public let chunkSize: Int
    public let totalChunks: Int
}

public struct DeskFileTransferCompletion: Sendable {
    public let transfer: DeskActiveFileTransfer
    public let data: Data
    public let ok: Bool
    public let message: String
    public let fallbackSavedPath: String?
}

/// Binary framing codec + stateful resumable chunk receiver for the desk-file DataChannel.
/// Format: "LDF1" (4B) + transferIdLen (UInt16BE) + transferId (UTF-8) + chunkIndex (UInt32BE) + payload.
public final class FileTransferManager: @unchecked Sendable {
    private static let magic: [UInt8] = [0x4c, 0x44, 0x46, 0x31] // "LDF1"
    private static let stalePartMaxAgeSec: TimeInterval = 3_600

    private struct ReceiverState {
        var meta: DeskActiveFileTransfer
        var partURL: URL
        var receivedChunks: Int
    }

    private let stagingDir: URL
    private let lock = NSLock()
    private var active: [String: ReceiverState] = [:]

    public var onSendControlJson: ((Data) -> Void)?
    public var onFileCompleted: ((DeskActiveFileTransfer, Data) -> (ok: Bool, message: String, fallbackSavedPath: String?))?

    public init(stagingDir: URL? = nil) {
        let dir = stagingDir ?? FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".t3/userdata/lunacode/desk-transfers", isDirectory: true)
        self.stagingDir = dir
        Self.prepareStagingDir(dir)
        cleanupStaleParts()
    }

    private static func prepareStagingDir(_ dir: URL) {
        try? FileManager.default.createDirectory(
            at: dir,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
    }

    public static func encodeChunk(transferId: String, chunkIndex: UInt32, payload: Data) -> Data? {
        guard let idBytes = transferId.data(using: .utf8), !idBytes.isEmpty, idBytes.count <= 0xFFFF else {
            return nil
        }
        var out = Data(capacity: 10 + idBytes.count + payload.count)
        out.append(contentsOf: magic)
        var idLenBE = UInt16(idBytes.count).bigEndian
        out.append(Data(bytes: &idLenBE, count: 2))
        out.append(idBytes)
        var idxBE = chunkIndex.bigEndian
        out.append(Data(bytes: &idxBE, count: 4))
        out.append(payload)
        return out
    }

    public static func decodeChunk(_ data: Data) -> DeskFileChunk? {
        guard data.count >= 10 else { return nil }
        let bytes = [UInt8](data)
        guard bytes[0] == magic[0], bytes[1] == magic[1], bytes[2] == magic[2], bytes[3] == magic[3] else {
            return nil
        }
        let idLen = (Int(bytes[4]) << 8) | Int(bytes[5])
        guard idLen > 0, bytes.count >= 10 + idLen else { return nil }
        let idData = Data(bytes[6..<(6 + idLen)])
        guard let transferId = String(data: idData, encoding: .utf8) else { return nil }
        let idxOff = 6 + idLen
        let chunkIndex =
            (UInt32(bytes[idxOff]) << 24) |
            (UInt32(bytes[idxOff + 1]) << 16) |
            (UInt32(bytes[idxOff + 2]) << 8) |
            UInt32(bytes[idxOff + 3])
        let payload = Data(bytes[(10 + idLen)...])
        return DeskFileChunk(transferId: transferId, chunkIndex: chunkIndex, payload: payload)
    }

    public static func sha256Hex(_ data: Data) -> String {
        let digest = SHA256.hash(data: data)
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    public func sanitizeTransferId(_ raw: String) -> String? {
        let allowed = raw.unicodeScalars.filter { s in
            (s.value >= 0x30 && s.value <= 0x39) ||
            (s.value >= 0x41 && s.value <= 0x5A) ||
            (s.value >= 0x61 && s.value <= 0x7A) ||
            s == "-" || s == "_"
        }
        let cleaned = String(String.UnicodeScalarView(allowed))
        guard !cleaned.isEmpty, cleaned.count <= 96 else { return nil }
        return cleaned
    }

    public func cleanupStaleParts(now: Date = Date()) {
        let fm = FileManager.default
        guard let items = try? fm.contentsOfDirectory(
            at: stagingDir,
            includingPropertiesForKeys: [.contentModificationDateKey],
            options: [.skipsHiddenFiles]
        ) else {
            return
        }
        for url in items where url.pathExtension == "part" {
            let values = try? url.resourceValues(forKeys: [.contentModificationDateKey])
            if let modified = values?.contentModificationDate,
               now.timeIntervalSince(modified) > Self.stalePartMaxAgeSec {
                try? fm.removeItem(at: url)
            }
        }
    }

    public func handleMessage(data: Data, isBinary: Bool) {
        if isBinary {
            handleBinaryChunk(data)
        } else {
            handleControlText(data)
        }
    }

    private func handleControlText(_ data: Data) {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = obj["type"] as? String else {
            return
        }
        switch type {
        case "file.offer":
            handleOffer(obj)
        case "file.cancel":
            if let rawId = obj["transferId"] as? String, let tid = sanitizeTransferId(rawId) {
                cancelTransfer(transferId: tid)
            }
        default:
            break
        }
    }

    private func handleOffer(_ obj: [String: Any]) {
        guard let rawId = obj["transferId"] as? String,
              let transferId = sanitizeTransferId(rawId),
              let windowId = obj["windowId"] as? String,
              let rawFileName = obj["fileName"] as? String,
              let sizeBytes = obj["sizeBytes"] as? Int,
              let sha256 = obj["sha256"] as? String,
              let chunkSize = obj["chunkSize"] as? Int,
              let totalChunks = obj["totalChunks"] as? Int else {
            return
        }

        guard sizeBytes >= 0, sizeBytes <= DeskProtocol.maxFileTransferBytes else {
            sendControl([
                "type": "file.error",
                "transferId": transferId,
                "reason": "file_too_large",
            ])
            return
        }
        guard chunkSize > 0, chunkSize <= 262_144, totalChunks >= 0 else {
            sendControl([
                "type": "file.error",
                "transferId": transferId,
                "reason": "invalid_chunk_params",
            ])
            return
        }

        let safeName = DeskSecurity.sanitizeFileName(rawFileName)
        let kind = (obj["kind"] as? String) == "image" ? "image" : "file"
        let mimeType = (obj["mimeType"] as? String) ?? "application/octet-stream"
        let meta = DeskActiveFileTransfer(
            transferId: transferId,
            windowId: windowId,
            kind: kind,
            fileName: safeName,
            mimeType: mimeType,
            sizeBytes: sizeBytes,
            sha256: sha256.lowercased(),
            chunkSize: chunkSize,
            totalChunks: totalChunks
        )

        Self.prepareStagingDir(stagingDir)
        cleanupStaleParts()
        let partURL = stagingDir.appendingPathComponent("\(transferId).part")
        let fm = FileManager.default
        var resumeIndex = 0
        if fm.fileExists(atPath: partURL.path),
           let attrs = try? fm.attributesOfItem(atPath: partURL.path),
           let existingSize = attrs[.size] as? Int,
           existingSize > 0,
           existingSize <= sizeBytes,
           existingSize % chunkSize == 0 {
            resumeIndex = existingSize / chunkSize
        } else {
            try? fm.removeItem(at: partURL)
            fm.createFile(atPath: partURL.path, contents: Data(), attributes: [.posixPermissions: 0o600])
        }

        lock.lock()
        active[transferId] = ReceiverState(meta: meta, partURL: partURL, receivedChunks: resumeIndex)
        lock.unlock()

        sendControl([
            "type": "file.resume",
            "transferId": transferId,
            "nextChunkIndex": resumeIndex,
        ])

        if totalChunks == 0 && sizeBytes == 0 {
            finalizeTransfer(transferId: transferId)
        }
    }

    private func handleBinaryChunk(_ data: Data) {
        guard let chunk = Self.decodeChunk(data),
              let transferId = sanitizeTransferId(chunk.transferId) else {
            return
        }

        lock.lock()
        guard let state = active[transferId] else {
            lock.unlock()
            return
        }
        let expected = state.receivedChunks
        if Int(chunk.chunkIndex) < expected {
            // Already received duplicate chunk; re-ack gracefully.
            lock.unlock()
            sendControl([
                "type": "file.ack",
                "transferId": transferId,
                "receivedChunks": expected,
                "totalChunks": state.meta.totalChunks,
            ])
            return
        }
        if Int(chunk.chunkIndex) != expected {
            lock.unlock()
            sendControl([
                "type": "file.resume",
                "transferId": transferId,
                "nextChunkIndex": expected,
            ])
            return
        }
        let partURL = state.partURL
        lock.unlock()

        guard let handle = try? FileHandle(forWritingTo: partURL) else {
            abortTransfer(transferId: transferId, reason: "staging_write_failed")
            return
        }
        do {
            try handle.seekToEnd()
            try handle.write(contentsOf: chunk.payload)
            try handle.close()
        } catch {
            try? handle.close()
            abortTransfer(transferId: transferId, reason: "staging_write_failed")
            return
        }

        var finished = false
        var receivedNow = 0
        var totalChunks = 0
        lock.lock()
        if var latest = active[transferId], latest.receivedChunks == expected {
            latest.receivedChunks += 1
            receivedNow = latest.receivedChunks
            totalChunks = latest.meta.totalChunks
            active[transferId] = latest
            finished = receivedNow >= totalChunks
        }
        lock.unlock()

        if receivedNow > 0 && (receivedNow % 16 == 0 || finished) {
            sendControl([
                "type": "file.ack",
                "transferId": transferId,
                "receivedChunks": receivedNow,
                "totalChunks": totalChunks,
            ])
        }

        if finished {
            finalizeTransfer(transferId: transferId)
        }
    }

    private func finalizeTransfer(transferId: String) {
        lock.lock()
        guard let state = active.removeValue(forKey: transferId) else {
            lock.unlock()
            return
        }
        lock.unlock()

        defer {
            try? FileManager.default.removeItem(at: state.partURL)
        }

        guard let fileData = try? Data(contentsOf: state.partURL) else {
            sendControl([
                "type": "file.error",
                "transferId": transferId,
                "reason": "staging_read_failed",
            ])
            return
        }

        if fileData.count != state.meta.sizeBytes {
            sendControl([
                "type": "file.error",
                "transferId": transferId,
                "reason": "size_mismatch",
            ])
            return
        }

        let actualHash = Self.sha256Hex(fileData)
        guard actualHash == state.meta.sha256 else {
            sendControl([
                "type": "file.error",
                "transferId": transferId,
                "reason": "sha256_mismatch",
            ])
            return
        }

        let result = onFileCompleted?(state.meta, fileData) ?? (
            ok: true,
            message: "文件校验通过",
            fallbackSavedPath: nil
        )

        var completePayload: [String: Any] = [
            "type": "file.complete",
            "transferId": transferId,
            "ok": result.ok,
            "message": result.message,
            "sha256Verified": true,
        ]
        if let saved = result.fallbackSavedPath {
            completePayload["fallbackSavedPath"] = saved
        }
        sendControl(completePayload)
    }

    private func abortTransfer(transferId: String, reason: String) {
        lock.lock()
        let removed = active.removeValue(forKey: transferId)
        lock.unlock()
        if let removed {
            try? FileManager.default.removeItem(at: removed.partURL)
        }
        sendControl([
            "type": "file.error",
            "transferId": transferId,
            "reason": reason,
        ])
    }

    public func cancelTransfer(transferId: String) {
        lock.lock()
        let removed = active.removeValue(forKey: transferId)
        lock.unlock()
        if let removed {
            try? FileManager.default.removeItem(at: removed.partURL)
        }
    }

    public func cancelAll() {
        lock.lock()
        let entries = Array(active.values)
        active.removeAll()
        lock.unlock()
        for entry in entries {
            try? FileManager.default.removeItem(at: entry.partURL)
        }
    }

    private func sendControl(_ obj: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: obj) else { return }
        onSendControlJson?(data)
    }
}
