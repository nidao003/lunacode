import Foundation

public final class SignalingClient: @unchecked Sendable {
    private static let backoffScheduleSec: [TimeInterval] = [1, 2, 4, 8, 15]
    private static let maxReconnectElapsedSec: TimeInterval = 30

    private let session: URLSession
    private var task: URLSessionWebSocketTask?
    private let sessionId: String
    private var outboundSeq = 0
    private let inboundGuard = MonotonicSeqGuard()
    private let lock = NSLock()
    private var lastUrl: URL?
    private var intentionalDisconnect = false
    private var isReconnecting = false
    private var reconnectAttempt = 0
    private var reconnectStartedAt: Date?
    private var reconnectTimer: DispatchWorkItem?
    private var pingTimer: DispatchSourceTimer?

    public var onEnvelope: ((DeskSignalingEnvelope) -> Void)?
    public var onDisconnect: ((Error?) -> Void)?
    public var onReconnecting: ((Int) -> Void)?
    public var onReconnected: (() -> Void)?

    public init(sessionId: String, session: URLSession = .shared) {
        self.sessionId = sessionId
        self.session = session
    }

    public func connect(url: URL) {
        lock.lock()
        lastUrl = url
        intentionalDisconnect = false
        reconnectAttempt = 0
        reconnectStartedAt = nil
        isReconnecting = false
        reconnectTimer?.cancel()
        reconnectTimer = nil
        lock.unlock()
        openSocket(url: url, isReconnect: false)
    }

    private func openSocket(url: URL, isReconnect: Bool) {
        let wsTask = session.webSocketTask(with: url)
        lock.lock()
        self.task = wsTask
        lock.unlock()
        wsTask.resume()
        startPingLoop()
        if isReconnect {
            // Keep outboundSeq monotonic so server RoomPeer and peer MonotonicSeqGuard accept messages after reconnect.
            lock.lock()
            isReconnecting = false
            reconnectAttempt = 0
            reconnectStartedAt = nil
            lock.unlock()
            onReconnected?()
        }
        receiveNext(wsTask)
    }

    public func send(type: String, payload: [String: DeskJsonValue]) {
        lock.lock()
        let seq = outboundSeq
        outboundSeq += 1
        let wsTask = task
        lock.unlock()

        let envelope = DeskSignalingEnvelope(
            type: type,
            sessionId: sessionId,
            seq: seq,
            ts: Int64(Date().timeIntervalSince1970 * 1000),
            payload: payload
        )
        guard let data = try? JSONEncoder().encode(envelope),
              let text = String(data: data, encoding: .utf8) else {
            return
        }
        wsTask?.send(.string(text)) { _ in }
    }

    public func disconnect() {
        lock.lock()
        intentionalDisconnect = true
        reconnectTimer?.cancel()
        reconnectTimer = nil
        pingTimer?.cancel()
        pingTimer = nil
        let wsTask = task
        task = nil
        lock.unlock()
        wsTask?.cancel(with: .normalClosure, reason: nil)
    }

    private func startPingLoop() {
        lock.lock()
        pingTimer?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
        timer.schedule(deadline: .now() + 20, repeating: 20)
        timer.setEventHandler { [weak self] in
            self?.send(type: "ping", payload: [:])
        }
        pingTimer = timer
        lock.unlock()
        timer.resume()
    }

    private func scheduleReconnect(after error: Error?) {
        lock.lock()
        if intentionalDisconnect {
            lock.unlock()
            onDisconnect?(error)
            return
        }
        guard let url = lastUrl else {
            lock.unlock()
            onDisconnect?(error)
            return
        }
        pingTimer?.cancel()
        pingTimer = nil
        let now = Date()
        let started = reconnectStartedAt ?? now
        reconnectStartedAt = started
        if now.timeIntervalSince(started) >= Self.maxReconnectElapsedSec {
            lock.unlock()
            onDisconnect?(error)
            return
        }
        let idx = min(reconnectAttempt, Self.backoffScheduleSec.count - 1)
        let delay = Self.backoffScheduleSec[idx]
        reconnectAttempt += 1
        let attempt = reconnectAttempt
        isReconnecting = true
        reconnectTimer?.cancel()
        let work = DispatchWorkItem { [weak self] in
            self?.openSocket(url: url, isReconnect: true)
        }
        reconnectTimer = work
        lock.unlock()

        onReconnecting?(attempt)
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + delay, execute: work)
    }

    private func receiveNext(_ wsTask: URLSessionWebSocketTask) {
        wsTask.receive { [weak self] result in
            guard let self else { return }
            switch result {
            case .failure(let error):
                self.lock.lock()
                let isCurrent = self.task === wsTask
                self.lock.unlock()
                if isCurrent {
                    self.scheduleReconnect(after: error)
                }
            case .success(let message):
                let data: Data?
                switch message {
                case .string(let text): data = text.data(using: .utf8)
                case .data(let raw): data = raw
                @unknown default: data = nil
                }
                if let data,
                   let env = try? JSONDecoder().decode(DeskSignalingEnvelope.self, from: data),
                   env.v == DeskProtocol.version,
                   env.session_id == self.sessionId,
                   (env.seq == 0 || self.inboundGuard.accept(env.seq)) {
                    self.onEnvelope?(env)
                }
                self.receiveNext(wsTask)
            }
        }
    }
}
