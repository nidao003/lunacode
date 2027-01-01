import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

public struct TakeoverInjectionResult: Equatable, Sendable {
    public let ok: Bool
    public let method: String // "ax-press" | "shortcut" | "clipboard" | "file"
    public let fallbackSavedPath: String?
    public let message: String

    public init(
        ok: Bool,
        method: String = "clipboard",
        fallbackSavedPath: String? = nil,
        message: String
    ) {
        self.ok = ok
        self.method = method
        self.fallbackSavedPath = fallbackSavedPath
        self.message = message
    }
}

public final class TakeoverInjector: @unchecked Sendable {
    private let injector: EventInjector
    private let clipboard: ClipboardSync
    private let registry: AdapterRegistry
    private let windowRegistry: WindowRegistry?

    public init(
        injector: EventInjector = EventInjector(),
        clipboard: ClipboardSync = ClipboardSync(),
        registry: AdapterRegistry = .default,
        windowRegistry: WindowRegistry? = nil
    ) {
        self.injector = injector
        self.clipboard = clipboard
        self.registry = registry
        self.windowRegistry = windowRegistry
    }

    public func injectText(
        window: DeskWindowInfo,
        text: String,
        sendAfterInject: Bool = false
    ) -> TakeoverInjectionResult {
        guard AXIsProcessTrusted() else {
            return TakeoverInjectionResult(ok: false, method: "clipboard", message: "缺少辅助功能权限，无法注入文本")
        }
        let adapter = registry.resolve(bundleId: window.bundleId, appName: window.appName, title: window.title)
        injector.focusWindow(processId: window.processId, windowTitle: window.title)
        _ = windowRegistry?.focusInputField(for: window, adapter: adapter)
        do {
            try clipboard.withPreservedPasteboard {
                try clipboard.writeText(text)
                injector.pasteCommandV()
                // Allow macOS WindowServer & target app time to consume Cmd+V before restoring the pasteboard.
                Thread.sleep(forTimeInterval: 0.08)
                // Never auto-send unless caller explicitly opted in for this single injection.
                if sendAfterInject {
                    Thread.sleep(forTimeInterval: 0.02)
                    injector.pressReturn()
                }
            }
            return TakeoverInjectionResult(
                ok: true,
                method: "clipboard",
                message: sendAfterInject ? "已注入并发送" : "已粘贴至输入框（请手动确认发送）"
            )
        } catch {
            return TakeoverInjectionResult(ok: false, method: "clipboard", message: "剪贴板写入失败或超过大小上限")
        }
    }

    /// Injects UTF-8 text (including Chinese/IME compositions) into the currently focused macOS input field,
    /// optionally raising a target window first. Works for any app or full-display session.
    public func injectTextToFocus(
        window: DeskWindowInfo?,
        text: String,
        sendAfterInject: Bool = false
    ) -> TakeoverInjectionResult {
        guard AXIsProcessTrusted() else {
            return TakeoverInjectionResult(ok: false, method: "clipboard", message: "缺少辅助功能权限，无法输入文字")
        }
        guard !text.isEmpty else {
            return TakeoverInjectionResult(ok: false, method: "clipboard", message: "输入内容为空")
        }
        if let window {
            injector.focusWindow(processId: window.processId, windowTitle: window.title)
        }
        do {
            try clipboard.withPreservedPasteboard {
                try clipboard.writeText(text)
                injector.pasteCommandV()
                Thread.sleep(forTimeInterval: 0.08)
                if sendAfterInject {
                    Thread.sleep(forTimeInterval: 0.02)
                    injector.pressReturn()
                }
            }
            return TakeoverInjectionResult(
                ok: true,
                method: "clipboard",
                message: sendAfterInject ? "已输入并回车" : "已输入到电脑"
            )
        } catch {
            return TakeoverInjectionResult(ok: false, method: "clipboard", message: "文本写入剪贴板失败")
        }
    }

    private func convertImageDataToPng(_ data: Data, mimeType: String, isImagePng: Bool) -> Data? {
        if isImagePng || mimeType.lowercased() == "image/png" {
            return data
        }
        guard mimeType.lowercased().hasPrefix("image/"),
              let image = NSImage(data: data),
              let tiff = image.tiffRepresentation,
              let rep = NSBitmapImageRep(data: tiff) else {
            return nil
        }
        return rep.representation(using: .png, properties: [:])
    }

    public func injectFileOrImage(
        window: DeskWindowInfo,
        fileName: String,
        data: Data,
        isImagePng: Bool,
        mimeType: String = "application/octet-stream"
    ) -> TakeoverInjectionResult {
        let adapter = registry.resolve(bundleId: window.bundleId, appName: window.appName, title: window.title)
        let safeName = DeskSecurity.sanitizeFileName(fileName)

        if adapter?.supportsDirectImagePaste == true,
           AXIsProcessTrusted(),
           let pngData = convertImageDataToPng(data, mimeType: mimeType, isImagePng: isImagePng) {
            injector.focusWindow(processId: window.processId, windowTitle: window.title)
            _ = windowRegistry?.focusInputField(for: window, adapter: adapter)
            do {
                try clipboard.withPreservedPasteboard {
                    try clipboard.writeImagePng(pngData)
                    injector.pasteCommandV()
                }
                return TakeoverInjectionResult(ok: true, method: "clipboard", message: "图片已粘贴进目标窗口输入框")
            } catch {
                // Fall through to safe disk drop + path copy
            }
        }

        let dropDir = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Downloads/LunaCodeDesk", isDirectory: true)
        try? FileManager.default.createDirectory(at: dropDir, withIntermediateDirectories: true)
        let destURL = dropDir.appendingPathComponent(safeName)
        do {
            try data.write(to: destURL, options: .atomic)
            try? clipboard.writeText(destURL.path)
            return TakeoverInjectionResult(
                ok: true,
                method: "file",
                fallbackSavedPath: destURL.path,
                message: "已保存至 \(destURL.path) 并复制路径到剪贴板"
            )
        } catch {
            return TakeoverInjectionResult(ok: false, method: "file", message: "保存文件失败")
        }
    }

    /// Executes an explicit user-confirmed approval or rejection action.
    /// Prefers direct AX button press before falling back to adapter shortcut.
    /// There is intentionally NO auto-approve API anywhere in DeskHostCore.
    public func executeApproval(
        window: DeskWindowInfo,
        decision: String
    ) -> TakeoverInjectionResult {
        guard decision == "approve" || decision == "reject" else {
            return TakeoverInjectionResult(ok: false, method: "shortcut", message: "非法审批指令")
        }
        guard AXIsProcessTrusted() else {
            return TakeoverInjectionResult(ok: false, method: "shortcut", message: "缺少辅助功能权限，请看画面手动操作")
        }
        guard let adapter = registry.resolve(bundleId: window.bundleId, appName: window.appName, title: window.title) else {
            return TakeoverInjectionResult(ok: false, method: "shortcut", message: "当前应用不支持快捷审批，请看画面手动处理")
        }
        injector.focusWindow(processId: window.processId, windowTitle: window.title)

        if let button = windowRegistry?.findApprovalButton(for: window, decision: decision, adapter: adapter),
           AXUIElementPerformAction(button, kAXPressAction as CFString) == .success {
            let label = decision == "approve" ? "批准" : "拒绝"
            return TakeoverInjectionResult(
                ok: true,
                method: "ax-press",
                message: "已通过 AX 直点「\(label)」按钮，等待状态回读确认"
            )
        }

        guard let action = adapter.approvalActions().first(where: { $0.kind == decision }) else {
            return TakeoverInjectionResult(ok: false, method: "shortcut", message: "当前应用不支持快捷审批，请看画面手动处理")
        }
        let flags: CGEventFlags = action.requiresModifierCmd ? .maskCommand : []
        injector.sendShortcut(keyCode: CGKeyCode(action.keyCode), flags: flags)
        return TakeoverInjectionResult(
            ok: true,
            method: "shortcut",
            message: "已执行快捷键「\(action.label)」，等待状态回读确认"
        )
    }
}
