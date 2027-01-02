import AudioToolbox
import CoreMedia
import CoreVideo
import Foundation
import ScreenCaptureKit

public enum ScreenCapturerError: Error, Sendable {
    case permissionMissing
    case targetNotFound
}

private final class MultiDisplayStreamAdapter: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    private let displayId: CGDirectDisplayID
    private let onScreen: (CGDirectDisplayID, CVPixelBuffer, Int64) -> Void
    private let onAudio: ((CMSampleBuffer) -> Void)?
    private let onStop: (Error?) -> Void

    init(
        displayId: CGDirectDisplayID,
        onScreen: @escaping (CGDirectDisplayID, CVPixelBuffer, Int64) -> Void,
        onAudio: ((CMSampleBuffer) -> Void)?,
        onStop: @escaping (Error?) -> Void
    ) {
        self.displayId = displayId
        self.onScreen = onScreen
        self.onAudio = onAudio
        self.onStop = onStop
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard CMSampleBufferIsValid(sampleBuffer) else { return }
        if type == .audio {
            onAudio?(sampleBuffer)
            return
        }
        guard type == .screen, let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else {
            return
        }
        let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
        let timeNs = Int64(CMTimeGetSeconds(pts) * 1_000_000_000)
        onScreen(displayId, pixelBuffer, timeNs)
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        onStop(error)
    }
}

/// Captures a display, a single window, or a composited multi-display canvas via ScreenCaptureKit,
/// emitting raw CVPixelBuffers into libwebrtc's RTCVideoSource and optional 24kHz mono Int16 PCM packets (LAU1).
public final class ScreenCapturer: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    private var stream: SCStream?
    private var multiStreams: [SCStream] = []
    private var multiAdapters: [MultiDisplayStreamAdapter] = []
    private var multiPrimaryStream: SCStream?
    private var compositor: MultiDisplayCompositor?

    private var lastFilter: SCContentFilter?
    private var lastWidth: Int = 1920
    private var lastHeight: Int = 1080
    private var lastPreset: DeskQualityPreset = .balanced
    private var lastCapturesAudio = false
    private var activeMode: DeskViewMode = .display
    private var activeCaptureBounds: CGRect = CGDisplayBounds(CGMainDisplayID())
    private var activeDisplayCount: Int = 1

    private let sampleQueue = DispatchQueue(label: "com.nidao003.lunacode.deskhost.capture", qos: .userInteractive)
    private let audioQueue = DispatchQueue(label: "com.nidao003.lunacode.deskhost.audio", qos: .userInitiated)
    private let audioLock = NSLock()
    private var pendingSamples: [Int16] = []
    private var audioSeq: UInt16 = 0
    private var consecutiveSilentFrames = 0

    public var onVideoFrame: ((CVPixelBuffer, Int64) -> Void)?
    public var onAudioFrame: ((Data) -> Void)?
    public var onWindowStopped: ((Error?) -> Void)?

    public func currentGeometry() -> (mode: DeskViewMode, bounds: CGRect, displayCount: Int) {
        audioLock.lock()
        defer { audioLock.unlock() }
        return (activeMode, activeCaptureBounds, activeDisplayCount)
    }

    public func startDisplayCapture(
        displayId: CGDirectDisplayID? = nil,
        preset: DeskQualityPreset = .balanced,
        capturesAudio: Bool = false,
        forceRestart: Bool = false
    ) async throws {
        guard CGPreflightScreenCaptureAccess() else {
            throw ScreenCapturerError.permissionMissing
        }
        await stopMultiStreams()
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
        let mainId = CGMainDisplayID()
        let targetDisplay =
            displayId.flatMap { id in content.displays.first(where: { $0.displayID == id }) }
            ?? content.displays.first(where: { $0.displayID == mainId })
            ?? content.displays.first
        guard let display = targetDisplay else {
            throw ScreenCapturerError.targetNotFound
        }
        let bounds = CGDisplayBounds(display.displayID)
        let filter = SCContentFilter(display: display, excludingWindows: [])
        let width = Int(display.width)
        let height = Int(display.height)
        storeLastConfig(
            filter: filter,
            width: width,
            height: height,
            preset: preset,
            capturesAudio: capturesAudio,
            mode: .display,
            bounds: bounds,
            displayCount: 1
        )
        let config = makeStreamConfig(width: width, height: height, preset: preset, capturesAudio: capturesAudio)
        try await startOrUpdate(filter: filter, config: config, forceRestart: forceRestart)
    }

    public func startWindowCapture(
        windowId: CGWindowID,
        preset: DeskQualityPreset = .crisp,
        capturesAudio: Bool = false,
        forceRestart: Bool = false
    ) async throws {
        guard CGPreflightScreenCaptureAccess() else {
            throw ScreenCapturerError.permissionMissing
        }
        await stopMultiStreams()
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
        guard let window = content.windows.first(where: { $0.windowID == windowId }) else {
            throw ScreenCapturerError.targetNotFound
        }
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let width = max(2, Int(window.frame.width))
        let height = max(2, Int(window.frame.height))
        storeLastConfig(
            filter: filter,
            width: width,
            height: height,
            preset: preset,
            capturesAudio: capturesAudio,
            mode: .window,
            bounds: window.frame,
            displayCount: 1
        )
        let config = makeStreamConfig(width: width, height: height, preset: preset, capturesAudio: capturesAudio)
        config.ignoreShadowsSingleWindow = true
        config.scalesToFit = true
        try await startOrUpdate(filter: filter, config: config, forceRestart: forceRestart)
    }

    public func startMultiDisplayCapture(
        preset: DeskQualityPreset = .balanced,
        capturesAudio: Bool = false
    ) async throws {
        guard CGPreflightScreenCaptureAccess() else {
            throw ScreenCapturerError.permissionMissing
        }
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
        guard !content.displays.isEmpty else {
            throw ScreenCapturerError.targetNotFound
        }
        if content.displays.count == 1 {
            try await startDisplayCapture(
                displayId: content.displays[0].displayID,
                preset: preset,
                capturesAudio: capturesAudio
            )
            setGeometry(mode: .multi, bounds: CGDisplayBounds(content.displays[0].displayID), displayCount: 1)
            return
        }

        await stopSingleStream()
        await stopMultiStreams()

        let mainId = CGMainDisplayID()
        let displayInfos = content.displays.enumerated().map { idx, disp -> DeskDisplayInfo in
            let bounds = CGDisplayBounds(disp.displayID)
            return DeskDisplayInfo(
                id: String(disp.displayID),
                name: disp.displayID == mainId ? "主显示器" : "显示器 \(idx + 1)",
                x: Double(bounds.origin.x),
                y: Double(bounds.origin.y),
                width: Double(disp.width),
                height: Double(disp.height),
                scale: 1.0,
                isPrimary: disp.displayID == mainId
            )
        }
        let maxCanvasWidth: Int
        switch preset {
        case .smooth: maxCanvasWidth = 1920
        case .balanced: maxCanvasWidth = 2560
        case .crisp: maxCanvasWidth = 3840
        }
        guard let layout = MultiDisplayLayout.compute(displays: displayInfos, maxCanvasWidth: maxCanvasWidth) else {
            throw ScreenCapturerError.targetNotFound
        }

        let nextCompositor = MultiDisplayCompositor(layout: layout, maxFramerate: preset.maxFramerate)
        nextCompositor.onCompositeFrame = { [weak self] buffer, timeNs in
            self?.onVideoFrame?(buffer, timeNs)
        }

        var createdStreams: [SCStream] = []
        var createdAdapters: [MultiDisplayStreamAdapter] = []
        var primaryStream: SCStream?
        var primaryWidth = Int(content.displays[0].width)
        var primaryHeight = Int(content.displays[0].height)
        let primaryDisplayId = content.displays.first(where: { $0.displayID == mainId })?.displayID ?? content.displays[0].displayID

        for disp in content.displays {
            let isPrimary = disp.displayID == primaryDisplayId
            let filter = SCContentFilter(display: disp, excludingWindows: [])
            let cfg = makeStreamConfig(
                width: Int(disp.width),
                height: Int(disp.height),
                preset: preset,
                capturesAudio: isPrimary ? capturesAudio : false
            )
            let adapter = MultiDisplayStreamAdapter(
                displayId: disp.displayID,
                onScreen: { [weak nextCompositor] dispId, pixelBuffer, timeNs in
                    nextCompositor?.updateFrame(displayId: dispId, pixelBuffer: pixelBuffer, timeStampNs: timeNs)
                },
                onAudio: isPrimary ? { [weak self] sampleBuffer in
                    self?.handleAudioSampleBuffer(sampleBuffer)
                } : nil,
                onStop: { [weak self] error in
                    self?.onWindowStopped?(error)
                }
            )
            let dispStream = SCStream(filter: filter, configuration: cfg, delegate: adapter)
            try dispStream.addStreamOutput(adapter, type: .screen, sampleHandlerQueue: sampleQueue)
            if isPrimary {
                try dispStream.addStreamOutput(adapter, type: .audio, sampleHandlerQueue: audioQueue)
                primaryStream = dispStream
                primaryWidth = Int(disp.width)
                primaryHeight = Int(disp.height)
            }
            try await dispStream.startCapture()
            createdStreams.append(dispStream)
            createdAdapters.append(adapter)
        }

        storeMultiState(
            compositor: nextCompositor,
            streams: createdStreams,
            adapters: createdAdapters,
            primaryStream: primaryStream,
            primaryWidth: primaryWidth,
            primaryHeight: primaryHeight,
            preset: preset,
            capturesAudio: capturesAudio,
            bounds: layout.unionBounds,
            displayCount: content.displays.count
        )
    }

    public func updateAudioEnabled(_ enabled: Bool) async throws {
        guard let snapshot = readLastConfigForAudioUpdate(enabled: enabled) else {
            return
        }
        let targetStream = snapshot.multiPrimary ?? stream
        guard let existing = targetStream else { return }
        let config = makeStreamConfig(
            width: snapshot.width,
            height: snapshot.height,
            preset: snapshot.preset,
            capturesAudio: enabled
        )
        try await existing.updateConfiguration(config)
    }

    public func stop() async {
        resetAudioBuffer()
        await stopSingleStream()
        await stopMultiStreams()
    }

    private func stopSingleStream() async {
        guard let existing = stream else { return }
        stream = nil
        try? await existing.stopCapture()
    }

    private func stopMultiStreams() async {
        let taken = takeMultiState()
        for existing in taken.streams {
            try? await existing.stopCapture()
        }
        taken.compositor?.reset()
    }

    private func setGeometry(mode: DeskViewMode, bounds: CGRect, displayCount: Int) {
        audioLock.lock()
        activeMode = mode
        activeCaptureBounds = bounds
        activeDisplayCount = displayCount
        audioLock.unlock()
    }

    private func storeLastConfig(
        filter: SCContentFilter,
        width: Int,
        height: Int,
        preset: DeskQualityPreset,
        capturesAudio: Bool,
        mode: DeskViewMode,
        bounds: CGRect,
        displayCount: Int
    ) {
        audioLock.lock()
        lastFilter = filter
        lastWidth = width
        lastHeight = height
        lastPreset = preset
        lastCapturesAudio = capturesAudio
        activeMode = mode
        activeCaptureBounds = bounds
        activeDisplayCount = displayCount
        audioLock.unlock()
    }

    private func storeMultiState(
        compositor: MultiDisplayCompositor,
        streams: [SCStream],
        adapters: [MultiDisplayStreamAdapter],
        primaryStream: SCStream?,
        primaryWidth: Int,
        primaryHeight: Int,
        preset: DeskQualityPreset,
        capturesAudio: Bool,
        bounds: CGRect,
        displayCount: Int
    ) {
        audioLock.lock()
        self.compositor = compositor
        self.multiStreams = streams
        self.multiAdapters = adapters
        self.multiPrimaryStream = primaryStream
        self.lastFilter = nil
        self.lastWidth = primaryWidth
        self.lastHeight = primaryHeight
        self.lastPreset = preset
        self.lastCapturesAudio = capturesAudio
        self.activeMode = .multi
        self.activeCaptureBounds = bounds
        self.activeDisplayCount = displayCount
        audioLock.unlock()
    }

    private func takeMultiState() -> (compositor: MultiDisplayCompositor?, streams: [SCStream]) {
        audioLock.lock()
        defer { audioLock.unlock() }
        let comp = compositor
        let list = multiStreams
        compositor = nil
        multiStreams = []
        multiAdapters = []
        multiPrimaryStream = nil
        return (comp, list)
    }

    private func readLastConfigForAudioUpdate(enabled: Bool) -> (width: Int, height: Int, preset: DeskQualityPreset, multiPrimary: SCStream?)? {
        audioLock.lock()
        defer { audioLock.unlock() }
        guard lastFilter != nil || multiPrimaryStream != nil else { return nil }
        lastCapturesAudio = enabled
        if !enabled {
            pendingSamples.removeAll(keepingCapacity: true)
            consecutiveSilentFrames = 0
        }
        return (lastWidth, lastHeight, lastPreset, multiPrimaryStream)
    }

    private func resetAudioBuffer() {
        audioLock.lock()
        pendingSamples.removeAll(keepingCapacity: false)
        consecutiveSilentFrames = 0
        lastFilter = nil
        audioLock.unlock()
    }

    private func startOrUpdate(
        filter: SCContentFilter,
        config: SCStreamConfiguration,
        forceRestart: Bool = false
    ) async throws {
        if forceRestart {
            await stopSingleStream()
        } else if let existing = stream {
            do {
                try await existing.updateContentFilter(filter)
                try await existing.updateConfiguration(config)
                return
            } catch {
                // Existing stream may have already stopped (e.g. virtual display teardown); rebuild cleanly.
                await stopSingleStream()
            }
        }
        let next = SCStream(filter: filter, configuration: config, delegate: self)
        try next.addStreamOutput(self, type: .screen, sampleHandlerQueue: sampleQueue)
        try next.addStreamOutput(self, type: .audio, sampleHandlerQueue: audioQueue)
        try await next.startCapture()
        self.stream = next
    }

    private func makeStreamConfig(
        width: Int,
        height: Int,
        preset: DeskQualityPreset,
        capturesAudio: Bool
    ) -> SCStreamConfiguration {
        let cfg = SCStreamConfiguration()
        let maxDim: Int
        switch preset {
        case .smooth: maxDim = 1280
        case .balanced: maxDim = 1920
        case .crisp: maxDim = max(width, height)
        }
        let scale = max(1, max(width, height)) > maxDim ? Double(maxDim) / Double(max(width, height)) : 1.0
        cfg.width = max(2, Int(Double(width) * scale) & ~1)
        cfg.height = max(2, Int(Double(height) * scale) & ~1)
        cfg.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(preset.maxFramerate))
        cfg.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
        cfg.queueDepth = 4
        cfg.showsCursor = true
        cfg.capturesAudio = capturesAudio
        cfg.excludesCurrentProcessAudio = true
        cfg.sampleRate = DeskProtocol.audioSampleRate
        cfg.channelCount = DeskProtocol.audioChannels
        return cfg
    }

    private func handleAudioSampleBuffer(_ sampleBuffer: CMSampleBuffer) {
        guard let onAudioFrame,
              let formatDesc = CMSampleBufferGetFormatDescription(sampleBuffer),
              let asbdPtr = CMAudioFormatDescriptionGetStreamBasicDescription(formatDesc) else {
            return
        }
        let asbd = asbdPtr.pointee
        let channels = max(1, Int(asbd.mChannelsPerFrame))
        let isFloat = (asbd.mFormatFlags & kAudioFormatFlagIsFloat) != 0
        let isNonInterleaved = (asbd.mFormatFlags & kAudioFormatFlagIsNonInterleaved) != 0

        var blockBuffer: CMBlockBuffer?
        let ablSize = MemoryLayout<AudioBufferList>.size + max(0, channels - 1) * MemoryLayout<AudioBuffer>.size
        let ablRaw = UnsafeMutableRawPointer.allocate(byteCount: ablSize, alignment: MemoryLayout<AudioBufferList>.alignment)
        defer { ablRaw.deallocate() }
        let ablPtr = ablRaw.assumingMemoryBound(to: AudioBufferList.self)

        let status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sampleBuffer,
            bufferListSizeNeededOut: nil,
            bufferListOut: ablPtr,
            bufferListSize: ablSize,
            blockBufferAllocator: nil,
            blockBufferMemoryAllocator: nil,
            flags: 0,
            blockBufferOut: &blockBuffer
        )
        guard status == noErr else { return }

        let buffers = UnsafeMutableAudioBufferListPointer(ablPtr)
        guard let firstBuffer = buffers.first, let firstData = firstBuffer.mData else { return }

        var monoInt16: [Int16] = []
        if isFloat {
            if isNonInterleaved {
                let sampleCount = Int(firstBuffer.mDataByteSize) / MemoryLayout<Float>.size
                monoInt16.reserveCapacity(sampleCount)
                let ch0 = firstData.assumingMemoryBound(to: Float.self)
                let ch1 = buffers.count > 1 ? buffers[1].mData?.assumingMemoryBound(to: Float.self) : nil
                for i in 0..<sampleCount {
                    let mixed = ch1 != nil ? (ch0[i] + ch1![i]) * 0.5 : ch0[i]
                    let clamped = max(-1.0, min(1.0, mixed))
                    monoInt16.append(Int16(clamped * Float(Int16.max)))
                }
            } else {
                let floatCount = Int(firstBuffer.mDataByteSize) / MemoryLayout<Float>.size
                let frameCount = floatCount / channels
                monoInt16.reserveCapacity(frameCount)
                let ptr = firstData.assumingMemoryBound(to: Float.self)
                for f in 0..<frameCount {
                    var sum: Float = 0
                    for c in 0..<channels {
                        sum += ptr[f * channels + c]
                    }
                    let clamped = max(-1.0, min(1.0, sum / Float(channels)))
                    monoInt16.append(Int16(clamped * Float(Int16.max)))
                }
            }
        } else {
            let intCount = Int(firstBuffer.mDataByteSize) / MemoryLayout<Int16>.size
            let frameCount = isNonInterleaved ? intCount : intCount / channels
            monoInt16.reserveCapacity(frameCount)
            let ptr = firstData.assumingMemoryBound(to: Int16.self)
            for f in 0..<frameCount {
                if isNonInterleaved {
                    monoInt16.append(ptr[f])
                } else {
                    var sum: Int32 = 0
                    for c in 0..<channels {
                        sum += Int32(ptr[f * channels + c])
                    }
                    monoInt16.append(Int16(sum / Int32(channels)))
                }
            }
        }

        let targetRate = UInt32(asbd.mSampleRate > 0 ? Int(asbd.mSampleRate) : DeskProtocol.audioSampleRate)
        let frameLen = DeskProtocol.audioFrameSamples
        var encodedPackets: [Data] = []

        audioLock.lock()
        guard lastCapturesAudio else {
            audioLock.unlock()
            return
        }
        pendingSamples.append(contentsOf: monoInt16)
        while pendingSamples.count >= frameLen {
            let slice = Array(pendingSamples.prefix(frameLen))
            pendingSamples.removeFirst(frameLen)
            if DeskAudioCodec.isSilent(samples: slice) {
                consecutiveSilentFrames += 1
                if consecutiveSilentFrames >= 5 {
                    continue
                }
            } else {
                consecutiveSilentFrames = 0
            }
            let packet = DeskAudioPacket(
                sampleRate: targetRate,
                channels: 1,
                seq: audioSeq,
                flags: 0,
                pcmInt16: slice
            )
            audioSeq &+= 1
            encodedPackets.append(DeskAudioCodec.encode(packet))
        }
        audioLock.unlock()

        for data in encodedPackets {
            onAudioFrame(data)
        }
    }

    public func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard CMSampleBufferIsValid(sampleBuffer) else { return }
        if type == .audio {
            handleAudioSampleBuffer(sampleBuffer)
            return
        }
        guard type == .screen,
              let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else {
            return
        }
        let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
        let timeNs = Int64(CMTimeGetSeconds(pts) * 1_000_000_000)
        onVideoFrame?(pixelBuffer, timeNs)
    }

    public func stream(_ stream: SCStream, didStopWithError error: Error) {
        if self.stream === stream {
            self.stream = nil
        }
        onWindowStopped?(error)
    }
}
