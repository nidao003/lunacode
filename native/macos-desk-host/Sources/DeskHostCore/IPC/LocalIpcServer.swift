import Darwin
import Foundation

/// Minimal 0600 Unix domain socket IPC server for Electron control messages.
/// Never carries video frames, screenshots, clipboard data, or conversation content.
public final class LocalIpcServer: @unchecked Sendable {
    private let socketPath: String
    private var serverFd: Int32 = -1
    private var running = false
    private let queue = DispatchQueue(label: "com.nidao003.lunacode.deskhost.ipc")
    private let handler: (String) -> String

    public init(socketPath: String, handler: @escaping (String) -> String) {
        self.socketPath = socketPath
        self.handler = handler
    }

    public func start() throws {
        let dir = URL(fileURLWithPath: socketPath).deletingLastPathComponent()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        unlink(socketPath)

        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else {
            throw NSError(domain: "LocalIpcServer", code: Int(errno))
        }
        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let bytes = socketPath.utf8CString
        guard bytes.count <= MemoryLayout.size(ofValue: addr.sun_path) else {
            close(fd)
            throw NSError(domain: "LocalIpcServer", code: Int(ENAMETOOLONG))
        }
        withUnsafeMutableBytes(of: &addr.sun_path) { buf in
            bytes.withUnsafeBytes { src in
                buf.copyMemory(from: src)
            }
        }
        let bindResult = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                bind(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        guard bindResult == 0 else {
            close(fd)
            throw NSError(domain: "LocalIpcServer", code: Int(errno))
        }
        chmod(socketPath, 0o600)
        guard listen(fd, 8) == 0 else {
            close(fd)
            throw NSError(domain: "LocalIpcServer", code: Int(errno))
        }

        serverFd = fd
        running = true
        queue.async { [weak self] in
            self?.acceptLoop()
        }
    }

    public func stop() {
        running = false
        if serverFd >= 0 {
            close(serverFd)
            serverFd = -1
        }
        unlink(socketPath)
    }

    private func acceptLoop() {
        while running {
            let clientFd = accept(serverFd, nil, nil)
            if clientFd < 0 {
                if !running { break }
                continue
            }
            var buffer = [UInt8](repeating: 0, count: 65_536)
            let count = read(clientFd, &buffer, buffer.count)
            if count > 0 {
                let req = String(bytes: buffer[0..<count], encoding: .utf8)?
                    .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                let resp = handler(req) + "\n"
                resp.withCString { ptr in
                    _ = write(clientFd, ptr, strlen(ptr))
                }
            }
            close(clientFd)
        }
    }
}
