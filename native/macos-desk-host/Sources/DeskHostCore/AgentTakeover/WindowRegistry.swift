import AppKit
import ApplicationServices
import CryptoKit
import Foundation
import ScreenCaptureKit

public final class WindowRegistry: @unchecked Sendable {
    private struct ActivityEntry {
        let digest: String
        let lastChangedAt: Date
    }

    private let registry: AdapterRegistry
    private let activityLock = NSLock()
    private var activityByWindowId: [String: ActivityEntry] = [:]

    public init(registry: AdapterRegistry = .default) {
        self.registry = registry
    }

    private static let axGetWindowID: (@convention(c) (AXUIElement, UnsafeMutablePointer<CGWindowID>) -> AXError)? = {
        guard let sym = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "_AXUIElementGetWindow") else { return nil }
        return unsafeBitCast(sym, to: (@convention(c) (AXUIElement, UnsafeMutablePointer<CGWindowID>) -> AXError).self)
    }()

    private static func axWindowId(_ element: AXUIElement) -> CGWindowID? {
        var wid: CGWindowID = 0
        guard let fn = axGetWindowID, fn(element, &wid) == .success, wid != 0 else { return nil }
        return wid
    }

    private static func isStandardAxWindow(_ element: AXUIElement) -> Bool {
        guard let subrole = stringAttr(element, kAXSubroleAttribute as String) else { return false }
        return subrole == (kAXStandardWindowSubrole as String)
    }

    /// Enumerates real user-facing standard windows ordered front-to-back (absorbing Sharkode & Snug filtering),
    /// rejecting background helper shells, non-zero layers, and untitled Electron/Chromium blank backing surfaces.
    public func enumerateWindows() async -> [DeskWindowInfo] {
        guard CGPreflightScreenCaptureAccess() else {
            return []
        }
        guard let content = try? await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false) else {
            return []
        }
        let primaryDisplayId = content.displays.first.map { String($0.displayID) }

        // Read WindowServer z-order & alpha for layer-0 windows (exact Snug frontToBack + Sharkode filter).
        let cgList = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        var zOrderById: [CGWindowID: Int] = [:]
        var visibleAlphaIds = Set<CGWindowID>()
        for (idx, info) in cgList.enumerated() {
            guard (info[kCGWindowLayer as String] as? NSNumber)?.intValue == 0,
                  let wid = (info[kCGWindowNumber as String] as? NSNumber)?.uint32Value else { continue }
            zOrderById[wid] = idx
            let alpha = (info[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1.0
            if alpha > 0.01 {
                visibleAlphaIds.insert(wid)
            }
        }

        let axTrusted = AXIsProcessTrusted()
        var axStandardByPid: [Int32: (ids: Set<CGWindowID>, minimizedIds: Set<CGWindowID>, titles: [CGWindowID: String], frames: [CGWindowID: CGRect])] = [:]

        func inspectAxForPid(_ pid: Int32) -> (ids: Set<CGWindowID>, minimizedIds: Set<CGWindowID>, titles: [CGWindowID: String], frames: [CGWindowID: CGRect]) {
            if let cached = axStandardByPid[pid] { return cached }
            var ids = Set<CGWindowID>()
            var minimizedIds = Set<CGWindowID>()
            var titles: [CGWindowID: String] = [:]
            var frames: [CGWindowID: CGRect] = [:]
            if axTrusted {
                let appEl = AXUIElementCreateApplication(pid)
                AXUIElementSetMessagingTimeout(appEl, 0.2)
                var ref: CFTypeRef?
                if AXUIElementCopyAttributeValue(appEl, kAXWindowsAttribute as CFString, &ref) == .success,
                   let wins = ref as? [AXUIElement] {
                    for el in wins where Self.isStandardAxWindow(el) {
                        if let wid = Self.axWindowId(el) {
                            ids.insert(wid)
                            if let t = Self.stringAttr(el, kAXTitleAttribute as String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                               !t.isEmpty {
                                titles[wid] = t
                            }
                            if let rect = Self.axFrame(el) {
                                frames[wid] = rect
                            }
                            var minRef: CFTypeRef?
                            if AXUIElementCopyAttributeValue(el, kAXMinimizedAttribute as CFString, &minRef) == .success,
                               (minRef as? Bool) == true {
                                minimizedIds.insert(wid)
                            }
                        }
                    }
                }
            }
            let entry = (ids: ids, minimizedIds: minimizedIds, titles: titles, frames: frames)
            axStandardByPid[pid] = entry
            return entry
        }

        var collected: [(zOrder: Int, info: DeskWindowInfo)] = []
        for win in content.windows {
            guard win.windowLayer == 0,
                  let app = win.owningApplication else {
                continue
            }
            let appName = app.applicationName.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !appName.isEmpty else { continue }
            if app.bundleIdentifier == "com.nidao003.lunacode.deskhost" {
                continue
            }
            guard let runningApp = NSRunningApplication(processIdentifier: app.processID),
                  runningApp.activationPolicy == .regular else {
                continue
            }
            guard visibleAlphaIds.contains(win.windowID) else { continue }

            let rawTitle = (win.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let axInfo = inspectAxForPid(app.processID)
            let isKnownStandardAx = axInfo.ids.contains(win.windowID)
            let resolvedTitle = !rawTitle.isEmpty ? rawTitle : (axInfo.titles[win.windowID] ?? "")

            // Under macOS Stage Manager, side-strip windows report thumbnail bounds (~120x148)
            // via WindowServer/SCShareableContent while AX still exposes their true logical frame.
            let effectiveFrame = axInfo.frames[win.windowID] ?? win.frame
            if !isKnownStandardAx {
                guard effectiveFrame.width >= 100, effectiveFrame.height >= 80 else {
                    continue
                }
            } else {
                guard effectiveFrame.width >= 80, effectiveFrame.height >= 60 else {
                    continue
                }
            }

            // Drop Electron/Chromium ghost/blank backing windows (e.g. untitled white surface #1916).
            if resolvedTitle.isEmpty && !isKnownStandardAx {
                continue
            }
            if axTrusted && !axInfo.ids.isEmpty && !isKnownStandardAx && !win.isOnScreen {
                continue
            }
            if resolvedTitle.isEmpty && !win.isOnScreen {
                continue
            }

            let adapter = registry.resolve(bundleId: app.bundleIdentifier, appName: appName, title: resolvedTitle)
            let appId = adapter?.appId ?? .generic
            let isMinimized = axInfo.minimizedIds.contains(win.windowID)
            let info = DeskWindowInfo(
                windowId: String(win.windowID),
                appId: appId,
                appName: appName,
                bundleId: app.bundleIdentifier,
                processId: app.processID,
                title: resolvedTitle,
                displayId: primaryDisplayId,
                x: Double(effectiveFrame.origin.x),
                y: Double(effectiveFrame.origin.y),
                width: Double(effectiveFrame.size.width),
                height: Double(effectiveFrame.size.height),
                isMinimized: isMinimized
            )
            let zOrder = zOrderById[win.windowID] ?? Int.max
            collected.append((zOrder: zOrder, info: info))
        }

        return collected
            .sorted { a, b in
                if a.zOrder != b.zOrder { return a.zOrder < b.zOrder }
                return a.info.appName.localizedCaseInsensitiveCompare(b.info.appName) == .orderedAscending
            }
            .map(\.info)
    }

    public func enumerateDisplays() async -> [DeskDisplayInfo] {
        guard CGPreflightScreenCaptureAccess() else {
            return []
        }
        guard let content = try? await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false) else {
            return []
        }
        let mainId = CGMainDisplayID()
        return content.displays.enumerated().map { idx, disp in
            let bounds = CGDisplayBounds(disp.displayID)
            let scale = Double(NSScreen.screens.first(where: { screen in
                (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID) == disp.displayID
            })?.backingScaleFactor ?? 2.0)
            let displayName: String
            if VirtualDisplayManager.isLunaVirtualDisplay(disp.displayID) {
                displayName = "LunaCode 手机适配屏"
            } else if disp.displayID == mainId {
                displayName = "主显示器"
            } else {
                displayName = "显示器 \(idx + 1)"
            }
            return DeskDisplayInfo(
                id: String(disp.displayID),
                name: displayName,
                x: Double(bounds.origin.x),
                y: Double(bounds.origin.y),
                width: Double(disp.width),
                height: Double(disp.height),
                scale: scale,
                isPrimary: disp.displayID == mainId
            )
        }
    }

    /// Reads public AX button/text hints for a target window.
    /// Electron/Chromium apps expose their DOM under nested AXWebArea elements (depth 7-14)
    /// and often place button labels on AXDescription or child AXStaticText nodes.
    public func readAxSignals(for window: DeskWindowInfo, includeTerminalTail: Bool = false) -> AgentAppSignals {
        guard AXIsProcessTrusted(), let root = findAxWindow(for: window) else {
            return AgentAppSignals(windowTitle: window.title)
        }
        let adapter = registry.resolve(bundleId: window.bundleId, appName: window.appName, title: window.title)

        var buttons: [String] = []
        var texts: [String] = []
        var terminalTail: String?

        if adapter?.needsManualAccessibilityActivation == true {
            var webAreas: [AXUIElement] = []
            findWebAreas(element: root, depth: 0, maxDepth: 16, visited: &webAreas)
            let roots = webAreas.isEmpty ? [root] : webAreas
            for area in roots {
                var count = 0
                collectAxHints(
                    element: area,
                    depth: 0,
                    maxDepth: 14,
                    maxNodes: 350,
                    visited: &count,
                    buttons: &buttons,
                    texts: &texts
                )
            }
        } else {
            var count = 0
            collectAxHints(
                element: root,
                depth: 0,
                maxDepth: 8,
                maxNodes: 200,
                visited: &count,
                buttons: &buttons,
                texts: &texts
            )
            if includeTerminalTail && (adapter?.appId == .terminal || adapter?.appId == .claudeCode) {
                terminalTail = extractTerminalTail(element: root, depth: 0, maxDepth: 8)
            }
        }

        let idleSec = updateAndComputeIdleDuration(
            windowId: window.windowId,
            title: window.title,
            texts: texts,
            buttons: buttons
        )
        return AgentAppSignals(
            windowTitle: window.title,
            axButtonTitles: buttons,
            axTextSnippets: texts,
            terminalLogTail: terminalTail,
            idleDurationSec: idleSec
        )
    }

    /// Finds an actionable AXButton matching the requested approval/reject decision.
    public func findApprovalButton(
        for window: DeskWindowInfo,
        decision: String,
        adapter: any AgentAppAdapter
    ) -> AXUIElement? {
        guard AXIsProcessTrusted(), let root = findAxWindow(for: window) else {
            return nil
        }
        let keywords = decision == "approve" ? adapter.approveButtonKeywords : adapter.rejectButtonKeywords
        var roots: [AXUIElement] = [root]
        if adapter.needsManualAccessibilityActivation {
            var webAreas: [AXUIElement] = []
            findWebAreas(element: root, depth: 0, maxDepth: 16, visited: &webAreas)
            if !webAreas.isEmpty {
                roots = webAreas
            }
        }
        for targetRoot in roots {
            var visited = 0
            if let found = searchButton(
                element: targetRoot,
                depth: 0,
                maxDepth: adapter.needsManualAccessibilityActivation ? 14 : 8,
                maxNodes: 350,
                visited: &visited,
                keywords: keywords
            ) {
                return found
            }
        }
        return nil
    }

    /// Attempts to focus the most likely prompt/chat input element inside the target window.
    @discardableResult
    public func focusInputField(for window: DeskWindowInfo, adapter: (any AgentAppAdapter)?) -> Bool {
        guard AXIsProcessTrusted(), let root = findAxWindow(for: window) else {
            return false
        }
        var roots: [AXUIElement] = [root]
        if adapter?.needsManualAccessibilityActivation == true {
            var webAreas: [AXUIElement] = []
            findWebAreas(element: root, depth: 0, maxDepth: 16, visited: &webAreas)
            if !webAreas.isEmpty {
                roots = webAreas
            }
        }
        let hints = adapter?.inputHintKeywords ?? []
        var candidates: [(element: AXUIElement, score: Int, y: Double)] = []
        for targetRoot in roots {
            var visited = 0
            collectInputCandidates(
                element: targetRoot,
                depth: 0,
                maxDepth: adapter?.needsManualAccessibilityActivation == true ? 14 : 8,
                maxNodes: 350,
                visited: &visited,
                hints: hints,
                out: &candidates
            )
        }
        guard let best = candidates.max(by: { a, b in
            if a.score != b.score { return a.score < b.score }
            return a.y < b.y
        }) else {
            return false
        }
        let focused = AXUIElementSetAttributeValue(best.element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        _ = AXUIElementPerformAction(best.element, kAXPressAction as CFString)
        return focused == .success
    }

    private func findAxWindow(for window: DeskWindowInfo) -> AXUIElement? {
        let appElement = AXUIElementCreateApplication(window.processId)
        if let adapter = registry.resolve(bundleId: window.bundleId, appName: window.appName, title: window.title),
           adapter.needsManualAccessibilityActivation {
            AXUIElementSetAttributeValue(appElement, "AXManualAccessibility" as CFString, kCFBooleanTrue)
        }
        var windowsRef: CFTypeRef?
        guard AXUIElementCopyAttributeValue(appElement, kAXWindowsAttribute as CFString, &windowsRef) == .success,
              let axWindows = windowsRef as? [AXUIElement] else {
            return nil
        }
        if let targetId = CGWindowID(window.windowId),
           let byId = axWindows.first(where: { Self.axWindowId($0) == targetId }) {
            return byId
        }
        return axWindows.first { win in
            Self.stringAttr(win, kAXTitleAttribute as String) == window.title
        } ?? axWindows.first
    }

    private func findWebAreas(element: AXUIElement, depth: Int, maxDepth: Int, visited: inout [AXUIElement]) {
        if depth > maxDepth || visited.count >= 8 { return }
        if Self.stringAttr(element, kAXRoleAttribute as String) == "AXWebArea" {
            visited.append(element)
            return
        }
        var childrenRef: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &childrenRef) == .success,
              let children = childrenRef as? [AXUIElement] else {
            return
        }
        for child in children.prefix(24) {
            findWebAreas(element: child, depth: depth + 1, maxDepth: maxDepth, visited: &visited)
        }
    }

    private func collectAxHints(
        element: AXUIElement,
        depth: Int,
        maxDepth: Int,
        maxNodes: Int,
        visited: inout Int,
        buttons: inout [String],
        texts: inout [String]
    ) {
        if depth > maxDepth || visited >= maxNodes { return }
        visited += 1
        let role = Self.stringAttr(element, kAXRoleAttribute as String) ?? ""

        if role == (kAXButtonRole as String) {
            if let label = Self.buttonLabel(element), !label.isEmpty, buttons.count < 48 {
                buttons.append(String(label.prefix(80)))
            }
            return
        }

        if role == (kAXStaticTextRole as String) && texts.count < 16 {
            let text = Self.stringAttr(element, kAXValueAttribute as String)
                ?? Self.stringAttr(element, kAXTitleAttribute as String)
                ?? Self.stringAttr(element, kAXDescriptionAttribute as String)
            if let t = text?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty {
                texts.append(String(t.prefix(120)))
            }
        }

        var childrenRef: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &childrenRef) == .success,
              let children = childrenRef as? [AXUIElement] else {
            return
        }
        for child in children.prefix(32) {
            if visited >= maxNodes { break }
            collectAxHints(
                element: child,
                depth: depth + 1,
                maxDepth: maxDepth,
                maxNodes: maxNodes,
                visited: &visited,
                buttons: &buttons,
                texts: &texts
            )
        }
    }

    private func searchButton(
        element: AXUIElement,
        depth: Int,
        maxDepth: Int,
        maxNodes: Int,
        visited: inout Int,
        keywords: [String]
    ) -> AXUIElement? {
        if depth > maxDepth || visited >= maxNodes { return nil }
        visited += 1
        let role = Self.stringAttr(element, kAXRoleAttribute as String) ?? ""
        if role == (kAXButtonRole as String) {
            let label = (Self.buttonLabel(element) ?? "").lowercased()
            if !label.isEmpty && keywords.contains(where: { label.contains($0) }) {
                return element
            }
            return nil
        }
        var childrenRef: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &childrenRef) == .success,
              let children = childrenRef as? [AXUIElement] else {
            return nil
        }
        for child in children.prefix(32) {
            if visited >= maxNodes { break }
            if let match = searchButton(
                element: child,
                depth: depth + 1,
                maxDepth: maxDepth,
                maxNodes: maxNodes,
                visited: &visited,
                keywords: keywords
            ) {
                return match
            }
        }
        return nil
    }

    private func collectInputCandidates(
        element: AXUIElement,
        depth: Int,
        maxDepth: Int,
        maxNodes: Int,
        visited: inout Int,
        hints: [String],
        out: inout [(element: AXUIElement, score: Int, y: Double)]
    ) {
        if depth > maxDepth || visited >= maxNodes { return }
        visited += 1
        let role = Self.stringAttr(element, kAXRoleAttribute as String) ?? ""
        if role == (kAXTextAreaRole as String) || role == (kAXTextFieldRole as String) || role == (kAXComboBoxRole as String) {
            let meta = [
                Self.stringAttr(element, kAXTitleAttribute as String),
                Self.stringAttr(element, kAXDescriptionAttribute as String),
                Self.stringAttr(element, kAXPlaceholderValueAttribute as String),
            ]
                .compactMap { $0?.lowercased() }
                .joined(separator: " ")
            var score = role == (kAXTextAreaRole as String) ? 2 : 1
            if hints.contains(where: { meta.contains($0) }) {
                score += 10
            }
            let y = Self.elementOriginY(element)
            out.append((element: element, score: score, y: y))
            return
        }
        var childrenRef: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &childrenRef) == .success,
              let children = childrenRef as? [AXUIElement] else {
            return
        }
        for child in children.prefix(32) {
            if visited >= maxNodes { break }
            collectInputCandidates(
                element: child,
                depth: depth + 1,
                maxDepth: maxDepth,
                maxNodes: maxNodes,
                visited: &visited,
                hints: hints,
                out: &out
            )
        }
    }

    private func extractTerminalTail(element: AXUIElement, depth: Int, maxDepth: Int) -> String? {
        if depth > maxDepth { return nil }
        let role = Self.stringAttr(element, kAXRoleAttribute as String) ?? ""
        if role == (kAXTextAreaRole as String),
           let full = Self.stringAttr(element, kAXValueAttribute as String),
           !full.isEmpty {
            // Tail stays strictly in memory for local pattern matching; never logged or uploaded.
            return String(full.suffix(2_048))
        }
        var childrenRef: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &childrenRef) == .success,
              let children = childrenRef as? [AXUIElement] else {
            return nil
        }
        for child in children.prefix(20) {
            if let tail = extractTerminalTail(element: child, depth: depth + 1, maxDepth: maxDepth) {
                return tail
            }
        }
        return nil
    }

    private func updateAndComputeIdleDuration(
        windowId: String,
        title: String,
        texts: [String],
        buttons: [String]
    ) -> Double {
        let joined = "\(title)|\(buttons.joined(separator: ","))|\(texts.joined(separator: ","))"
        let digest = SHA256.hash(data: Data(joined.utf8)).map { String(format: "%02x", $0) }.joined()
        let now = Date()
        activityLock.lock()
        defer { activityLock.unlock() }
        if let prev = activityByWindowId[windowId], prev.digest == digest {
            return max(0, now.timeIntervalSince(prev.lastChangedAt))
        }
        activityByWindowId[windowId] = ActivityEntry(digest: digest, lastChangedAt: now)
        return 0
    }

    private static func buttonLabel(_ element: AXUIElement) -> String? {
        if let t = stringAttr(element, kAXTitleAttribute as String)?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty {
            return t
        }
        if let d = stringAttr(element, kAXDescriptionAttribute as String)?.trimmingCharacters(in: .whitespacesAndNewlines), !d.isEmpty {
            return d
        }
        var childrenRef: CFTypeRef?
        if AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &childrenRef) == .success,
           let children = childrenRef as? [AXUIElement] {
            for child in children.prefix(4) {
                let r = stringAttr(child, kAXRoleAttribute as String) ?? ""
                if r == (kAXStaticTextRole as String) {
                    if let v = stringAttr(child, kAXValueAttribute as String)?.trimmingCharacters(in: .whitespacesAndNewlines), !v.isEmpty {
                        return v
                    }
                }
            }
        }
        return nil
    }

    private static func stringAttr(_ element: AXUIElement, _ attribute: String) -> String? {
        var ref: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, attribute as CFString, &ref) == .success else {
            return nil
        }
        return ref as? String
    }

    private static func axFrame(_ element: AXUIElement) -> CGRect? {
        var posRef: CFTypeRef?
        var sizeRef: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXPositionAttribute as CFString, &posRef) == .success,
              AXUIElementCopyAttributeValue(element, kAXSizeAttribute as CFString, &sizeRef) == .success,
              let pVal = posRef, let sVal = sizeRef,
              CFGetTypeID(pVal) == AXValueGetTypeID(),
              CFGetTypeID(sVal) == AXValueGetTypeID() else {
            return nil
        }
        var pt = CGPoint.zero
        var sz = CGSize.zero
        AXValueGetValue(pVal as! AXValue, .cgPoint, &pt)
        AXValueGetValue(sVal as! AXValue, .cgSize, &sz)
        guard sz.width > 0 && sz.height > 0 else { return nil }
        return CGRect(origin: pt, size: sz)
    }

    private static func elementOriginY(_ element: AXUIElement) -> Double {
        var posRef: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXPositionAttribute as CFString, &posRef) == .success,
              let axVal = posRef,
              CFGetTypeID(axVal) == AXValueGetTypeID() else {
            return 0
        }
        var pt = CGPoint.zero
        AXValueGetValue(axVal as! AXValue, .cgPoint, &pt)
        return Double(pt.y)
    }

    private static func checkWindowMinimized(processId: Int32, windowTitle: String) -> Bool {
        guard AXIsProcessTrusted() else { return false }
        let appElement = AXUIElementCreateApplication(processId)
        var windowsRef: CFTypeRef?
        guard AXUIElementCopyAttributeValue(appElement, kAXWindowsAttribute as CFString, &windowsRef) == .success,
              let windows = windowsRef as? [AXUIElement] else {
            return false
        }
        for win in windows {
            if stringAttr(win, kAXTitleAttribute as String) == windowTitle {
                var minRef: CFTypeRef?
                if AXUIElementCopyAttributeValue(win, kAXMinimizedAttribute as CFString, &minRef) == .success,
                   let isMin = minRef as? Bool {
                    return isMin
                }
            }
        }
        return false
    }
}
