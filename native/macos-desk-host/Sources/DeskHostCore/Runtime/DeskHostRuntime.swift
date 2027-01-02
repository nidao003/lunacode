import AppKit
import CoreGraphics
import Foundation
import WebRTC

/// End-to-end runtime coordinator connecting capture, WebRTC peer transport, signaling,
/// input injection, clipboard sync, file transfers, live indicator, and AI window task detection.
/// Intentionally exposes NO auto-approve path.
public final class DeskHostRuntime: @unchecked Sendable {
    public let stateMachine: HostStateMachine
    public let capturer: ScreenCapturer
    public let eventInjector: EventInjector
    public let clipboard: ClipboardSync
    public let windowRegistry: WindowRegistry
    public let adapterRegistry: AdapterRegistry
    public let taskDetector: TaskDetector
    public let takeoverInjector: TakeoverInjector
    public let fileTransferManager: FileTransferManager
    public let logger: RedactedLogger

    private let lock = NSLock()
    private let textInputQueue = DispatchQueue(label: "com.nidao003.lunacode.deskhost.textinput", qos: .userInitiated)
    private var virtualDisplayManager: VirtualDisplayManager?
    private var peerManager: WebRTCPeerManager?
    private var signalingClient: SignalingClient?
    private var liveIndicator: LiveIndicator?
    private var currentQuality: DeskQualityPreset = .balanced
    private var currentAudioEnabled = false
    private var terminalLogTailEnabled = false
    private var activeSessionId: String?
    private var activeWindowsById: [String: DeskWindowInfo] = [:]
    private var heartbeatTimer: DispatchSourceTimer?
    private var clipboardTimer: DispatchSourceTimer?
    private var thumbnailTimer: DispatchSourceTimer?
    private var thumbnailCaptureInFlight = false
    private var promptedSessionIds: Set<String> = []
    private var connectBaseUrl: String?
    private var connectEnvironmentId: String?
    private var connectBearerToken: String?

    public init(
        stateMachine: HostStateMachine,
        capturer: ScreenCapturer = ScreenCapturer(),
        eventInjector: EventInjector = EventInjector(),
        clipboard: ClipboardSync = ClipboardSync(),
        adapterRegistry: AdapterRegistry = .default,
        taskDetector: TaskDetector = TaskDetector(),
        fileTransferManager: FileTransferManager = FileTransferManager(),
        terminalLogTailEnabled: Bool = false,
        logger: RedactedLogger = .shared
    ) {
        self.stateMachine = stateMachine
        self.capturer = capturer
        self.eventInjector = eventInjector
        self.clipboard = clipboard
        self.adapterRegistry = adapterRegistry
        let winReg = WindowRegistry(registry: adapterRegistry)
        self.windowRegistry = winReg
        self.taskDetector = taskDetector
        self.takeoverInjector = TakeoverInjector(
            injector: eventInjector,
            clipboard: clipboard,
            registry: adapterRegistry,
            windowRegistry: winReg
        )
        self.fileTransferManager = fileTransferManager
        self.terminalLogTailEnabled = terminalLogTailEnabled
        self.logger = logger
        self.liveIndicator = LiveIndicator { [weak self] in
            self?.stopActiveSession(reason: "host_indicator_disconnect")
        }

        self.fileTransferManager.onSendControlJson = { [weak self] data in
            self?.currentPeerManager()?.sendFileText(data)
        }
        self.fileTransferManager.onFileCompleted = { [weak self] transfer, data in
            guard let self else {
                return (ok: false, message: "Host 已停止", fallbackSavedPath: nil)
            }
            guard let window = self.lookupWindow(transfer.windowId) else {
                return (ok: false, message: "未找到目标窗口", fallbackSavedPath: nil)
            }
            let isPng = transfer.mimeType.lowercased() == "image/png" || transfer.fileName.lowercased().hasSuffix(".png")
            let result = self.takeoverInjector.injectFileOrImage(
                window: window,
                fileName: transfer.fileName,
                data: data,
                isImagePng: isPng,
                mimeType: transfer.mimeType
            )
            self.sendActionResult(
                windowId: transfer.windowId,
                action: "inject",
                decision: nil,
                method: result.method,
                ok: result.ok,
                verified: nil,
                postState: nil,
                message: result.message
            )
            self.logger.log("INFO", "agent_file_completed", meta: [
                "kind": transfer.kind,
                "bytes": String(transfer.sizeBytes),
                "ok": String(result.ok),
                "method": result.method,
            ])
            return (ok: result.ok, message: result.message, fallbackSavedPath: result.fallbackSavedPath)
        }

        self.capturer.onVideoFrame = { [weak self] buffer, timeNs in
            self?.currentPeerManager()?.pushVideoFrame(pixelBuffer: buffer, timeStampNs: timeNs)
        }
        self.capturer.onAudioFrame = { [weak self] packetData in
            guard let self, self.audioEnabled() else { return }
            self.currentPeerManager()?.sendAudioPacket(packetData)
        }
        self.capturer.onWindowStopped = { [weak self] error in
            guard let self else { return }
            self.logger.log("WARN", "capture_stopped", meta: ["error": error?.localizedDescription ?? "unknown"])
            if let sid = self.currentSessionId() {
                self.currentSignalingClient()?.send(type: "window.gone", payload: ["sessionId": .string(sid)])
                // Self-heal active sessions when a captured window closes or a virtual display detaches.
                let preset = self.qualityPreset()
                let capturesAudio = self.audioEnabled()
                Task {
                    try? await Task.sleep(nanoseconds: 250_000_000)
                    guard self.currentSessionId() == sid else { return }
                    do {
                        try await self.capturer.startDisplayCapture(
                            displayId: CGMainDisplayID(),
                            preset: preset,
                            capturesAudio: capturesAudio,
                            forceRestart: true
                        )
                        self.sendCurrentViewGeometry()
                    } catch {
                        self.logger.log("WARN", "capture_fallback_failed", meta: ["error": error.localizedDescription])
                    }
                }
            }
        }
    }

    public func setTerminalLogTailEnabled(_ enabled: Bool) {
        lock.lock()
        self.terminalLogTailEnabled = enabled
        lock.unlock()
    }

    public func isTerminalLogTailEnabled() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return terminalLogTailEnabled
    }

    public func qualityPreset() -> DeskQualityPreset {
        lock.lock()
        defer { lock.unlock() }
        return currentQuality
    }

    public func audioEnabled() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return currentAudioEnabled
    }

    public func isConnectConfigured() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return !(connectBaseUrl?.isEmpty ?? true)
            && !(connectEnvironmentId?.isEmpty ?? true)
            && !(connectBearerToken?.isEmpty ?? true)
    }

    public func currentSessionId() -> String? {
        lock.lock()
        defer { lock.unlock() }
        return activeSessionId
    }

    public func cachedWindows() -> [DeskWindowInfo] {
        lock.lock()
        defer { lock.unlock() }
        return Array(activeWindowsById.values)
    }

    private func currentPeerManager() -> WebRTCPeerManager? {
        lock.lock()
        defer { lock.unlock() }
        return peerManager
    }

    private func currentSignalingClient() -> SignalingClient? {
        lock.lock()
        defer { lock.unlock() }
        return signalingClient
    }

    public func joinSession(
        sessionId: String,
        signalWsUrl: URL,
        iceServers: [RTCIceServer],
        viewerLabel: String,
        targetWindowId: String? = nil
    ) {
        stopActiveSession(reason: "replaced")

        let signaling = SignalingClient(sessionId: sessionId)
        let peer = WebRTCPeerManager(iceServers: iceServers)

        lock.lock()
        self.activeSessionId = sessionId
        self.signalingClient = signaling
        self.peerManager = peer
        lock.unlock()

        _ = stateMachine.update(
            permissions: TCCProbe.currentStatus(),
            displayCount: TCCProbe.activeDisplayCount(),
            connecting: true
        )

        peer.onIceCandidate = { [weak signaling] sdp, sdpMid, sdpMLineIndex in
            signaling?.send(type: "ice.candidate", payload: [
                "candidate": .string(sdp),
                "sdpMid": sdpMid.map(DeskJsonValue.string) ?? .null,
                "sdpMLineIndex": .number(Double(sdpMLineIndex)),
            ])
        }

        peer.onConnectionStateChange = { [weak self] state in
            guard let self else { return }
            self.logger.log("INFO", "ice_state_changed", meta: ["state": state, "sessionId": sessionId])
            if state == "live" {
                _ = self.stateMachine.update(connecting: false, liveSessionId: .some(sessionId))
                self.liveIndicator?.show(viewerLabel: viewerLabel)
                self.startClipboardPollingLoop()
                signaling.send(type: "state.update", payload: ["sessionState": .string("live")])
            } else if state == "disconnected" || state == "closed" {
                self.stopClipboardPollingLoop()
                self.liveIndicator?.hide()
                _ = self.stateMachine.update(connecting: false, liveSessionId: .some(nil))
            }
        }

        peer.onControlChannelOpen = { [weak self] in
            self?.logger.log("INFO", "control_channel_open", meta: ["sessionId": sessionId])
            self?.sendCurrentViewGeometry()
            self?.sendWindowsCatalog()
            self?.sendCurrentVirtualDisplayState()
        }

        peer.onControlMessage = { [weak self] data in
            self?.handleControlMessageData(data)
        }

        peer.onClipboardMessage = { [weak self] data in
            guard let self, let envelope = DeskClipboardEnvelope.decode(data) else { return }
            switch envelope {
            case .text(let text):
                try? self.clipboard.writeText(text)
            case .imagePng(let pngData):
                try? self.clipboard.writeImagePng(pngData)
            }
        }

        peer.onFileMessage = { [weak self] data, isBinary in
            self?.fileTransferManager.handleMessage(data: data, isBinary: isBinary)
        }

        signaling.onEnvelope = { [weak self, weak peer, weak signaling] env in
            guard let self, let peer else { return }
            switch env.type {
            case "sdp.offer":
                if case .string(let sdp) = env.payload["sdp"] {
                    self.logger.log("INFO", "sdp_offer_received", meta: ["sessionId": sessionId])
                    peer.handleRemoteDescription(type: "offer", sdp: sdp) { [weak self, weak peer, weak signaling] err in
                        if let err {
                            self?.logger.log("WARN", "remote_offer_rejected", meta: ["error": err.localizedDescription])
                            return
                        }
                        peer?.createAnswer { [weak self, weak signaling] result in
                            switch result {
                            case .success(let answerSdp):
                                guard DeskSecurity.validateSdpWhitelist(answerSdp).ok else {
                                    self?.logger.log("WARN", "local_answer_rejected")
                                    return
                                }
                                signaling?.send(type: "sdp.answer", payload: ["sdp": .string(answerSdp)])
                                self?.logger.log("INFO", "sdp_answer_sent", meta: ["sessionId": sessionId])
                                self?.startCapture(targetWindowId: targetWindowId)
                            case .failure(let answerError):
                                self?.logger.log("WARN", "create_answer_failed", meta: ["error": answerError.localizedDescription])
                            }
                        }
                    }
                }
            case "sdp.answer":
                if case .string(let sdp) = env.payload["sdp"] {
                    peer.handleRemoteDescription(type: "answer", sdp: sdp) { _ in }
                }
            case "ice.candidate":
                if case .string(let candidate) = env.payload["candidate"] {
                    let mid: String?
                    if case .string(let m) = env.payload["sdpMid"] { mid = m } else { mid = nil }
                    let idx: Int32
                    if case .number(let n) = env.payload["sdpMLineIndex"] { idx = Int32(n) } else { idx = 0 }
                    peer.addRemoteCandidate(sdp: candidate, sdpMid: mid, sdpMLineIndex: idx)
                }
            case "ice.restart":
                if case .string(let sdp) = env.payload["sdp"] {
                    peer.handleRemoteDescription(type: "offer", sdp: sdp) { [weak self, weak peer, weak signaling] err in
                        guard err == nil else {
                            self?.logger.log("WARN", "ice_restart_offer_rejected")
                            return
                        }
                        peer?.createAnswer { result in
                            if case .success(let answerSdp) = result,
                               DeskSecurity.validateSdpWhitelist(answerSdp).ok {
                                signaling?.send(type: "sdp.answer", payload: ["sdp": .string(answerSdp)])
                            }
                        }
                    }
                } else {
                    peer.createOffer(iceRestart: true) { result in
                        if case .success(let sdp) = result {
                            signaling?.send(type: "sdp.offer", payload: ["sdp": .string(sdp)])
                        }
                    }
                }
            case "session.close", "session.rejected", "session.expired":
                self.stopActiveSession(reason: env.type)
            default:
                break
            }
        }

        signaling.onReconnecting = { [weak self] attempt in
            self?.logger.log("INFO", "signaling_reconnecting", meta: ["attempt": String(attempt)])
        }

        signaling.onReconnected = { [weak self, weak peer, weak signaling] in
            guard let self else { return }
            self.logger.log("INFO", "signaling_reconnected")
            if self.stateMachine.currentSnapshot().state != .live {
                peer?.createOffer(iceRestart: true) { result in
                    if case .success(let sdp) = result, DeskSecurity.validateSdpWhitelist(sdp).ok {
                        signaling?.send(type: "sdp.offer", payload: ["sdp": .string(sdp)])
                    }
                }
            }
        }

        signaling.onDisconnect = { [weak self] _ in
            self?.logger.log("INFO", "signaling_disconnected")
        }

        signaling.connect(url: signalWsUrl)
        logger.log("INFO", "session_joined", meta: ["sessionId": sessionId])
    }

    public func stopActiveSession(reason: String) {
        stopClipboardPollingLoop()
        stopThumbnailPollingLoop()
        fileTransferManager.cancelAll()

        lock.lock()
        let pm = peerManager
        let sig = signalingClient
        peerManager = nil
        signalingClient = nil
        activeSessionId = nil
        lock.unlock()

        sig?.send(type: "session.close", payload: ["reason": .string(reason)])
        sig?.disconnect()
        pm?.close()
        liveIndicator?.hide()
        Task {
            await self.capturer.stop()
            await self.teardownVirtualDisplayIfNeeded()
        }
        _ = stateMachine.update(connecting: false, liveSessionId: .some(nil))
        logger.log("INFO", "session_stopped", meta: ["reason": reason])
    }

    private func startClipboardPollingLoop() {
        stopClipboardPollingLoop()
        let timer = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
        timer.schedule(deadline: .now() + 1.0, repeating: 1.0)
        timer.setEventHandler { [weak self] in
            guard let self, let pm = self.currentPeerManager() else { return }
            guard let changed = self.clipboard.pollChangedPayload() else { return }
            let envelope: DeskClipboardEnvelope
            switch changed {
            case .text(let text):
                envelope = .text(text)
            case .imagePng(let png):
                envelope = .imagePng(png)
            }
            if let data = envelope.encodeJsonData() {
                pm.sendClipboardData(data)
            }
        }
        lock.lock()
        clipboardTimer = timer
        lock.unlock()
        timer.resume()
    }

    private func stopClipboardPollingLoop() {
        lock.lock()
        let timer = clipboardTimer
        clipboardTimer = nil
        lock.unlock()
        timer?.cancel()
    }

    private func startThumbnailPollingLoop(intervalMs: Int, maxWidth: Int) {
        stopThumbnailPollingLoop()
        let clampedInterval = TimeInterval(max(1_500, min(10_000, intervalMs))) / 1_000.0
        let clampedMaxWidth = max(160, min(480, maxWidth))
        let timer = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
        timer.schedule(deadline: .now() + 0.2, repeating: clampedInterval)
        timer.setEventHandler { [weak self] in
            guard let self else { return }
            guard self.beginThumbnailCaptureIfIdle() else { return }
            Task {
                defer { self.endThumbnailCapture() }
                guard let pm = self.currentPeerManager() else { return }
                let allWindows = self.cachedWindows()
                let prioritized = allWindows.sorted { a, b in
                    let aAgent = a.appId != .generic
                    let bAgent = b.appId != .generic
                    if aAgent != bAgent { return aAgent }
                    return a.windowId < b.windowId
                }
                let frames = await WindowThumbnailCapturer.captureThumbnails(
                    windows: prioritized,
                    maxWidth: clampedMaxWidth
                )
                for frame in frames {
                    pm.sendThumbnailData(frame)
                }
            }
        }
        lock.lock()
        thumbnailTimer = timer
        lock.unlock()
        timer.resume()
    }

    private func stopThumbnailPollingLoop() {
        lock.lock()
        let timer = thumbnailTimer
        thumbnailTimer = nil
        thumbnailCaptureInFlight = false
        lock.unlock()
        timer?.cancel()
    }

    private func beginThumbnailCaptureIfIdle() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if thumbnailCaptureInFlight { return false }
        thumbnailCaptureInFlight = true
        return true
    }

    private func endThumbnailCapture() {
        lock.lock()
        thumbnailCaptureInFlight = false
        lock.unlock()
    }

    private func sendCurrentViewGeometry() {
        let geom = capturer.currentGeometry()
        let payload: [String: Any] = [
            "type": "view.geometry",
            "mode": geom.mode.rawValue,
            "logicalWidth": Double(geom.bounds.width),
            "logicalHeight": Double(geom.bounds.height),
            "originX": Double(geom.bounds.origin.x),
            "originY": Double(geom.bounds.origin.y),
            "displayCount": geom.displayCount,
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload) else { return }
        currentPeerManager()?.sendControlData(data)
    }

    @MainActor
    private func getOrCreateVirtualDisplayManager() -> VirtualDisplayManager {
        if let existing = virtualDisplayManager {
            return existing
        }
        let created = VirtualDisplayManager()
        virtualDisplayManager = created
        return created
    }

    private func teardownVirtualDisplayIfNeeded() async {
        await MainActor.run {
            guard self.virtualDisplayManager != nil else { return }
        }
        let mgr = await MainActor.run { self.virtualDisplayManager }
        guard let mgr else { return }
        _ = await mgr.restoreAllAndTeardown()
    }

    private func sendVirtualDisplayState(_ snapshot: VirtualDisplaySnapshot) {
        var payload: [String: Any] = [
            "type": "virtual_display.state",
            "enabled": snapshot.enabled,
            "orientation": snapshot.orientation,
        ]
        if let displayId = snapshot.displayId {
            payload["displayId"] = String(displayId)
        }
        if snapshot.width > 0 { payload["width"] = snapshot.width }
        if snapshot.height > 0 { payload["height"] = snapshot.height }
        if let fittedWindowId = snapshot.fittedWindowId {
            payload["fittedWindowId"] = fittedWindowId
        }
        if let message = snapshot.message {
            payload["message"] = message
        }
        guard let data = try? JSONSerialization.data(withJSONObject: payload) else { return }
        currentPeerManager()?.sendControlData(data)
    }

    private func sendCurrentVirtualDisplayState() {
        Task { @MainActor in
            let snap = self.virtualDisplayManager?.currentSnapshot() ?? VirtualDisplaySnapshot(enabled: false)
            self.sendVirtualDisplayState(snap)
        }
    }

    private func sendWindowsCatalog() {
        Task {
            let windows = await self.windowRegistry.enumerateWindows()
            var map: [String: DeskWindowInfo] = [:]
            var items: [[String: Any]] = []
            for win in windows {
                map[win.windowId] = win
                let isAgent = win.appId != .generic
                var entry: [String: Any] = [
                    "windowId": win.windowId,
                    "appId": win.appId.rawValue,
                    "appName": win.appName,
                    "windowTitle": win.title,
                    "isAgent": isAgent,
                    "isMinimized": win.isMinimized,
                    "width": Int(win.width),
                    "height": Int(win.height),
                ]
                if let bundleId = win.bundleId {
                    entry["bundleId"] = bundleId
                }
                items.append(entry)
            }
            if !map.isEmpty {
                self.setActiveWindows(map)
            }
            let payload: [String: Any] = [
                "type": "windows.catalog",
                "windows": items,
            ]
            guard let data = try? JSONSerialization.data(withJSONObject: payload) else { return }
            self.currentPeerManager()?.sendControlData(data)
        }
    }

    private func sendActionResult(
        windowId: String,
        action: String,
        decision: String?,
        method: String,
        ok: Bool,
        verified: Bool?,
        postState: DeskAgentTaskState?,
        message: String
    ) {
        var payload: [String: Any] = [
            "type": "agent.action_result",
            "windowId": windowId,
            "action": action,
            "method": method,
            "ok": ok,
            "message": message,
        ]
        if let decision { payload["decision"] = decision }
        if let verified { payload["verified"] = verified }
        if let postState { payload["postState"] = postState.rawValue }
        guard let data = try? JSONSerialization.data(withJSONObject: payload) else { return }
        currentPeerManager()?.sendControlData(data)
    }

    private func startCapture(targetWindowId: String?) {
        let preset = qualityPreset()
        let capturesAudio = audioEnabled()
        Task {
            do {
                if let winIdStr = targetWindowId, let winId = CGWindowID(winIdStr) {
                    try await self.capturer.startWindowCapture(windowId: winId, preset: preset, capturesAudio: capturesAudio)
                } else {
                    try await self.capturer.startDisplayCapture(preset: preset, capturesAudio: capturesAudio)
                }
                self.sendCurrentViewGeometry()
            } catch {
                self.logger.log("WARN", "capture_start_failed", meta: ["error": error.localizedDescription])
            }
        }
    }

    /// Parses and dispatches a JSON control message received over the desk-control DataChannel.
    /// Malformed payloads are ignored safely without crashing.
    public func handleControlMessageData(_ data: Data) {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = obj["type"] as? String else {
            return
        }

        let bounds = capturer.currentGeometry().bounds

        switch type {
        case "mouse.move":
            if let x = obj["x"] as? Double, let y = obj["y"] as? Double {
                focusWindowIfRequested(obj["windowId"] as? String)
                eventInjector.moveMouse(x: x, y: y, bounds: bounds)
            }
        case "mouse.down", "mouse.up":
            if let x = obj["x"] as? Double, let y = obj["y"] as? Double {
                focusWindowIfRequested(obj["windowId"] as? String)
                let button = obj["button"] as? Int ?? 0
                eventInjector.mouseButton(down: type == "mouse.down", button: button, x: x, y: y, bounds: bounds)
            }
        case "mouse.wheel":
            let dx = Int32(obj["deltaX"] as? Double ?? 0)
            let dy = Int32(obj["deltaY"] as? Double ?? 0)
            let mode = (obj["mode"] as? String) == "line"
            eventInjector.scroll(deltaX: dx, deltaY: dy, isLineMode: mode)
        case "key.down", "key.up":
            if let code = obj["code"] as? String {
                if code == "InputSourceToggle" {
                    if type == "key.down" {
                        eventInjector.toggleInputSource()
                    }
                    break
                }
                if type == "key.down" {
                    focusWindowIfRequested(obj["windowId"] as? String)
                }
                if let keyCode = EventInjector.virtualKeyCode(forDomCode: code) {
                    let rawMods = obj["modifiers"] as? [String] ?? []
                    var flags: CGEventFlags = []
                    if rawMods.contains("meta") { flags.insert(.maskCommand) }
                    if rawMods.contains("ctrl") { flags.insert(.maskControl) }
                    if rawMods.contains("alt") { flags.insert(.maskAlternate) }
                    if rawMods.contains("shift") { flags.insert(.maskShift) }
                    eventInjector.keyEvent(keyCode: keyCode, down: type == "key.down", flags: flags)
                }
            }
        case "text.input":
            if let text = obj["text"] as? String, !text.isEmpty {
                let sendEnter = (obj["sendEnter"] as? Bool) == true
                let windowId = obj["windowId"] as? String
                let targetWindow = windowId.flatMap { lookupWindow($0) }
                textInputQueue.async { [weak self] in
                    guard let self else { return }
                    let result = self.takeoverInjector.injectTextToFocus(
                        window: targetWindow,
                        text: text,
                        sendAfterInject: sendEnter
                    )
                    if !result.ok {
                        self.sendActionResult(
                            windowId: windowId ?? "display",
                            action: "inject",
                            decision: nil,
                            method: result.method,
                            ok: false,
                            verified: nil,
                            postState: nil,
                            message: result.message
                        )
                    }
                    self.logger.log("INFO", "text_input_injected", meta: [
                        "chars": String(text.count),
                        "enter": String(sendEnter),
                        "ok": String(result.ok),
                    ])
                }
            }
        case "windows.list":
            sendWindowsCatalog()
        case "window.zoom":
            if let direction = obj["direction"] as? String {
                focusWindowIfRequested(obj["windowId"] as? String)
                eventInjector.adjustZoom(direction: direction)
            }
        case "virtual_display.set":
            let enabled = (obj["enabled"] as? Bool) == true
            let width = obj["width"] as? Int ?? 520
            let height = obj["height"] as? Int ?? 1080
            let orientation = (obj["orientation"] as? String) ?? "portrait"
            let fitWindowId = obj["fitWindowId"] as? String
            let preset = qualityPreset()
            let capturesAudio = audioEnabled()
            Task {
                let mgr = await MainActor.run { self.getOrCreateVirtualDisplayManager() }
                if enabled {
                    let targetWindow = await self.resolveTargetWindowForVirtualDisplay(requestedId: fitWindowId)
                    var snap = await mgr.enable(width: width, height: height, orientation: orientation)
                    if snap.enabled, let displayId = snap.displayId {
                        if let target = targetWindow {
                            snap = await mgr.fitWindow(target)
                        }
                        do {
                            try await self.capturer.startDisplayCapture(
                                displayId: displayId,
                                preset: preset,
                                capturesAudio: capturesAudio,
                                forceRestart: true
                            )
                            self.sendCurrentViewGeometry()
                        } catch {
                            self.logger.log("WARN", "virtual_display_capture_failed", meta: ["error": error.localizedDescription])
                        }
                    }
                    self.sendVirtualDisplayState(snap)
                } else {
                    // Restore windows first, switch capture back to the physical main display BEFORE
                    // retiring the CGVirtualDisplay so SCStream never dies on a vanished display.
                    await MainActor.run { mgr.restoreWindowsOnly() }
                    do {
                        try await self.capturer.startDisplayCapture(
                            displayId: CGMainDisplayID(),
                            preset: preset,
                            capturesAudio: capturesAudio,
                            forceRestart: true
                        )
                        self.sendCurrentViewGeometry()
                    } catch {
                        self.logger.log("WARN", "restore_display_capture_failed", meta: ["error": error.localizedDescription])
                    }
                    await mgr.releaseDisplayOnly()
                    self.sendVirtualDisplayState(
                        VirtualDisplaySnapshot(enabled: false, message: "已还原窗口并回到物理主屏")
                    )
                }
            }
        case "window.fit":
            if let windowId = obj["windowId"] as? String {
                let preset = qualityPreset()
                let capturesAudio = audioEnabled()
                Task {
                    guard let target = await self.resolveWindowById(windowId) else { return }
                    let mgr = await MainActor.run { self.getOrCreateVirtualDisplayManager() }
                    let current = await MainActor.run { mgr.currentSnapshot() }
                    if current.enabled, let displayId = current.displayId {
                        let snap = await mgr.fitWindow(target)
                        do {
                            try await self.capturer.startDisplayCapture(
                                displayId: displayId,
                                preset: preset,
                                capturesAudio: capturesAudio
                            )
                            self.sendCurrentViewGeometry()
                        } catch {
                            self.logger.log("WARN", "window_fit_capture_failed", meta: ["error": error.localizedDescription])
                        }
                        self.sendVirtualDisplayState(snap)
                    } else if let winId = CGWindowID(windowId) {
                        self.eventInjector.focusWindow(processId: target.processId, windowTitle: target.title)
                        try? await self.capturer.startWindowCapture(
                            windowId: winId,
                            preset: preset,
                            capturesAudio: capturesAudio
                        )
                        self.sendCurrentViewGeometry()
                    }
                }
            }
        case "quality.set":
            if let raw = obj["preset"] as? String, let preset = DeskQualityPreset(rawValue: raw) {
                lock.lock()
                self.currentQuality = preset
                let pm = self.peerManager
                lock.unlock()
                pm?.applyQualityPreset(preset)
                logger.log("INFO", "quality_changed", meta: ["preset": raw])
            }
        case "audio.set":
            if let enabled = obj["enabled"] as? Bool {
                lock.lock()
                self.currentAudioEnabled = enabled
                lock.unlock()
                Task {
                    try? await self.capturer.updateAudioEnabled(enabled)
                }
                logger.log("INFO", "audio_toggled", meta: ["enabled": String(enabled)])
            }
        case "view.select":
            let mode = obj["mode"] as? String ?? "display"
            let windowId = obj["windowId"] as? String
            let displayIdStr = obj["displayId"] as? String
            let preset = qualityPreset()
            let capturesAudio = audioEnabled()
            Task {
                let mgr = await MainActor.run { self.virtualDisplayManager }
                let vSnap = await MainActor.run { mgr?.currentSnapshot() }
                let dispId = displayIdStr.flatMap { CGDirectDisplayID($0) }
                let leavingVirtualDisplay =
                    (vSnap?.enabled == true)
                    && !(mode == "display" && dispId != nil && dispId == vSnap?.displayId)
                if leavingVirtualDisplay, let mgr {
                    await MainActor.run { mgr.restoreWindowsOnly() }
                }
                do {
                    if mode == "window", let winIdStr = windowId, let winId = CGWindowID(winIdStr) {
                        // Bring Stage Manager / minimized windows onto screen before capturing so
                        // ScreenCaptureKit streams the full window instead of a side-strip thumbnail.
                        if let target = await self.resolveWindowById(winIdStr) {
                            self.eventInjector.focusWindow(processId: target.processId, windowTitle: target.title)
                            try? await Task.sleep(nanoseconds: 180_000_000)
                        }
                        try await self.capturer.startWindowCapture(
                            windowId: winId,
                            preset: preset,
                            capturesAudio: capturesAudio,
                            forceRestart: leavingVirtualDisplay
                        )
                    } else if mode == "multi" {
                        try await self.capturer.startMultiDisplayCapture(preset: preset, capturesAudio: capturesAudio)
                    } else {
                        try await self.capturer.startDisplayCapture(
                            displayId: dispId ?? CGMainDisplayID(),
                            preset: preset,
                            capturesAudio: capturesAudio,
                            forceRestart: leavingVirtualDisplay
                        )
                    }
                    self.sendCurrentViewGeometry()
                } catch {
                    self.logger.log("WARN", "view_select_failed", meta: ["mode": mode, "error": error.localizedDescription])
                }
                if leavingVirtualDisplay, let mgr {
                    await mgr.releaseDisplayOnly()
                    self.sendVirtualDisplayState(
                        VirtualDisplaySnapshot(enabled: false, message: "已还原窗口并回到物理主屏")
                    )
                }
            }
        case "thumbnails.subscribe":
            let enabled = (obj["enabled"] as? Bool) == true
            if enabled {
                let intervalMs = obj["intervalMs"] as? Int ?? 2_500
                let maxWidth = obj["maxWidth"] as? Int ?? DeskProtocol.defaultThumbnailMaxWidth
                startThumbnailPollingLoop(intervalMs: intervalMs, maxWidth: maxWidth)
            } else {
                stopThumbnailPollingLoop()
            }
        case "agent.inject":
            guard let payload = obj["payload"] as? [String: Any],
                  let windowId = payload["windowId"] as? String,
                  let kind = payload["kind"] as? String,
                  let window = lookupWindow(windowId) else {
                return
            }
            if kind == "text", let text = payload["text"] as? String {
                let sendEnter = (payload["sendAfterInject"] as? Bool) == true
                textInputQueue.async { [weak self] in
                    guard let self else { return }
                    let result = self.takeoverInjector.injectText(window: window, text: text, sendAfterInject: sendEnter)
                    self.sendActionResult(
                        windowId: windowId,
                        action: "inject",
                        decision: nil,
                        method: result.method,
                        ok: result.ok,
                        verified: nil,
                        postState: nil,
                        message: result.message
                    )
                    self.logger.log("INFO", "agent_injected", meta: ["kind": "text", "chars": String(text.count), "enter": String(sendEnter)])
                }
            }
        case "agent.approval":
            guard let windowId = obj["windowId"] as? String,
                  let decision = obj["decision"] as? String,
                  let window = lookupWindow(windowId) else {
                return
            }
            let res = takeoverInjector.executeApproval(window: window, decision: decision)
            sendActionResult(
                windowId: windowId,
                action: "approval",
                decision: decision,
                method: res.method,
                ok: res.ok,
                verified: nil,
                postState: nil,
                message: res.message
            )
            logger.log("INFO", "agent_approval", meta: ["decision": decision, "method": res.method, "ok": String(res.ok)])
            if res.ok {
                let includeTail = isTerminalLogTailEnabled()
                DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 0.8) { [weak self] in
                    guard let self,
                          let adapter = self.adapterRegistry.resolve(
                            bundleId: window.bundleId,
                            appName: window.appName,
                            title: window.title
                          ) else {
                        return
                    }
                    let signals = self.windowRegistry.readAxSignals(for: window, includeTerminalTail: includeTail)
                    let post = adapter.detectState(signals: signals)
                    let verified = post.state != .awaitingApproval
                    let label = verified ? "状态回读确认：窗口已脱离待审批" : "状态回读提示：窗口仍显示待审批，请看画面核对"
                    self.sendActionResult(
                        windowId: windowId,
                        action: "approval",
                        decision: decision,
                        method: res.method,
                        ok: true,
                        verified: verified,
                        postState: post.state,
                        message: label
                    )
                }
            }
        case "agent.false_positive":
            if let rawAppId = obj["appId"] as? String, let appId = DeskAgentAppId(rawValue: rawAppId) {
                taskDetector.markFalsePositive(appId: appId)
                logger.log("INFO", "false_positive_marked", meta: ["appId": appId.rawValue])
            }
        default:
            break
        }
    }

    private func resolveWindowById(_ windowId: String) async -> DeskWindowInfo? {
        if let cached = lookupWindow(windowId) {
            return cached
        }
        let windows = await windowRegistry.enumerateWindows()
        var map: [String: DeskWindowInfo] = [:]
        for win in windows {
            map[win.windowId] = win
        }
        if !map.isEmpty {
            setActiveWindows(map)
        }
        return map[windowId]
    }

    private func resolveTargetWindowForVirtualDisplay(requestedId: String?) async -> DeskWindowInfo? {
        if let requestedId, let matched = await resolveWindowById(requestedId) {
            return matched
        }
        let windows = await windowRegistry.enumerateWindows()
        var map: [String: DeskWindowInfo] = [:]
        for win in windows {
            map[win.windowId] = win
        }
        if !map.isEmpty {
            setActiveWindows(map)
        }
        let frontPid = await MainActor.run { NSWorkspace.shared.frontmostApplication?.processIdentifier }
        if let frontPid,
           let frontWin = windows.first(where: { $0.processId == frontPid && !$0.isMinimized }) {
            return frontWin
        }
        return windows.first(where: { !$0.isMinimized }) ?? windows.first
    }

    private func focusWindowIfRequested(_ windowId: String?) {
        guard let windowId, let window = lookupWindow(windowId) else { return }
        eventInjector.focusWindow(processId: window.processId, windowTitle: window.title)
    }

    private func lookupWindow(_ windowId: String) -> DeskWindowInfo? {
        lock.lock()
        defer { lock.unlock() }
        return activeWindowsById[windowId]
    }

    private func setActiveWindows(_ map: [String: DeskWindowInfo]) {
        lock.lock()
        self.activeWindowsById = map
        lock.unlock()
    }

    public func scanAndBuildHeartbeatPayload(helperVersion: String = "0.1.0") async -> Data? {
        let perms = TCCProbe.currentStatus()
        let displayCount = TCCProbe.activeDisplayCount()
        let snap = stateMachine.update(permissions: perms, displayCount: displayCount)
        let displays = await windowRegistry.enumerateDisplays()
        let windows = await windowRegistry.enumerateWindows()
        let includeTail = isTerminalLogTailEnabled()
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)

        var map: [String: DeskWindowInfo] = [:]
        var reportedWindows: [[String: Any]] = []
        for win in windows {
            map[win.windowId] = win
            guard let adapter = adapterRegistry.resolve(bundleId: win.bundleId, appName: win.appName, title: win.title) else {
                continue
            }
            let signals = windowRegistry.readAxSignals(for: win, includeTerminalTail: includeTail)
            let raw = adapter.detectState(signals: signals)
            let debounced = taskDetector.evaluate(windowId: win.windowId, appId: adapter.appId, rawSignal: raw, nowMs: nowMs)
            reportedWindows.append([
                "windowId": win.windowId,
                "appId": adapter.appId.rawValue,
                "appName": adapter.displayName,
                "windowTitle": win.title,
                "state": debounced.state.rawValue,
                "confidence": debounced.confidence.rawValue,
                "reason": debounced.reason ?? NSNull(),
                "isMinimized": win.isMinimized,
            ])
        }

        setActiveWindows(map)

        let displaysJson: [[String: Any]] = displays.map { d in
            [
                "id": d.id,
                "name": d.name,
                "x": d.x,
                "y": d.y,
                "width": d.width,
                "height": d.height,
                "scale": d.scale,
                "isPrimary": d.isPrimary,
            ]
        }

        let payload: [String: Any] = [
            "helperVersion": helperVersion,
            "protocolVersion": DeskProtocol.version,
            "state": snap.state.rawValue,
            "reasonCode": snap.reasonCode?.rawValue ?? NSNull(),
            "permScreen": perms.screenRecording,
            "permAccessibility": perms.accessibility,
            "displays": displaysJson,
            "windows": reportedWindows,
        ]
        return try? JSONSerialization.data(withJSONObject: payload)
    }

    /// Updates Connect credentials in memory only (never written to disk or logs)
    /// and starts a 3s heartbeat loop to report window state and receive active sessions.
    public func configureConnect(baseUrl: String, environmentId: String, bearerToken: String) {
        let trimmedBase = baseUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let trimmedEnv = environmentId.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedToken = bearerToken.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedBase.isEmpty, !trimmedEnv.isEmpty, !trimmedToken.isEmpty else {
            return
        }
        lock.lock()
        self.connectBaseUrl = trimmedBase
        self.connectEnvironmentId = trimmedEnv
        self.connectBearerToken = trimmedToken
        lock.unlock()
        startHeartbeatLoop(
            connectBaseUrl: trimmedBase,
            environmentId: trimmedEnv,
            bearerToken: trimmedToken,
            intervalSec: 3
        )
        logger.log("INFO", "connect_configured", meta: ["envId": trimmedEnv])
    }

    public func startHeartbeatLoop(connectBaseUrl: String, environmentId: String, bearerToken: String, intervalSec: TimeInterval = 3) {
        stopHeartbeatLoop()
        let base = connectBaseUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: "\(base)/api/desk/devices/\(environmentId)/heartbeat") else {
            return
        }
        let timer = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
        timer.schedule(deadline: .now() + 0.5, repeating: intervalSec)
        timer.setEventHandler { [weak self] in
            guard let self else { return }
            Task {
                guard let body = await self.scanAndBuildHeartbeatPayload() else { return }
                var req = URLRequest(url: url)
                req.httpMethod = "POST"
                req.setValue("application/json", forHTTPHeaderField: "content-type")
                req.setValue("Bearer \(bearerToken)", forHTTPHeaderField: "authorization")
                req.httpBody = body
                guard let (respData, resp) = try? await URLSession.shared.data(for: req),
                      let http = resp as? HTTPURLResponse,
                      (200..<300).contains(http.statusCode) else {
                    return
                }
                self.handleHeartbeatResponse(
                    data: respData,
                    baseUrl: base,
                    bearerToken: bearerToken
                )
            }
        }
        heartbeatTimer = timer
        timer.resume()
    }

    private func markPromptedIfNew(_ sessionId: String) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if promptedSessionIds.contains(sessionId) {
            return false
        }
        promptedSessionIds.insert(sessionId)
        return true
    }

    private func buildSignalWsUrl(baseUrl: String, sessionId: String, token: String) -> URL? {
        guard var components = URLComponents(string: baseUrl) else { return nil }
        components.scheme = components.scheme == "https" ? "wss" : "ws"
        components.path = "/_desk/signal"
        components.queryItems = [
            URLQueryItem(name: "session_id", value: sessionId),
            URLQueryItem(name: "token", value: token),
        ]
        return components.url
    }

    private func parseIceServers(from turnDict: [String: Any]?) -> [RTCIceServer] {
        guard let rawServers = turnDict?["iceServers"] as? [[String: Any]] else { return [] }
        var servers: [RTCIceServer] = []
        for s in rawServers {
            guard let urls = s["urls"] as? [String] else { continue }
            if let user = s["username"] as? String, let cred = s["credential"] as? String {
                servers.append(RTCIceServer(urlStrings: urls, username: user, credential: cred))
            } else {
                servers.append(RTCIceServer(urlStrings: urls))
            }
        }
        return servers
    }

    private func handleHeartbeatResponse(data: Data, baseUrl: String, bearerToken: String) {
        guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let sessions = json["activeSessions"] as? [[String: Any]] else {
            return
        }
        let currentSid = currentSessionId()
        for session in sessions {
            guard let sid = session["sessionId"] as? String,
                  let state = session["state"] as? String,
                  let hostToken = session["hostSignalToken"] as? String else {
                continue
            }
            let viewerLabel = (session["viewerLabel"] as? String) ?? "Remote viewer"
            let targetWindowId = session["targetWindowId"] as? String

            if (state == "approved" || state == "connecting") && sid != currentSid {
                guard let wsUrl = buildSignalWsUrl(baseUrl: baseUrl, sessionId: sid, token: hostToken) else {
                    continue
                }
                let iceServers = parseIceServers(from: session["turnCredentials"] as? [String: Any])
                joinSession(
                    sessionId: sid,
                    signalWsUrl: wsUrl,
                    iceServers: iceServers,
                    viewerLabel: viewerLabel,
                    targetWindowId: targetWindowId
                )
                return
            }

            if state == "pending" && markPromptedIfNew(sid) {
                promptLocalSessionConsent(
                    baseUrl: baseUrl,
                    bearerToken: bearerToken,
                    sessionId: sid,
                    hostToken: hostToken,
                    viewerLabel: viewerLabel,
                    targetWindowId: targetWindowId
                )
                return
            }
        }
    }

    private func promptLocalSessionConsent(
        baseUrl: String,
        bearerToken: String,
        sessionId: String,
        hostToken: String,
        viewerLabel: String,
        targetWindowId: String?
    ) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            let alert = NSAlert()
            alert.alertStyle = .informational
            alert.messageText = "允许远程桌面连接？"
            alert.informativeText = "控制端「\(viewerLabel)」正在请求控制本机屏幕与 AI 桌面窗口。"
            alert.addButton(withTitle: "允许连接")
            alert.addButton(withTitle: "拒绝")
            let allowed = alert.runModal() == .alertFirstButtonReturn
            let action = allowed ? "approve" : "reject"
            guard let actionUrl = URL(string: "\(baseUrl)/api/desk/sessions/\(sessionId)/\(action)") else {
                return
            }
            Task {
                var req = URLRequest(url: actionUrl)
                req.httpMethod = "POST"
                req.setValue("application/json", forHTTPHeaderField: "content-type")
                req.setValue("Bearer \(bearerToken)", forHTTPHeaderField: "authorization")
                req.httpBody = Data("{}".utf8)
                guard let (respData, resp) = try? await URLSession.shared.data(for: req),
                      let http = resp as? HTTPURLResponse,
                      (200..<300).contains(http.statusCode),
                      allowed,
                      let wsUrl = self.buildSignalWsUrl(baseUrl: baseUrl, sessionId: sessionId, token: hostToken) else {
                    return
                }
                let json = try? JSONSerialization.jsonObject(with: respData) as? [String: Any]
                let iceServers = self.parseIceServers(from: json?["turnCredentials"] as? [String: Any])
                self.joinSession(
                    sessionId: sessionId,
                    signalWsUrl: wsUrl,
                    iceServers: iceServers,
                    viewerLabel: viewerLabel,
                    targetWindowId: targetWindowId
                )
            }
        }
    }

    public func stopHeartbeatLoop() {
        heartbeatTimer?.cancel()
        heartbeatTimer = nil
    }
}
