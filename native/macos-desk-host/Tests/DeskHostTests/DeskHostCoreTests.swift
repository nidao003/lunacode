import XCTest
@testable import DeskHostCore

final class DeskHostCoreTests: XCTestCase {
    func testSdpWhitelistAcceptsH264OpusAndRejectsDisallowedMedia() {
        let valid = """
        v=0
        m=video 9 UDP/TLS/RTP/SAVPF 96
        a=rtpmap:96 H264/90000
        m=audio 9 UDP/TLS/RTP/SAVPF 111
        a=rtpmap:111 opus/48000/2
        m=application 9 UDP/DTLS/SCTP webrtc-datachannel
        """
        XCTAssertEqual(DeskSecurity.validateSdpWhitelist(valid), DeskSdpValidationResult(ok: true))

        let bad = "v=0\nm=message 9 TCP/MSRP *"
        XCTAssertFalse(DeskSecurity.validateSdpWhitelist(bad).ok)

        let vp8Only = "v=0\nm=video 9 UDP/TLS/RTP/SAVPF 96\na=rtpmap:96 VP8/90000"
        XCTAssertEqual(DeskSecurity.validateSdpWhitelist(vp8Only).reason, "video_missing_h264")
    }

    func testSanitizeFileNameBlocksTraversal() {
        XCTAssertEqual(DeskSecurity.sanitizeFileName("../../etc/passwd"), "passwd")
        XCTAssertEqual(DeskSecurity.sanitizeFileName("..hidden\0file?.png"), "hiddenfile_.png")
        XCTAssertEqual(DeskSecurity.sanitizeFileName("../.."), "download.bin")
    }

    func testHostStateMachineCoversAllCriticalStates() {
        let sm = HostStateMachine(
            deskEnabled: false,
            permissions: TCCPermissionStatus(screenRecording: false, accessibility: false),
            displayCount: 1
        )
        XCTAssertEqual(sm.currentSnapshot().state, .disabled)
        XCTAssertEqual(sm.update(deskEnabled: true).reasonCode, .permScreenMissing)
        XCTAssertEqual(
            sm.update(permissions: TCCPermissionStatus(screenRecording: true, accessibility: false)).reasonCode,
            .permAccessibilityMissing
        )
        XCTAssertEqual(
            sm.update(permissions: TCCPermissionStatus(screenRecording: true, accessibility: true), displayCount: 0).reasonCode,
            .headlessNoDisplay
        )
        XCTAssertEqual(sm.update(displayCount: 1).state, .idle)
        XCTAssertEqual(sm.update(waitingConsent: true).state, .waitingConsent)
        XCTAssertEqual(sm.update(connecting: true).state, .connecting)
        XCTAssertEqual(sm.update(liveSessionId: .some("s-1")).state, .live)
        XCTAssertEqual(sm.update(isLocked: true).state, .locked)
        XCTAssertEqual(sm.update(isSleeping: true).state, .sleeping)
    }

    func testAllSixAgentAdaptersMatchAndDetectSignals() {
        let registry = AdapterRegistry.default
        XCTAssertEqual(registry.resolve(bundleId: "com.openai.codex", appName: "Codex", title: "Task")?.appId, .codex)
        XCTAssertEqual(registry.resolve(bundleId: "com.googlecode.iterm2", appName: "iTerm2", title: "claude code")?.appId, .claudeCode)
        XCTAssertEqual(registry.resolve(bundleId: "com.anthropic.claude", appName: "Claude", title: "Chat")?.appId, .claudeDesktop)
        XCTAssertEqual(registry.resolve(bundleId: "com.google.antigravity", appName: "Antigravity", title: "repo")?.appId, .antigravity)
        XCTAssertEqual(registry.resolve(bundleId: "com.todesktop.cursor", appName: "Cursor", title: "main.ts")?.appId, .cursor)
        XCTAssertEqual(registry.resolve(bundleId: "com.apple.Terminal", appName: "Terminal", title: "zsh")?.appId, .terminal)
        XCTAssertNil(registry.resolve(bundleId: "com.apple.Notes", appName: "Notes", title: "Scratch"))

        let antigravity = AntigravityAdapter()
        let approval = antigravity.detectState(signals: AgentAppSignals(
            windowTitle: "Project",
            axButtonTitles: ["Approve", "Reject"],
            axTextSnippets: ["Run build?"]
        ))
        XCTAssertEqual(approval.state, .awaitingApproval)
        XCTAssertEqual(approval.confidence, .strong)
    }

    func testTaskDetectorEnforcesDebounceStrongSignalGateAndFalsePositiveElevation() {
        let detector = TaskDetector(baseDebounceMs: 2_000)

        // Weak awaiting-approval must downgrade to asking (weak).
        let downgraded = detector.evaluate(
            windowId: "w1",
            appId: .cursor,
            rawSignal: DetectedTaskSignal(state: .awaitingApproval, confidence: .weak, reason: "启发式猜测"),
            nowMs: 1_000
        )
        // Not committed yet before debounce window passes.
        XCTAssertEqual(downgraded.state, .idleUnknown)
        let afterDebounce = detector.evaluate(
            windowId: "w1",
            appId: .cursor,
            rawSignal: DetectedTaskSignal(state: .awaitingApproval, confidence: .weak, reason: "启发式猜测"),
            nowMs: 3_100
        )
        XCTAssertEqual(afterDebounce.state, .asking)
        XCTAssertEqual(afterDebounce.confidence, .weak)

        // False positive increases debounce threshold.
        detector.markFalsePositive(appId: .cursor)
        XCTAssertEqual(detector.debounceMs(for: .cursor), 4_000)
    }

    func testMonotonicSeqGuardRejectsReplays() {
        let guardSeq = MonotonicSeqGuard()
        XCTAssertTrue(guardSeq.accept(0))
        XCTAssertFalse(guardSeq.accept(0))
        XCTAssertTrue(guardSeq.accept(3))
        XCTAssertFalse(guardSeq.accept(2))
        XCTAssertEqual(guardSeq.current, 3)
    }

    func testRuntimeControlDispatchUpdatesQualityRaisesDebounceAndIgnoresMalformedJson() {
        let sm = HostStateMachine(
            deskEnabled: true,
            permissions: TCCPermissionStatus(screenRecording: true, accessibility: true),
            displayCount: 1
        )
        let detector = TaskDetector(baseDebounceMs: 2_000)
        let runtime = DeskHostRuntime(stateMachine: sm, taskDetector: detector)

        // Malformed JSON must not crash.
        runtime.handleControlMessageData(Data("not-json".utf8))

        // quality.set updates active preset.
        runtime.handleControlMessageData(Data("{\"type\":\"quality.set\",\"preset\":\"crisp\"}".utf8))
        XCTAssertEqual(runtime.qualityPreset(), .crisp)

        // agent.false_positive elevates local debounce threshold.
        runtime.handleControlMessageData(Data("{\"type\":\"agent.false_positive\",\"windowId\":\"w1\",\"appId\":\"antigravity\",\"reportedState\":\"asking\"}".utf8))
        XCTAssertEqual(detector.debounceMs(for: .antigravity), 4_000)
    }

    func testFileTransferManagerSupportsResumeSha256AndRejectsTampering() throws {
        let tmpDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("lunacode-desk-ft-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tmpDir) }

        let mgr = FileTransferManager(stagingDir: tmpDir)
        var sentControls: [[String: Any]] = []
        var completedData: Data?
        var completedName: String?

        mgr.onSendControlJson = { data in
            if let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                sentControls.append(obj)
            }
        }
        mgr.onFileCompleted = { transfer, data in
            completedName = transfer.fileName
            completedData = data
            return (ok: true, message: "ok", fallbackSavedPath: "/tmp/\(transfer.fileName)")
        }

        let payload = Data("hello world".utf8) + Data(repeating: 0x41, count: 40)
        let part0 = payload.prefix(32)
        let part1 = payload.suffix(from: 32)
        let hash = FileTransferManager.sha256Hex(payload)

        // Pre-seed chunk 0 to verify resume negotiation.
        try FileManager.default.createDirectory(at: tmpDir, withIntermediateDirectories: true)
        try part0.write(to: tmpDir.appendingPathComponent("tx-1.part"))

        let offer = try JSONSerialization.data(withJSONObject: [
            "type": "file.offer",
            "transferId": "tx-1",
            "windowId": "w-1",
            "kind": "file",
            "fileName": "../../evil.txt",
            "mimeType": "text/plain",
            "sizeBytes": payload.count,
            "sha256": hash,
            "chunkSize": 32,
            "totalChunks": 2,
        ])
        mgr.handleMessage(data: offer, isBinary: false)
        XCTAssertEqual(sentControls.last?["type"] as? String, "file.resume")
        XCTAssertEqual(sentControls.last?["nextChunkIndex"] as? Int, 1)

        let chunk1 = try XCTUnwrap(FileTransferManager.encodeChunk(transferId: "tx-1", chunkIndex: 1, payload: Data(part1)))
        mgr.handleMessage(data: chunk1, isBinary: true)
        XCTAssertEqual(completedName, "evil.txt")
        XCTAssertEqual(completedData, payload)
        XCTAssertEqual(sentControls.last?["type"] as? String, "file.complete")
        XCTAssertEqual(sentControls.last?["sha256Verified"] as? Bool, true)

        // Tampered payload must fail SHA-256 verification.
        let badOffer = try JSONSerialization.data(withJSONObject: [
            "type": "file.offer",
            "transferId": "tx-bad",
            "windowId": "w-1",
            "kind": "file",
            "fileName": "bad.bin",
            "mimeType": "application/octet-stream",
            "sizeBytes": 4,
            "sha256": String(repeating: "0", count: 64),
            "chunkSize": 4,
            "totalChunks": 1,
        ])
        mgr.handleMessage(data: badOffer, isBinary: false)
        let badChunk = try XCTUnwrap(FileTransferManager.encodeChunk(transferId: "tx-bad", chunkIndex: 0, payload: Data([1, 2, 3, 4])))
        mgr.handleMessage(data: badChunk, isBinary: true)
        XCTAssertEqual(sentControls.last?["type"] as? String, "file.error")
        XCTAssertEqual(sentControls.last?["reason"] as? String, "sha256_mismatch")
    }

    func testAudioCodecRoundTripAndSilenceGate() {
        let samples: [Int16] = [0, 120, -240, 32767, -32768]
        let packet = DeskAudioPacket(sampleRate: 24_000, channels: 1, seq: 99, flags: 0, pcmInt16: samples)
        let encoded = DeskAudioCodec.encode(packet)
        let decoded = DeskAudioCodec.decode(encoded)
        XCTAssertEqual(decoded, packet)
        XCTAssertTrue(DeskAudioCodec.isSilent(samples: [0, 5, -10]))
        XCTAssertFalse(DeskAudioCodec.isSilent(samples: [0, 5, -120]))
    }

    func testClipboardEnvelopeRoundTripAndPlainTextCompat() throws {
        let textEnv = DeskClipboardEnvelope.text("hello desk")
        let textData = try XCTUnwrap(textEnv.encodeJsonData())
        XCTAssertEqual(DeskClipboardEnvelope.decode(textData), textEnv)

        let png = Data([0x89, 0x50, 0x4e, 0x47])
        let imgEnv = DeskClipboardEnvelope.imagePng(png)
        let imgData = try XCTUnwrap(imgEnv.encodeJsonData())
        XCTAssertEqual(DeskClipboardEnvelope.decode(imgData), imgEnv)

        XCTAssertEqual(DeskClipboardEnvelope.decode(Data("legacy text".utf8)), .text("legacy text"))
    }

    func testCalibratedAdaptersMatchRealBundleIdsAndCliPatterns() {
        let registry = AdapterRegistry.default
        XCTAssertEqual(
            registry.resolve(bundleId: "com.todesktop.230313mzl4w4u92", appName: "Cursor", title: "app.ts")?.appId,
            .cursor
        )
        XCTAssertEqual(
            registry.resolve(bundleId: "com.anthropic.claudefordesktop", appName: "Claude", title: "Chat")?.appId,
            .claudeDesktop
        )
        let antigravity = AntigravityAdapter()
        let cnApproval = antigravity.detectState(signals: AgentAppSignals(
            windowTitle: "lunacode",
            axButtonTitles: ["允许", "拒绝"],
            axTextSnippets: ["是否执行命令"]
        ))
        XCTAssertEqual(cnApproval.state, .awaitingApproval)
        XCTAssertEqual(cnApproval.confidence, .strong)

        let terminal = TerminalAdapter()
        let cliApproval = terminal.detectState(signals: AgentAppSignals(
            windowTitle: "zsh",
            terminalLogTail: "Do you want to proceed? [y/n]"
        ))
        XCTAssertEqual(cliApproval.state, .awaitingApproval)
        XCTAssertEqual(cliApproval.confidence, .strong)
    }

    func testMultiDisplayLayoutHandlesNegativeCoordinatesAndCoreImageYFlip() throws {
        let displays = [
            DeskDisplayInfo(id: "main", name: "Main", x: 0, y: 0, width: 1920, height: 1080, scale: 2, isPrimary: true),
            DeskDisplayInfo(id: "left", name: "Left", x: -1440, y: 180, width: 1440, height: 900, scale: 2, isPrimary: false),
        ]
        let full = try XCTUnwrap(MultiDisplayLayout.compute(displays: displays, maxCanvasWidth: 3840))
        XCTAssertEqual(full.unionBounds, CGRect(x: -1440, y: 0, width: 3360, height: 1080))
        XCTAssertEqual(full.canvasWidth, 3360)
        XCTAssertEqual(full.canvasHeight, 1080)
        XCTAssertEqual(full.tiles.count, 2)

        let leftTile = try XCTUnwrap(full.tiles.first(where: { $0.displayId == "left" }))
        let mainTile = try XCTUnwrap(full.tiles.first(where: { $0.displayId == "main" }))
        XCTAssertEqual(leftTile.cgRect, CGRect(x: 0, y: 180, width: 1440, height: 900))
        // Bottom-aligned with main (1080), so CoreImage bottom-left Y must be 0.
        XCTAssertEqual(leftTile.ciRect, CGRect(x: 0, y: 0, width: 1440, height: 900))
        XCTAssertEqual(mainTile.cgRect, CGRect(x: 1440, y: 0, width: 1920, height: 1080))
        XCTAssertEqual(mainTile.ciRect, CGRect(x: 1440, y: 0, width: 1920, height: 1080))

        // Downscaled canvas stays even-aligned for H.264 / VideoToolbox.
        let scaled = try XCTUnwrap(MultiDisplayLayout.compute(displays: displays, maxCanvasWidth: 2560))
        XCTAssertEqual(scaled.canvasWidth % 2, 0)
        XCTAssertEqual(scaled.canvasHeight % 2, 0)
        XCTAssertLessThanOrEqual(scaled.canvasWidth, 2560)
    }

    func testWindowThumbnailCapturerClampsSizeAndEnforcesPayloadLimit() throws {
        let size = WindowThumbnailCapturer.computeThumbnailSize(width: 1440, height: 900, maxWidth: 320)
        XCTAssertEqual(size.width, 320)
        XCTAssertEqual(size.height, 200)

        let win = DeskWindowInfo(
            windowId: "w-9",
            appId: .antigravity,
            appName: "Antigravity",
            processId: 123,
            title: "demo",
            width: 1440,
            height: 900
        )
        let okData = try XCTUnwrap(WindowThumbnailCapturer.encodeThumbnailMessage(
            window: win,
            jpegData: Data([0xff, 0xd8, 0xff, 0xd9]),
            width: size.width,
            height: size.height,
            capturedAtMs: 1_700_000_000_000
        ))
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: okData) as? [String: Any])
        XCTAssertEqual(json["type"] as? String, "window.thumbnail")
        XCTAssertEqual(json["windowId"] as? String, "w-9")
        XCTAssertEqual(json["mimeType"] as? String, "image/jpeg")

        // Oversized thumbnail (>48KB) must be dropped to protect DataChannel.
        let oversized = WindowThumbnailCapturer.encodeThumbnailMessage(
            window: win,
            jpegData: Data(repeating: 0xab, count: DeskProtocol.maxThumbnailBytes + 1),
            width: size.width,
            height: size.height,
            capturedAtMs: 1_700_000_000_000
        )
        XCTAssertNil(oversized)
    }

    func testRuntimeTracksConnectConfiguredStateInMemoryOnly() {
        let sm = HostStateMachine(
            deskEnabled: true,
            permissions: TCCPermissionStatus(screenRecording: true, accessibility: true),
            displayCount: 1
        )
        let runtime = DeskHostRuntime(stateMachine: sm)
        XCTAssertFalse(runtime.isConnectConfigured())
        runtime.configureConnect(
            baseUrl: "https://connect.example.com:8443/",
            environmentId: "env-test-1",
            bearerToken: "ephemeral-token"
        )
        XCTAssertTrue(runtime.isConnectConfigured())
        runtime.stopHeartbeatLoop()
    }

    func testEventInjectorMapsPunctuationNavigationAndFunctionKeys() {
        let requiredDomCodes = [
            "Minus", "Equal", "BracketLeft", "BracketRight", "Backslash",
            "Semicolon", "Quote", "Comma", "Period", "Slash", "Backquote",
            "Home", "End", "PageUp", "PageDown",
            "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12",
        ]
        for code in requiredDomCodes {
            XCTAssertNotNil(EventInjector.virtualKeyCode(forDomCode: code), "Missing macOS keyCode for \(code)")
        }
    }
}
