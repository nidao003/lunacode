import Foundation

/// Writes metadata-only rotating logs under ~/Library/Logs/LunaCodeDesk/desk-host.log.
/// Never pass credentials, clipboard data, screenshots, or conversation content to log().
public final class RedactedLogger: @unchecked Sendable {
    public static let shared = RedactedLogger()

    private let lock = NSLock()
    private let fileURL: URL
    private let maxBytes: UInt64 = 5 * 1024 * 1024

    public init(directoryURL: URL? = nil) {
        let baseDir = directoryURL ?? FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Logs/LunaCodeDesk", isDirectory: true)
        try? FileManager.default.createDirectory(at: baseDir, withIntermediateDirectories: true)
        self.fileURL = baseDir.appendingPathComponent("desk-host.log")
    }

    public func log(_ level: String, _ event: String, meta: [String: String] = [:]) {
        let sanitizedMeta = meta
            .filter { key, _ in
                let lower = key.lowercased()
                return !lower.contains("secret") && !lower.contains("token") && !lower.contains("credential") && !lower.contains("clipboard") && !lower.contains("content") && !lower.contains("prompt")
            }
            .sorted(by: { $0.key < $1.key })
            .map { "\($0.key)=\($0.value.replacingOccurrences(of: "\n", with: " "))" }
            .joined(separator: " ")
        let ts = ISO8601DateFormatter().string(from: Date())
        let line = "[\(ts)] [\(level)] \(event)\(sanitizedMeta.isEmpty ? "" : " \(sanitizedMeta)")\n"

        lock.lock()
        defer { lock.unlock() }
        rotateIfNeeded()
        if let data = line.data(using: .utf8) {
            if FileManager.default.fileExists(atPath: fileURL.path),
               let handle = try? FileHandle(forWritingTo: fileURL) {
                defer { try? handle.close() }
                _ = try? handle.seekToEnd()
                try? handle.write(contentsOf: data)
            } else {
                try? data.write(to: fileURL, options: .atomic)
            }
        }
    }

    private func rotateIfNeeded() {
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: fileURL.path),
              let size = attrs[.size] as? UInt64,
              size >= maxBytes else {
            return
        }
        let backupURL = fileURL.deletingLastPathComponent().appendingPathComponent("desk-host.log.1")
        try? FileManager.default.removeItem(at: backupURL)
        try? FileManager.default.moveItem(at: fileURL, to: backupURL)
    }
}
