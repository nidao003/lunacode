import Foundation

public struct FalsePositiveStore: Codable, Sendable {
    public var countsByAppId: [String: Int]

    public init(countsByAppId: [String: Int] = [:]) {
        self.countsByAppId = countsByAppId
    }
}

/// Fused local task detector with >= 2s sustained debounce, strong-signal gate for
/// awaiting-approval, and local false-positive threshold elevation.
/// Never auto-approves anything.
public final class TaskDetector: @unchecked Sendable {
    private struct PendingTransition {
        let state: DeskAgentTaskState
        let sinceMs: Int64
    }

    private let lock = NSLock()
    private let baseDebounceMs: Int64
    private let storeURL: URL?
    private var falsePositives: FalsePositiveStore
    private var committed: [String: DeskAgentTaskState] = [:]
    private var pending: [String: PendingTransition] = [:]

    public init(baseDebounceMs: Int64 = 2_000, storeURL: URL? = nil) {
        self.baseDebounceMs = baseDebounceMs
        self.storeURL = storeURL
        if let url = storeURL,
           let data = try? Data(contentsOf: url),
           let decoded = try? JSONDecoder().decode(FalsePositiveStore.self, from: data) {
            self.falsePositives = decoded
        } else {
            self.falsePositives = FalsePositiveStore()
        }
    }

    public func debounceMs(for appId: DeskAgentAppId) -> Int64 {
        lock.lock()
        defer { lock.unlock() }
        let fpCount = Int64(falsePositives.countsByAppId[appId.rawValue] ?? 0)
        return baseDebounceMs + min(fpCount, 5) * 2_000
    }

    public func markFalsePositive(appId: DeskAgentAppId) {
        lock.lock()
        falsePositives.countsByAppId[appId.rawValue, default: 0] += 1
        let snapshot = falsePositives
        lock.unlock()

        if let url = storeURL, let data = try? JSONEncoder().encode(snapshot) {
            try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? data.write(to: url, options: .atomic)
        }
    }

    public func evaluate(
        windowId: String,
        appId: DeskAgentAppId,
        rawSignal: DetectedTaskSignal,
        nowMs: Int64
    ) -> DetectedTaskSignal {
        // Hard safety gate: awaiting-approval MUST have a strong signal.
        let gated: DetectedTaskSignal
        if rawSignal.state == .awaitingApproval && rawSignal.confidence != .strong {
            gated = DetectedTaskSignal(
                state: .asking,
                confidence: .weak,
                reason: rawSignal.reason ?? "弱信号降级为疑似提问",
                approvalSummary: nil
            )
        } else {
            gated = rawSignal
        }

        let requiredDebounce = debounceMs(for: appId)

        lock.lock()
        defer { lock.unlock() }

        let currentCommitted = committed[windowId] ?? .idleUnknown
        if gated.state == currentCommitted {
            pending.removeValue(forKey: windowId)
            return gated
        }

        if let p = pending[windowId], p.state == gated.state {
            if nowMs - p.sinceMs >= requiredDebounce {
                committed[windowId] = gated.state
                pending.removeValue(forKey: windowId)
                return gated
            }
            return DetectedTaskSignal(state: currentCommitted, confidence: .weak, reason: nil)
        }

        pending[windowId] = PendingTransition(state: gated.state, sinceMs: nowMs)
        return DetectedTaskSignal(state: currentCommitted, confidence: .weak, reason: nil)
    }
}
