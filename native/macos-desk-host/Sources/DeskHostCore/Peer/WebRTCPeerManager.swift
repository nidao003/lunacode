import CoreVideo
import Foundation
import WebRTC

public protocol DeskPeerTransport: AnyObject {
    func pushVideoFrame(pixelBuffer: CVPixelBuffer, timeStampNs: Int64)
    func applyQualityPreset(_ preset: DeskQualityPreset)
    func createOffer(iceRestart: Bool, completion: @escaping (Result<String, Error>) -> Void)
    func createAnswer(completion: @escaping (Result<String, Error>) -> Void)
    func handleRemoteDescription(type: String, sdp: String, completion: @escaping (Error?) -> Void)
    func addRemoteCandidate(sdp: String, sdpMid: String?, sdpMLineIndex: Int32)
    func close()
}

/// Manages a WebRTC PeerConnection using libwebrtc's native VideoToolbox H.264 encoder factory.
public final class WebRTCPeerManager: NSObject, DeskPeerTransport, RTCPeerConnectionDelegate, RTCDataChannelDelegate, @unchecked Sendable {
    private static let factory: RTCPeerConnectionFactory = {
        RTCInitializeSSL()
        let encoderFactory = RTCDefaultVideoEncoderFactory()
        let decoderFactory = RTCDefaultVideoDecoderFactory()
        return RTCPeerConnectionFactory(encoderFactory: encoderFactory, decoderFactory: decoderFactory)
    }()

    private let peerConnection: RTCPeerConnection?
    private let videoSource: RTCVideoSource
    private let videoCapturer: RTCVideoCapturer
    private let videoTrack: RTCVideoTrack
    private var videoSender: RTCRtpSender?
    private var controlChannel: RTCDataChannel?
    private var clipboardChannel: RTCDataChannel?
    private var fileChannel: RTCDataChannel?
    private var audioChannel: RTCDataChannel?
    private var thumbsChannel: RTCDataChannel?
    private var statsChannel: RTCDataChannel?

    public var onIceCandidate: ((String, String?, Int32) -> Void)?
    public var onConnectionStateChange: ((String) -> Void)?
    public var onControlChannelOpen: (() -> Void)?
    public var onControlMessage: ((Data) -> Void)?
    public var onClipboardMessage: ((Data) -> Void)?
    public var onFileMessage: ((Data, Bool) -> Void)?

    public init(iceServers: [RTCIceServer]) {
        let source = Self.factory.videoSource(forScreenCast: true)
        self.videoSource = source
        self.videoCapturer = RTCVideoCapturer(delegate: source)
        let config = RTCConfiguration()
        config.iceServers = iceServers
        config.sdpSemantics = .unifiedPlan
        config.continualGatheringPolicy = .gatherContinually

        let constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
        let pc = Self.factory.peerConnection(with: config, constraints: constraints, delegate: nil)
        self.peerConnection = pc

        self.videoTrack = Self.factory.videoTrack(with: videoSource, trackId: "desk-video-0")

        super.init()
        pc?.delegate = self
    }

    private func ensureOutboundDataChannels() {
        guard let pc = peerConnection, controlChannel == nil else { return }
        let dcConfig = RTCDataChannelConfiguration()
        dcConfig.isOrdered = true
        if let control = pc.dataChannel(forLabel: DeskProtocol.controlChannel, configuration: dcConfig) {
            control.delegate = self
            self.controlChannel = control
        }
        if let clipboard = pc.dataChannel(forLabel: DeskProtocol.clipboardChannel, configuration: dcConfig) {
            clipboard.delegate = self
            self.clipboardChannel = clipboard
        }
        if let file = pc.dataChannel(forLabel: DeskProtocol.fileChannel, configuration: dcConfig) {
            file.delegate = self
            self.fileChannel = file
        }
        let audioConfig = RTCDataChannelConfiguration()
        audioConfig.isOrdered = false
        audioConfig.maxRetransmits = 0
        if let audio = pc.dataChannel(forLabel: DeskProtocol.audioChannel, configuration: audioConfig) {
            audio.delegate = self
            self.audioChannel = audio
        }
        if let thumbs = pc.dataChannel(forLabel: DeskProtocol.thumbsChannel, configuration: dcConfig) {
            thumbs.delegate = self
            self.thumbsChannel = thumbs
        }
        if let stats = pc.dataChannel(forLabel: DeskProtocol.statsChannel, configuration: dcConfig) {
            stats.delegate = self
            self.statsChannel = stats
        }
    }

    public func pushVideoFrame(pixelBuffer: CVPixelBuffer, timeStampNs: Int64) {
        let rtcBuffer = RTCCVPixelBuffer(pixelBuffer: pixelBuffer)
        let frame = RTCVideoFrame(buffer: rtcBuffer, rotation: ._0, timeStampNs: timeStampNs)
        videoSource.capturer(videoCapturer, didCapture: frame)
    }

    public func applyQualityPreset(_ preset: DeskQualityPreset) {
        guard let sender = videoSender else { return }
        let params = sender.parameters
        if let encoding = params.encodings.first {
            encoding.maxBitrateBps = NSNumber(value: preset.maxBitrateBps)
            encoding.maxFramerate = NSNumber(value: preset.maxFramerate)
            params.degradationPreference = NSNumber(value: RTCDegradationPreference.maintainResolution.rawValue)
            sender.parameters = params
        }
    }

    public func createOffer(iceRestart: Bool, completion: @escaping (Result<String, Error>) -> Void) {
        guard let pc = peerConnection else {
            completion(.failure(NSError(domain: "WebRTCPeerManager", code: -1)))
            return
        }
        if !iceRestart {
            if videoSender == nil {
                self.videoSender = pc.add(self.videoTrack, streamIds: ["desk-stream"])
            }
            ensureOutboundDataChannels()
        }
        var mandatory: [String: String] = ["OfferToReceiveVideo": "false", "OfferToReceiveAudio": "false"]
        if iceRestart {
            mandatory["IceRestart"] = "true"
        }
        let constraints = RTCMediaConstraints(mandatoryConstraints: mandatory, optionalConstraints: nil)
        pc.offer(for: constraints) { sdp, error in
            if let error {
                completion(.failure(error))
                return
            }
            guard let sdp else {
                completion(.failure(NSError(domain: "WebRTCPeerManager", code: -2)))
                return
            }
            pc.setLocalDescription(sdp) { setError in
                if let setError {
                    completion(.failure(setError))
                } else {
                    completion(.success(sdp.sdp))
                }
            }
        }
    }

    public func createAnswer(completion: @escaping (Result<String, Error>) -> Void) {
        guard let pc = peerConnection else {
            completion(.failure(NSError(domain: "WebRTCPeerManager", code: -1)))
            return
        }
        let constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
        pc.answer(for: constraints) { sdp, error in
            if let error {
                completion(.failure(error))
                return
            }
            guard let sdp else {
                completion(.failure(NSError(domain: "WebRTCPeerManager", code: -2)))
                return
            }
            pc.setLocalDescription(sdp) { setError in
                if let setError {
                    completion(.failure(setError))
                } else {
                    completion(.success(sdp.sdp))
                }
            }
        }
    }

    public func handleRemoteDescription(type: String, sdp: String, completion: @escaping (Error?) -> Void) {
        guard let pc = peerConnection else {
            completion(NSError(domain: "WebRTCPeerManager", code: -1))
            return
        }
        let check = DeskSecurity.validateSdpWhitelist(sdp)
        guard check.ok else {
            completion(NSError(domain: "WebRTCPeerManager", code: -3, userInfo: [NSLocalizedDescriptionKey: check.reason ?? "invalid_sdp"]))
            return
        }
        let sdpType: RTCSdpType = type == "offer" ? .offer : .answer
        let desc = RTCSessionDescription(type: sdpType, sdp: sdp)
        pc.setRemoteDescription(desc) { [weak self] error in
            guard let self else {
                completion(error)
                return
            }
            if error == nil && sdpType == .offer {
                if let videoTransceiver = pc.transceivers.first(where: { $0.mediaType == .video }) {
                    videoTransceiver.sender.track = self.videoTrack
                    videoTransceiver.setDirection(.sendOnly, error: nil)
                    self.videoSender = videoTransceiver.sender
                } else if self.videoSender == nil {
                    self.videoSender = pc.add(self.videoTrack, streamIds: ["desk-stream"])
                }
            }
            completion(error)
        }
    }

    public func addRemoteCandidate(sdp: String, sdpMid: String?, sdpMLineIndex: Int32) {
        let candidate = RTCIceCandidate(sdp: sdp, sdpMLineIndex: sdpMLineIndex, sdpMid: sdpMid)
        peerConnection?.add(candidate) { _ in }
    }

    public func sendControlData(_ data: Data) {
        guard controlChannel?.readyState == .open else { return }
        controlChannel?.sendData(RTCDataBuffer(data: data, isBinary: false))
    }

    public func sendClipboardData(_ data: Data) {
        guard clipboardChannel?.readyState == .open else { return }
        clipboardChannel?.sendData(RTCDataBuffer(data: data, isBinary: false))
    }

    public func sendFileText(_ data: Data) {
        guard fileChannel?.readyState == .open else { return }
        fileChannel?.sendData(RTCDataBuffer(data: data, isBinary: false))
    }

    public func sendFileBinary(_ data: Data) {
        guard fileChannel?.readyState == .open else { return }
        fileChannel?.sendData(RTCDataBuffer(data: data, isBinary: true))
    }

    public func sendAudioPacket(_ data: Data) {
        guard let ch = audioChannel, ch.readyState == .open, ch.bufferedAmount < 65_536 else { return }
        ch.sendData(RTCDataBuffer(data: data, isBinary: true))
    }

    public func sendThumbnailData(_ data: Data) {
        guard let ch = thumbsChannel, ch.readyState == .open, ch.bufferedAmount < 262_144 else { return }
        ch.sendData(RTCDataBuffer(data: data, isBinary: false))
    }

    public func close() {
        controlChannel?.close()
        clipboardChannel?.close()
        fileChannel?.close()
        audioChannel?.close()
        thumbsChannel?.close()
        statsChannel?.close()
        peerConnection?.close()
    }

    // MARK: - RTCPeerConnectionDelegate
    public func peerConnection(_ peerConnection: RTCPeerConnection, didChange stateChanged: RTCSignalingState) {}
    public func peerConnection(_ peerConnection: RTCPeerConnection, didAdd stream: RTCMediaStream) {}
    public func peerConnection(_ peerConnection: RTCPeerConnection, didRemove stream: RTCMediaStream) {}
    public func peerConnectionShouldNegotiate(_ peerConnection: RTCPeerConnection) {}
    public func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceConnectionState) {
        let label: String
        switch newState {
        case .connected, .completed: label = "live"
        case .checking: label = "connecting"
        case .disconnected, .failed: label = "disconnected"
        case .closed: label = "closed"
        default: label = "new"
        }
        onConnectionStateChange?(label)
    }
    public func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceGatheringState) {}
    public func peerConnection(_ peerConnection: RTCPeerConnection, didGenerate candidate: RTCIceCandidate) {
        onIceCandidate?(candidate.sdp, candidate.sdpMid, candidate.sdpMLineIndex)
    }
    public func peerConnection(_ peerConnection: RTCPeerConnection, didRemove candidates: [RTCIceCandidate]) {}
    public func peerConnection(_ peerConnection: RTCPeerConnection, didOpen dataChannel: RTCDataChannel) {
        dataChannel.delegate = self
        switch dataChannel.label {
        case DeskProtocol.controlChannel:
            self.controlChannel = dataChannel
            if dataChannel.readyState == .open {
                onControlChannelOpen?()
            }
        case DeskProtocol.clipboardChannel:
            self.clipboardChannel = dataChannel
        case DeskProtocol.fileChannel:
            self.fileChannel = dataChannel
        case DeskProtocol.audioChannel:
            self.audioChannel = dataChannel
        case DeskProtocol.thumbsChannel:
            self.thumbsChannel = dataChannel
        case DeskProtocol.statsChannel:
            self.statsChannel = dataChannel
        default:
            break
        }
    }

    // MARK: - RTCDataChannelDelegate
    public func dataChannelDidChangeState(_ dataChannel: RTCDataChannel) {
        if dataChannel.label == DeskProtocol.controlChannel && dataChannel.readyState == .open {
            onControlChannelOpen?()
        }
    }
    public func dataChannel(_ dataChannel: RTCDataChannel, didReceiveMessageWith buffer: RTCDataBuffer) {
        switch dataChannel.label {
        case DeskProtocol.controlChannel:
            onControlMessage?(buffer.data)
        case DeskProtocol.clipboardChannel:
            onClipboardMessage?(buffer.data)
        case DeskProtocol.fileChannel:
            onFileMessage?(buffer.data, buffer.isBinary)
        default:
            break
        }
    }
}
