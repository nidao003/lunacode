import Foundation

public struct AgentAppSignals: Sendable {
    public let windowTitle: String
    public let axButtonTitles: [String]
    public let axTextSnippets: [String]
    public let terminalLogTail: String?
    public let idleDurationSec: Double

    public init(
        windowTitle: String,
        axButtonTitles: [String] = [],
        axTextSnippets: [String] = [],
        terminalLogTail: String? = nil,
        idleDurationSec: Double = 0
    ) {
        self.windowTitle = windowTitle
        self.axButtonTitles = axButtonTitles
        self.axTextSnippets = axTextSnippets
        self.terminalLogTail = terminalLogTail
        self.idleDurationSec = idleDurationSec
    }
}

public struct DetectedTaskSignal: Equatable, Sendable {
    public let state: DeskAgentTaskState
    public let confidence: DeskSignalConfidence
    public let reason: String?
    public let approvalSummary: String?

    public init(
        state: DeskAgentTaskState,
        confidence: DeskSignalConfidence,
        reason: String? = nil,
        approvalSummary: String? = nil
    ) {
        self.state = state
        self.confidence = confidence
        self.reason = reason
        self.approvalSummary = approvalSummary
    }
}

public struct DeskApprovalAction: Equatable, Sendable {
    public let id: String
    public let kind: String // "approve" | "reject"
    public let label: String
    public let keyCode: UInt16
    public let requiresModifierCmd: Bool

    public init(id: String, kind: String, label: String, keyCode: UInt16, requiresModifierCmd: Bool = false) {
        self.id = id
        self.kind = kind
        self.label = label
        self.keyCode = keyCode
        self.requiresModifierCmd = requiresModifierCmd
    }
}

public protocol AgentAppAdapter: Sendable {
    var appId: DeskAgentAppId { get }
    var displayName: String { get }
    var supportsDirectImagePaste: Bool { get }
    var needsManualAccessibilityActivation: Bool { get }
    var approveButtonKeywords: [String] { get }
    var rejectButtonKeywords: [String] { get }
    var inputHintKeywords: [String] { get }
    func matches(bundleId: String?, appName: String, title: String) -> Bool
    func detectState(signals: AgentAppSignals) -> DetectedTaskSignal
    func approvalActions() -> [DeskApprovalAction]
}

extension AgentAppAdapter {
    public var approveButtonKeywords: [String] {
        ["approve", "allow", "允许", "批准"]
    }

    public var rejectButtonKeywords: [String] {
        ["reject", "deny", "拒绝", "取消"]
    }

    public var inputHintKeywords: [String] {
        ["ask", "message", "prompt", "type", "发送", "提问", "输入"]
    }

    func detectCommonSignals(_ signals: AgentAppSignals) -> DetectedTaskSignal {
        let lowerButtons = signals.axButtonTitles.map { $0.lowercased() }
        let approveButton = lowerButtons.contains { btn in
            approveButtonKeywords.contains(where: { btn.contains($0) })
        }
        let rejectButton = lowerButtons.contains { btn in
            rejectButtonKeywords.contains(where: { btn.contains($0) })
        }
        if approveButton && rejectButton {
            return DetectedTaskSignal(
                state: .awaitingApproval,
                confidence: .strong,
                reason: "检测到审批按钮",
                approvalSummary: signals.axTextSnippets.first
            )
        }

        let lowerTitle = signals.windowTitle.lowercased()
        let lowerTail = (signals.terminalLogTail ?? "").lowercased()
        let cliApprovalPatterns = [
            "(y/n)",
            "[y/n]",
            "allow once",
            "approve?",
            "do you want to",
            "yes, allow",
            "press enter to",
            "esc to cancel",
        ]
        if cliApprovalPatterns.contains(where: { lowerTail.contains($0) }) {
            return DetectedTaskSignal(state: .awaitingApproval, confidence: .strong, reason: "终端等待权限确认")
        }
        if lowerTitle.contains("waiting") || lowerTitle.contains("approval") || lowerTitle.contains("等待确认") {
            return DetectedTaskSignal(state: .awaitingApproval, confidence: .strong, reason: "窗口标题提示待审批")
        }
        if lowerTitle.contains("?") || lowerTail.contains("?") || lowerTitle.contains("question") {
            return DetectedTaskSignal(state: .asking, confidence: .weak, reason: "疑似等待回复")
        }
        let spinnerGlyphs = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]
        if spinnerGlyphs.contains(where: { signals.windowTitle.contains($0) }) || lowerTitle.contains("running") || lowerTitle.contains("thinking") {
            return DetectedTaskSignal(state: .running, confidence: .strong, reason: "标题显示运行中")
        }
        if signals.idleDurationSec >= 30 {
            return DetectedTaskSignal(state: .done, confidence: .weak, reason: "窗口静止超过 30 秒，疑似已完成")
        }
        return DetectedTaskSignal(state: .idleUnknown, confidence: .weak, reason: nil)
    }
}

public struct CodexAdapter: AgentAppAdapter {
    public let appId: DeskAgentAppId = .codex
    public let displayName = "Codex"
    public let supportsDirectImagePaste = true
    public let needsManualAccessibilityActivation = true
    public let approveButtonKeywords = ["approve", "allow", "run", "yes", "批准", "允许"]
    public let rejectButtonKeywords = ["reject", "deny", "cancel", "no", "拒绝", "取消"]
    public let inputHintKeywords = ["ask codex", "message", "prompt", "输入"]

    public init() {}

    public func matches(bundleId: String?, appName: String, title: String) -> Bool {
        let b = (bundleId ?? "").lowercased()
        let n = appName.lowercased()
        let t = title.lowercased()
        return b == "com.openai.codex" || b.contains("codex") || n.contains("codex") || t.contains("codex")
    }

    public func detectState(signals: AgentAppSignals) -> DetectedTaskSignal {
        detectCommonSignals(signals)
    }

    public func approvalActions() -> [DeskApprovalAction] {
        [
            DeskApprovalAction(id: "approve", kind: "approve", label: "批准", keyCode: 0x10), // 'y'
            DeskApprovalAction(id: "reject", kind: "reject", label: "拒绝", keyCode: 0x2D),   // 'n'
        ]
    }
}

public struct ClaudeCodeAdapter: AgentAppAdapter {
    public let appId: DeskAgentAppId = .claudeCode
    public let displayName = "Claude Code"
    public let supportsDirectImagePaste = false
    public let needsManualAccessibilityActivation = false
    public let approveButtonKeywords = ["allow", "yes", "approve"]
    public let rejectButtonKeywords = ["no", "deny", "cancel", "reject"]
    public let inputHintKeywords = ["shell", "terminal"]

    public init() {}

    public func matches(bundleId: String?, appName: String, title: String) -> Bool {
        let b = (bundleId ?? "").lowercased()
        let t = title.lowercased()
        let n = appName.lowercased()
        let isTerminal =
            b == "com.apple.terminal" ||
            b == "com.googlecode.iterm2" ||
            b == "com.mitchellh.ghostty" ||
            b == "dev.warp.warp-stable" ||
            b == "com.github.wez.wezterm" ||
            n.contains("terminal") ||
            n.contains("iterm") ||
            n.contains("ghostty") ||
            n.contains("warp") ||
            n.contains("wezterm")
        return isTerminal && (t.contains("claude") || t.contains("cc"))
    }

    public func detectState(signals: AgentAppSignals) -> DetectedTaskSignal {
        detectCommonSignals(signals)
    }

    public func approvalActions() -> [DeskApprovalAction] {
        [
            DeskApprovalAction(id: "approve", kind: "approve", label: "批准", keyCode: 0x24), // Return on default y
            DeskApprovalAction(id: "reject", kind: "reject", label: "拒绝", keyCode: 0x35),   // Esc
        ]
    }
}

public struct ClaudeDesktopAdapter: AgentAppAdapter {
    public let appId: DeskAgentAppId = .claudeDesktop
    public let displayName = "Claude 桌面端"
    public let supportsDirectImagePaste = true
    public let needsManualAccessibilityActivation = true
    public let approveButtonKeywords = ["allow once", "allow for this chat", "approve", "allow", "允许"]
    public let rejectButtonKeywords = ["deny", "decline", "reject", "拒绝"]
    public let inputHintKeywords = ["how can i help", "reply", "message", "claude", "输入"]

    public init() {}

    public func matches(bundleId: String?, appName: String, title: String) -> Bool {
        let b = (bundleId ?? "").lowercased()
        let n = appName.lowercased()
        return b == "com.anthropic.claudefordesktop" || b.contains("com.anthropic.claude") || n == "claude"
    }

    public func detectState(signals: AgentAppSignals) -> DetectedTaskSignal {
        detectCommonSignals(signals)
    }

    public func approvalActions() -> [DeskApprovalAction] {
        [
            DeskApprovalAction(id: "approve", kind: "approve", label: "批准", keyCode: 0x24),
            DeskApprovalAction(id: "reject", kind: "reject", label: "拒绝", keyCode: 0x35),
        ]
    }
}

public struct AntigravityAdapter: AgentAppAdapter {
    public let appId: DeskAgentAppId = .antigravity
    public let displayName = "Antigravity"
    public let supportsDirectImagePaste = true
    public let needsManualAccessibilityActivation = true
    public let approveButtonKeywords = ["approve", "allow", "run", "accept", "proceed", "continue", "批准", "允许", "继续", "运行"]
    public let rejectButtonKeywords = ["reject", "deny", "cancel", "decline", "拒绝", "取消"]
    public let inputHintKeywords = ["ask", "message", "prompt", "对话", "输入", "提问", "发送"]

    public init() {}

    public func matches(bundleId: String?, appName: String, title: String) -> Bool {
        let b = (bundleId ?? "").lowercased()
        let n = appName.lowercased()
        return b == "com.google.antigravity" || b.contains("antigravity") || n.contains("antigravity")
    }

    public func detectState(signals: AgentAppSignals) -> DetectedTaskSignal {
        detectCommonSignals(signals)
    }

    public func approvalActions() -> [DeskApprovalAction] {
        [
            DeskApprovalAction(id: "approve", kind: "approve", label: "批准", keyCode: 0x24, requiresModifierCmd: true),
            DeskApprovalAction(id: "reject", kind: "reject", label: "拒绝", keyCode: 0x35),
        ]
    }
}

public struct CursorAdapter: AgentAppAdapter {
    public let appId: DeskAgentAppId = .cursor
    public let displayName = "Cursor"
    public let supportsDirectImagePaste = true
    public let needsManualAccessibilityActivation = true
    public let approveButtonKeywords = ["accept", "run", "approve", "allow", "apply"]
    public let rejectButtonKeywords = ["reject", "cancel", "skip", "deny"]
    public let inputHintKeywords = ["plan", "ask", "agent", "message", "cursor", "input"]

    public init() {}

    public func matches(bundleId: String?, appName: String, title: String) -> Bool {
        let b = (bundleId ?? "").lowercased()
        let n = appName.lowercased()
        return b == "com.todesktop.230313mzl4w4u92" || (b.contains("todesktop") && n.contains("cursor")) || n == "cursor"
    }

    public func detectState(signals: AgentAppSignals) -> DetectedTaskSignal {
        detectCommonSignals(signals)
    }

    public func approvalActions() -> [DeskApprovalAction] {
        [
            DeskApprovalAction(id: "approve", kind: "approve", label: "批准", keyCode: 0x24, requiresModifierCmd: true),
            DeskApprovalAction(id: "reject", kind: "reject", label: "拒绝", keyCode: 0x35),
        ]
    }
}

public struct TerminalAdapter: AgentAppAdapter {
    public let appId: DeskAgentAppId = .terminal
    public let displayName = "终端"
    public let supportsDirectImagePaste = false
    public let needsManualAccessibilityActivation = false
    public let approveButtonKeywords = ["allow", "approve", "yes"]
    public let rejectButtonKeywords = ["deny", "reject", "cancel", "no"]
    public let inputHintKeywords = ["shell", "terminal"]

    public init() {}

    public func matches(bundleId: String?, appName: String, title: String) -> Bool {
        let b = (bundleId ?? "").lowercased()
        let n = appName.lowercased()
        return b == "com.apple.terminal" ||
            b == "com.googlecode.iterm2" ||
            b == "com.mitchellh.ghostty" ||
            b == "dev.warp.warp-stable" ||
            b == "com.github.wez.wezterm" ||
            b.contains("apple.terminal") ||
            b.contains("iterm") ||
            b.contains("ghostty") ||
            n.contains("terminal") ||
            n.contains("iterm") ||
            n.contains("ghostty") ||
            n.contains("warp") ||
            n.contains("wezterm")
    }

    public func detectState(signals: AgentAppSignals) -> DetectedTaskSignal {
        detectCommonSignals(signals)
    }

    public func approvalActions() -> [DeskApprovalAction] {
        [
            DeskApprovalAction(id: "approve", kind: "approve", label: "批准", keyCode: 0x10), // y
            DeskApprovalAction(id: "reject", kind: "reject", label: "拒绝", keyCode: 0x2D),   // n
        ]
    }
}

public final class AdapterRegistry: Sendable {
    public static let `default` = AdapterRegistry()
    public let adapters: [any AgentAppAdapter]

    public init(adapters: [any AgentAppAdapter] = [
        CodexAdapter(),
        ClaudeCodeAdapter(),
        ClaudeDesktopAdapter(),
        AntigravityAdapter(),
        CursorAdapter(),
        TerminalAdapter(),
    ]) {
        self.adapters = adapters
    }

    public func resolve(bundleId: String?, appName: String, title: String) -> (any AgentAppAdapter)? {
        adapters.first { $0.matches(bundleId: bundleId, appName: appName, title: title) }
    }
}
