import Foundation

public struct HostStateSnapshot: Codable, Equatable, Sendable {
    public let state: DeskHostState
    public let reasonCode: DeskHostReasonCode?
    public let permissions: TCCPermissionStatus
    public let displayCount: Int
    public let isLocked: Bool
    public let isSleeping: Bool
    public let deskEnabled: Bool
    public let activeSessionId: String?
    public let updatedAtMs: Int64

    public init(
        state: DeskHostState,
        reasonCode: DeskHostReasonCode?,
        permissions: TCCPermissionStatus,
        displayCount: Int,
        isLocked: Bool,
        isSleeping: Bool,
        deskEnabled: Bool,
        activeSessionId: String?,
        updatedAtMs: Int64
    ) {
        self.state = state
        self.reasonCode = reasonCode
        self.permissions = permissions
        self.displayCount = displayCount
        self.isLocked = isLocked
        self.isSleeping = isSleeping
        self.deskEnabled = deskEnabled
        self.activeSessionId = activeSessionId
        self.updatedAtMs = updatedAtMs
    }
}

public final class HostStateMachine: @unchecked Sendable {
    private let lock = NSLock()
    private var deskEnabled: Bool
    private var permissions: TCCPermissionStatus
    private var displayCount: Int
    private var isLocked: Bool
    private var isSleeping: Bool
    private var waitingConsent: Bool
    private var connecting: Bool
    private var liveSessionId: String?
    private var explicitError: Bool
    private var lastSnapshot: HostStateSnapshot

    public var onChange: ((HostStateSnapshot) -> Void)?

    public init(
        deskEnabled: Bool = false,
        permissions: TCCPermissionStatus = TCCPermissionStatus(screenRecording: false, accessibility: false),
        displayCount: Int = 1,
        nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000)
    ) {
        self.deskEnabled = deskEnabled
        self.permissions = permissions
        self.displayCount = displayCount
        self.isLocked = false
        self.isSleeping = false
        self.waitingConsent = false
        self.connecting = false
        self.liveSessionId = nil
        self.explicitError = false
        self.lastSnapshot = Self.computeSnapshot(
            deskEnabled: deskEnabled,
            permissions: permissions,
            displayCount: displayCount,
            isLocked: false,
            isSleeping: false,
            waitingConsent: false,
            connecting: false,
            liveSessionId: nil,
            explicitError: false,
            nowMs: nowMs
        )
    }

    public func currentSnapshot() -> HostStateSnapshot {
        lock.lock()
        defer { lock.unlock() }
        return lastSnapshot
    }

    public func update(
        deskEnabled: Bool? = nil,
        permissions: TCCPermissionStatus? = nil,
        displayCount: Int? = nil,
        isLocked: Bool? = nil,
        isSleeping: Bool? = nil,
        waitingConsent: Bool? = nil,
        connecting: Bool? = nil,
        liveSessionId: String?? = nil,
        explicitError: Bool? = nil,
        nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000)
    ) -> HostStateSnapshot {
        lock.lock()
        if let v = deskEnabled { self.deskEnabled = v }
        if let v = permissions { self.permissions = v }
        if let v = displayCount { self.displayCount = v }
        if let v = isLocked { self.isLocked = v }
        if let v = isSleeping { self.isSleeping = v }
        if let v = waitingConsent { self.waitingConsent = v }
        if let v = connecting { self.connecting = v }
        if let v = liveSessionId { self.liveSessionId = v }
        if let v = explicitError { self.explicitError = v }

        let next = Self.computeSnapshot(
            deskEnabled: self.deskEnabled,
            permissions: self.permissions,
            displayCount: self.displayCount,
            isLocked: self.isLocked,
            isSleeping: self.isSleeping,
            waitingConsent: self.waitingConsent,
            connecting: self.connecting,
            liveSessionId: self.liveSessionId,
            explicitError: self.explicitError,
            nowMs: nowMs
        )
        let changed = next.state != lastSnapshot.state || next.reasonCode != lastSnapshot.reasonCode || next.activeSessionId != lastSnapshot.activeSessionId
        self.lastSnapshot = next
        let callback = changed ? self.onChange : nil
        lock.unlock()

        callback?(next)
        return next
    }

    private static func computeSnapshot(
        deskEnabled: Bool,
        permissions: TCCPermissionStatus,
        displayCount: Int,
        isLocked: Bool,
        isSleeping: Bool,
        waitingConsent: Bool,
        connecting: Bool,
        liveSessionId: String?,
        explicitError: Bool,
        nowMs: Int64
    ) -> HostStateSnapshot {
        let (state, reason): (DeskHostState, DeskHostReasonCode?)
        if !deskEnabled {
            (state, reason) = (.disabled, .deskDisabled)
        } else if isSleeping {
            (state, reason) = (.sleeping, nil)
        } else if isLocked {
            (state, reason) = (.locked, .displayLocked)
        } else if explicitError {
            (state, reason) = (.error, .unknown)
        } else if !permissions.screenRecording {
            (state, reason) = (.noPermission, .permScreenMissing)
        } else if !permissions.accessibility {
            (state, reason) = (.noPermission, .permAccessibilityMissing)
        } else if displayCount <= 0 {
            (state, reason) = (.error, .headlessNoDisplay)
        } else if liveSessionId != nil {
            (state, reason) = (.live, nil)
        } else if connecting {
            (state, reason) = (.connecting, nil)
        } else if waitingConsent {
            (state, reason) = (.waitingConsent, nil)
        } else {
            (state, reason) = (.idle, nil)
        }

        return HostStateSnapshot(
            state: state,
            reasonCode: reason,
            permissions: permissions,
            displayCount: displayCount,
            isLocked: isLocked,
            isSleeping: isSleeping,
            deskEnabled: deskEnabled,
            activeSessionId: liveSessionId,
            updatedAtMs: nowMs
        )
    }
}
