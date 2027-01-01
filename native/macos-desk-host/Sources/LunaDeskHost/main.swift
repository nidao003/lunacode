import AppKit
import Darwin
import DeskHostCore
import Foundation
import WebRTC

func acquireSingleInstanceLock(lockPath: String) -> Int32? {
    let dir = URL(fileURLWithPath: lockPath).deletingLastPathComponent()
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let fd = open(lockPath, O_CREAT | O_RDWR, 0o600)
    guard fd >= 0 else { return nil }
    guard flock(fd, LOCK_EX | LOCK_NB) == 0 else {
        close(fd)
        return nil
    }
    return fd
}

let args = CommandLine.arguments

if args.contains("--print-permissions") {
    let perms = TCCProbe.currentStatus()
    let displayCount = TCCProbe.activeDisplayCount()
    let sm = HostStateMachine(deskEnabled: true, permissions: perms, displayCount: displayCount)
    let snap = sm.currentSnapshot()
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    if let data = try? encoder.encode(snap), let json = String(data: data, encoding: .utf8) {
        print(json)
    }
    exit(0)
}

func argValue(_ flag: String) -> String? {
    guard let idx = args.firstIndex(of: flag), idx + 1 < args.count else { return nil }
    return args[idx + 1]
}

let homeDir = FileManager.default.homeDirectoryForCurrentUser
let defaultStateDir = homeDir.appendingPathComponent(".t3/userdata/lunacode", isDirectory: true)
let ipcSocketPath = argValue("--ipc-socket") ?? defaultStateDir.appendingPathComponent("desk-host.sock").path
let lockPath = defaultStateDir.appendingPathComponent("desk-host.lock").path

guard let _ = acquireSingleInstanceLock(lockPath: lockPath) else {
    fputs("luna-desk-host is already running.\n", stderr)
    exit(0)
}

let logger = RedactedLogger.shared
let stateMachine = HostStateMachine(
    deskEnabled: args.contains("--enabled"),
    permissions: TCCProbe.currentStatus(),
    displayCount: TCCProbe.activeDisplayCount()
)
let falsePositiveStoreUrl = defaultStateDir.appendingPathComponent("desk-false-positives.json")
let runtime = DeskHostRuntime(
    stateMachine: stateMachine,
    taskDetector: TaskDetector(baseDebounceMs: 2_000, storeURL: falsePositiveStoreUrl),
    terminalLogTailEnabled: args.contains("--terminal-log-tail"),
    logger: logger
)

if let connectUrl = argValue("--connect-url"),
   let envId = argValue("--env-id"),
   let token = argValue("--token") {
    runtime.startHeartbeatLoop(connectBaseUrl: connectUrl, environmentId: envId, bearerToken: token)
}

let encoder = JSONEncoder()
encoder.outputFormatting = [.sortedKeys]

let ipcServer = LocalIpcServer(socketPath: ipcSocketPath) { raw in
    let cmdObj = raw.data(using: .utf8).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    let cmd = (cmdObj?["cmd"] as? String) ?? (raw == "status" ? "status" : "")

    switch cmd {
    case "status":
        let snap = stateMachine.update(
            permissions: TCCProbe.currentStatus(),
            displayCount: TCCProbe.activeDisplayCount()
        )
        if let data = try? encoder.encode(snap),
           var obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
            obj["connectConfigured"] = runtime.isConnectConfigured()
            obj["pid"] = Int(getpid())
            if let merged = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]),
               let json = String(data: merged, encoding: .utf8) {
                return json
            }
        }
    case "request-permission":
        let target = (cmdObj?["target"] as? String) ?? "screen"
        DispatchQueue.main.async {
            if target == "accessibility" {
                TCCProbe.requestAccessibility()
            } else {
                _ = TCCProbe.requestScreenRecording()
            }
        }
        return "{\"ok\":true,\"target\":\"\(target)\"}"
    case "open-permission-settings":
        let target = (cmdObj?["target"] as? String) ?? "screen"
        DispatchQueue.main.async {
            if target == "accessibility" {
                TCCProbe.openAccessibilitySettings()
            } else {
                TCCProbe.openScreenRecordingSettings()
            }
        }
        return "{\"ok\":true,\"target\":\"\(target)\"}"
    case "shutdown":
        runtime.stopActiveSession(reason: "ipc_shutdown")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) {
            exit(0)
        }
        return "{\"ok\":true,\"shuttingDown\":true}"
    case "set-enabled":
        let enabled = (cmdObj?["enabled"] as? Bool) ?? false
        let snap = stateMachine.update(deskEnabled: enabled)
        if let data = try? encoder.encode(snap), let json = String(data: data, encoding: .utf8) {
            return json
        }
    case "set-config":
        let enabled = (cmdObj?["enabled"] as? Bool) ?? false
        if let tail = cmdObj?["terminalLogTailEnabled"] as? Bool {
            runtime.setTerminalLogTailEnabled(tail)
        }
        let snap = stateMachine.update(deskEnabled: enabled)
        if let data = try? encoder.encode(snap), let json = String(data: data, encoding: .utf8) {
            return json
        }
    case "windows":
        if let data = try? encoder.encode(runtime.cachedWindows()), let json = String(data: data, encoding: .utf8) {
            return json
        }
    case "join-session":
        guard let sessionId = cmdObj?["sessionId"] as? String,
              let wsUrlStr = cmdObj?["signalWsUrl"] as? String,
              let wsUrl = URL(string: wsUrlStr) else {
            return "{\"ok\":false,\"error\":\"invalid_join_payload\"}"
        }
        let viewerLabel = (cmdObj?["viewerLabel"] as? String) ?? "Remote viewer"
        let targetWindowId = cmdObj?["windowId"] as? String
        var iceServers: [RTCIceServer] = []
        if let rawServers = cmdObj?["iceServers"] as? [[String: Any]] {
            for s in rawServers {
                if let urls = s["urls"] as? [String] {
                    if let user = s["username"] as? String, let cred = s["credential"] as? String {
                        iceServers.append(RTCIceServer(urlStrings: urls, username: user, credential: cred))
                    } else {
                        iceServers.append(RTCIceServer(urlStrings: urls))
                    }
                }
            }
        }
        runtime.joinSession(
            sessionId: sessionId,
            signalWsUrl: wsUrl,
            iceServers: iceServers,
            viewerLabel: viewerLabel,
            targetWindowId: targetWindowId
        )
        return "{\"ok\":true,\"sessionId\":\"\(sessionId)\"}"
    case "stop-session":
        let reason = (cmdObj?["reason"] as? String) ?? "ipc_stop"
        runtime.stopActiveSession(reason: reason)
        return "{\"ok\":true}"
    case "configure-connect":
        guard let connectUrl = cmdObj?["connectUrl"] as? String,
              let envId = cmdObj?["environmentId"] as? String,
              let bearerToken = cmdObj?["bearerToken"] as? String else {
            return "{\"ok\":false,\"error\":\"invalid_connect_payload\"}"
        }
        runtime.configureConnect(baseUrl: connectUrl, environmentId: envId, bearerToken: bearerToken)
        return "{\"ok\":true}"
    default:
        break
    }
    return "{\"ok\":true,\"protocol\":\"\(DeskProtocol.version)\"}"
}

do {
    try ipcServer.start()
    logger.log("INFO", "host_started", meta: ["ipc": ipcSocketPath])
} catch {
    logger.log("ERROR", "ipc_start_failed", meta: ["error": error.localizedDescription])
    exit(1)
}

let dnc = DistributedNotificationCenter.default()
dnc.addObserver(forName: NSNotification.Name("com.apple.screenIsLocked"), object: nil, queue: .main) { _ in
    _ = stateMachine.update(isLocked: true)
    logger.log("INFO", "screen_locked")
}
dnc.addObserver(forName: NSNotification.Name("com.apple.screenIsUnlocked"), object: nil, queue: .main) { _ in
    _ = stateMachine.update(permissions: TCCProbe.currentStatus(), displayCount: TCCProbe.activeDisplayCount(), isLocked: false)
    logger.log("INFO", "screen_unlocked")
}

NSWorkspace.shared.notificationCenter.addObserver(
    forName: NSWorkspace.willSleepNotification,
    object: nil,
    queue: .main
) { _ in
    _ = stateMachine.update(isSleeping: true)
}
NSWorkspace.shared.notificationCenter.addObserver(
    forName: NSWorkspace.didWakeNotification,
    object: nil,
    queue: .main
) { _ in
    _ = stateMachine.update(permissions: TCCProbe.currentStatus(), displayCount: TCCProbe.activeDisplayCount(), isSleeping: false)
}

signal(SIGTERM) { _ in exit(0) }
signal(SIGINT) { _ in exit(0) }

RunLoop.main.run()
