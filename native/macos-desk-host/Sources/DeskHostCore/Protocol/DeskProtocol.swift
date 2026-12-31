import Foundation

public enum DeskProtocol {
    public static let version = "desk/1"
    public static let maxClipboardTextBytes = 1_048_576
    public static let maxClipboardImageBytes = 10_485_760
    public static let fileChunkBytes = 65_536
    public static let maxFileTransferBytes = 104_857_600
    public static let audioSampleRate = 24_000
    public static let audioChannels = 1
    public static let audioFrameSamples = 480
    public static let maxThumbnailBytes = 49_152
    public static let defaultThumbnailMaxWidth = 320
    public static let controlChannel = "desk-control"
    public static let clipboardChannel = "desk-clipboard"
    public static let fileChannel = "desk-file"
    public static let audioChannel = "desk-audio"
    public static let thumbsChannel = "desk-thumbs"
    public static let statsChannel = "desk-stats"
}

public enum DeskHostState: String, Codable, Sendable {
    case disabled
    case idle
    case waitingConsent = "waiting-consent"
    case connecting
    case live
    case locked
    case noPermission = "no-permission"
    case sleeping
    case error
}

public enum DeskHostReasonCode: String, Codable, Sendable {
    case permScreenMissing = "PERM_SCREEN_MISSING"
    case permAccessibilityMissing = "PERM_ACCESSIBILITY_MISSING"
    case displayLocked = "DISPLAY_LOCKED"
    case headlessNoDisplay = "HEADLESS_NO_DISPLAY"
    case hostOffline = "HOST_OFFLINE"
    case deskDisabled = "DESK_DISABLED"
    case helperOutdated = "HELPER_OUTDATED"
    case unknown = "UNKNOWN"
}

public enum DeskQualityPreset: String, Codable, Sendable {
    case smooth
    case balanced
    case crisp

    public var maxBitrateBps: Int {
        switch self {
        case .smooth: return 1_500_000
        case .balanced: return 3_000_000
        case .crisp: return 8_000_000
        }
    }

    public var maxFramerate: Int {
        switch self {
        case .smooth: return 30
        case .balanced: return 30
        case .crisp: return 60
        }
    }
}

public enum DeskViewMode: String, Codable, Sendable {
    case display
    case window
    case multi
}

public enum DeskAgentAppId: String, Codable, Sendable, CaseIterable {
    case codex
    case claudeCode = "claude-code"
    case claudeDesktop = "claude-desktop"
    case antigravity
    case cursor
    case terminal
    case generic
}

public enum DeskAgentTaskState: String, Codable, Sendable {
    case running
    case asking
    case awaitingApproval = "awaiting-approval"
    case done
    case idleUnknown = "idle-unknown"
}

public enum DeskSignalConfidence: String, Codable, Sendable {
    case strong
    case weak
}

public struct DeskDisplayInfo: Codable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let x: Double
    public let y: Double
    public let width: Double
    public let height: Double
    public let scale: Double
    public let isPrimary: Bool

    public init(
        id: String,
        name: String,
        x: Double = 0,
        y: Double = 0,
        width: Double,
        height: Double,
        scale: Double,
        isPrimary: Bool
    ) {
        self.id = id
        self.name = name
        self.x = x
        self.y = y
        self.width = width
        self.height = height
        self.scale = scale
        self.isPrimary = isPrimary
    }
}

public struct DeskWindowInfo: Codable, Equatable, Sendable {
    public let windowId: String
    public let appId: DeskAgentAppId
    public let appName: String
    public let bundleId: String?
    public let processId: Int32
    public let title: String
    public let displayId: String?
    public let x: Double
    public let y: Double
    public let width: Double
    public let height: Double
    public let isMinimized: Bool

    public init(
        windowId: String,
        appId: DeskAgentAppId,
        appName: String,
        bundleId: String? = nil,
        processId: Int32,
        title: String,
        displayId: String? = nil,
        x: Double = 0,
        y: Double = 0,
        width: Double,
        height: Double,
        isMinimized: Bool = false
    ) {
        self.windowId = windowId
        self.appId = appId
        self.appName = appName
        self.bundleId = bundleId
        self.processId = processId
        self.title = title
        self.displayId = displayId
        self.x = x
        self.y = y
        self.width = width
        self.height = height
        self.isMinimized = isMinimized
    }
}

public struct DeskAgentWindowStatus: Codable, Equatable, Sendable {
    public let windowId: String
    public let appId: DeskAgentAppId
    public let appName: String
    public let windowTitle: String
    public let state: DeskAgentTaskState
    public let confidence: DeskSignalConfidence
    public let reason: String?
    public let approvalSummary: String?
    public let isMinimized: Bool
    public let updatedAt: Int64

    public init(
        windowId: String,
        appId: DeskAgentAppId,
        appName: String,
        windowTitle: String,
        state: DeskAgentTaskState,
        confidence: DeskSignalConfidence,
        reason: String? = nil,
        approvalSummary: String? = nil,
        isMinimized: Bool = false,
        updatedAt: Int64
    ) {
        self.windowId = windowId
        self.appId = appId
        self.appName = appName
        self.windowTitle = windowTitle
        self.state = state
        self.confidence = confidence
        self.reason = reason
        self.approvalSummary = approvalSummary
        self.isMinimized = isMinimized
        self.updatedAt = updatedAt
    }
}

public struct DeskSignalingEnvelope: Codable, Sendable {
    public let v: String
    public let type: String
    public let session_id: String
    public let seq: Int
    public let ts: Int64
    public let payload: [String: DeskJsonValue]

    public init(v: String = DeskProtocol.version, type: String, sessionId: String, seq: Int, ts: Int64, payload: [String: DeskJsonValue]) {
        self.v = v
        self.type = type
        self.session_id = sessionId
        self.seq = seq
        self.ts = ts
        self.payload = payload
    }
}

public enum DeskJsonValue: Codable, Equatable, Sendable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case null

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let b = try? container.decode(Bool.self) {
            self = .bool(b)
        } else if let n = try? container.decode(Double.self) {
            self = .number(n)
        } else if let s = try? container.decode(String.self) {
            self = .string(s)
        } else {
            self = .null
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .string(let s): try container.encode(s)
        case .number(let n): try container.encode(n)
        case .bool(let b): try container.encode(b)
        case .null: try container.encodeNil()
        }
    }
}

public struct DeskSdpValidationResult: Equatable, Sendable {
    public let ok: Bool
    public let reason: String?

    public init(ok: Bool, reason: String? = nil) {
        self.ok = ok
        self.reason = reason
    }
}

public enum DeskSecurity {
    private static let allowedMediaKinds: Set<String> = ["video", "audio", "application"]

    public static func validateSdpWhitelist(_ sdp: String) -> DeskSdpValidationResult {
        let trimmed = sdp.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return DeskSdpValidationResult(ok: false, reason: "empty_sdp")
        }
        var hasMedia = false
        var hasVideo = false
        var currentKind: String?
        var videoCodecs = Set<String>()
        var audioCodecs = Set<String>()

        for rawLine in trimmed.split(whereSeparator: \.isNewline) {
            let line = rawLine.trimmingCharacters(in: .whitespaces)
            if line.hasPrefix("m=") {
                hasMedia = true
                let parts = line.dropFirst(2).split(separator: " ")
                let kind = parts.first.map { $0.lowercased() } ?? ""
                guard allowedMediaKinds.contains(kind) else {
                    return DeskSdpValidationResult(ok: false, reason: "disallowed_media_kind:\(kind.isEmpty ? "unknown" : kind)")
                }
                currentKind = kind
                if kind == "video" { hasVideo = true }
            } else if line.hasPrefix("a=rtpmap:") && (currentKind == "video" || currentKind == "audio") {
                let rest = line.dropFirst("a=rtpmap:".count)
                let fields = rest.split(separator: " ", maxSplits: 1)
                if fields.count == 2 {
                    let codec = fields[1].split(separator: "/").first.map { $0.uppercased() } ?? ""
                    if currentKind == "video" {
                        videoCodecs.insert(codec)
                    } else {
                        audioCodecs.insert(codec)
                    }
                }
            }
        }

        if !hasMedia { return DeskSdpValidationResult(ok: false, reason: "missing_media_section") }
        if hasVideo && !videoCodecs.contains("H264") { return DeskSdpValidationResult(ok: false, reason: "video_missing_h264") }
        if !audioCodecs.isEmpty && !audioCodecs.contains("OPUS") { return DeskSdpValidationResult(ok: false, reason: "audio_missing_opus") }
        return DeskSdpValidationResult(ok: true)
    }

    public static func sanitizeFileName(_ raw: String) -> String {
        let noNull = raw.replacingOccurrences(of: "\0", with: "")
        let segments = noNull.split(whereSeparator: { $0 == "/" || $0 == "\\" })
        let tail = segments.last.map(String.init) ?? ""
        var cleaned = tail.unicodeScalars
            .filter { $0.value >= 0x20 && $0.value != 0x7f }
            .map(String.init)
            .joined()
            .trimmingCharacters(in: .whitespaces)
        while cleaned.hasPrefix(".") {
            cleaned.removeFirst()
            cleaned = cleaned.trimmingCharacters(in: .whitespaces)
        }
        cleaned = cleaned.replacingOccurrences(of: "..", with: "_")
        for ch in ["<", ">", ":", "\"", "|", "?", "*"] {
            cleaned = cleaned.replacingOccurrences(of: ch, with: "_")
        }
        if cleaned.isEmpty || cleaned == "_" {
            return "download.bin"
        }
        if cleaned.count > 180 {
            return String(cleaned.prefix(180))
        }
        return cleaned
    }

    public static func clampPoint(x: Double, y: Double, width: Double, height: Double) -> (x: Double, y: Double) {
        let maxW = max(0, width)
        let maxH = max(0, height)
        return (min(max(0, x), maxW), min(max(0, y), maxH))
    }
}

public struct DeskAudioPacket: Equatable, Sendable {
    public let sampleRate: UInt32
    public let channels: UInt8
    public let seq: UInt16
    public let flags: UInt8
    public let pcmInt16: [Int16]

    public init(sampleRate: UInt32, channels: UInt8, seq: UInt16, flags: UInt8 = 0, pcmInt16: [Int16]) {
        self.sampleRate = sampleRate
        self.channels = channels
        self.seq = seq
        self.flags = flags
        self.pcmInt16 = pcmInt16
    }
}

public enum DeskAudioCodec {
    private static let magic: [UInt8] = [0x4c, 0x41, 0x55, 0x31] // "LAU1"

    public static func encode(_ packet: DeskAudioPacket) -> Data {
        var bytes = Data(capacity: 12 + packet.pcmInt16.count * 2)
        bytes.append(contentsOf: magic)
        var sr = packet.sampleRate.bigEndian
        bytes.append(Data(bytes: &sr, count: 4))
        bytes.append(packet.channels)
        var seq = packet.seq.bigEndian
        bytes.append(Data(bytes: &seq, count: 2))
        bytes.append(packet.flags)
        for sample in packet.pcmInt16 {
            var le = sample.littleEndian
            bytes.append(Data(bytes: &le, count: 2))
        }
        return bytes
    }

    public static func decode(_ data: Data) -> DeskAudioPacket? {
        guard data.count >= 12 else { return nil }
        let bytes = [UInt8](data)
        guard bytes[0] == magic[0], bytes[1] == magic[1], bytes[2] == magic[2], bytes[3] == magic[3] else {
            return nil
        }
        let pcmByteCount = bytes.count - 12
        guard pcmByteCount % 2 == 0 else { return nil }
        let sampleRate =
            (UInt32(bytes[4]) << 24) |
            (UInt32(bytes[5]) << 16) |
            (UInt32(bytes[6]) << 8) |
            UInt32(bytes[7])
        let channels = bytes[8]
        let seq = (UInt16(bytes[9]) << 8) | UInt16(bytes[10])
        let flags = bytes[11]
        guard sampleRate >= 8_000, sampleRate <= 192_000, channels >= 1, channels <= 2 else {
            return nil
        }
        let sampleCount = pcmByteCount / 2
        var samples: [Int16] = []
        samples.reserveCapacity(sampleCount)
        for i in 0..<sampleCount {
            let offset = 12 + i * 2
            let raw = UInt16(bytes[offset]) | (UInt16(bytes[offset + 1]) << 8)
            samples.append(Int16(bitPattern: raw))
        }
        return DeskAudioPacket(sampleRate: sampleRate, channels: channels, seq: seq, flags: flags, pcmInt16: samples)
    }

    public static func isSilent(samples: [Int16], threshold: Int16 = 16) -> Bool {
        for s in samples {
            let absVal = s == Int16.min ? Int16.max : abs(s)
            if absVal >= threshold {
                return false
            }
        }
        return true
    }
}

public enum DeskClipboardEnvelope: Equatable, Sendable {
    case text(String)
    case imagePng(Data)

    public func encodeJsonData() -> Data? {
        let obj: [String: Any]
        switch self {
        case .text(let value):
            obj = ["kind": "text", "text": value]
        case .imagePng(let png):
            obj = ["kind": "image", "mimeType": "image/png", "base64": png.base64EncodedString()]
        }
        return try? JSONSerialization.data(withJSONObject: obj)
    }

    public static func decode(_ data: Data) -> DeskClipboardEnvelope? {
        guard let raw = String(data: data, encoding: .utf8) else { return nil }
        if raw.hasPrefix("{"),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let kind = obj["kind"] as? String {
            if kind == "text", let text = obj["text"] as? String {
                return .text(text)
            }
            if kind == "image",
               (obj["mimeType"] as? String) == "image/png",
               let base64 = obj["base64"] as? String,
               let png = Data(base64Encoded: base64) {
                return .imagePng(png)
            }
        }
        return .text(raw)
    }
}

public final class MonotonicSeqGuard: @unchecked Sendable {
    private var lastSeq = -1
    private let lock = NSLock()

    public init() {}

    public func accept(_ seq: Int) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard seq > lastSeq else { return false }
        lastSeq = seq
        return true
    }

    public var current: Int {
        lock.lock()
        defer { lock.unlock() }
        return lastSeq
    }
}
