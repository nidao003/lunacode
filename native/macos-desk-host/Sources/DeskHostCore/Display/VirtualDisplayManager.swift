import AppKit
import ApplicationServices
import CGVirtualDisplayBridge
import CoreGraphics
import Foundation

@_silgen_name("_AXUIElementGetWindow")
private func lunaVdmAxGetWindow(_ element: AXUIElement, _ windowId: UnsafeMutablePointer<CGWindowID>) -> AXError

public struct VirtualDisplaySnapshot: Equatable, Sendable {
    public let enabled: Bool
    public let displayId: CGDirectDisplayID?
    public let width: Int
    public let height: Int
    public let orientation: String
    public let fittedWindowId: String?
    public let message: String?

    public init(
        enabled: Bool,
        displayId: CGDirectDisplayID? = nil,
        width: Int = 0,
        height: Int = 0,
        orientation: String = "portrait",
        fittedWindowId: String? = nil,
        message: String? = nil
    ) {
        self.enabled = enabled
        self.displayId = displayId
        self.width = width
        self.height = height
        self.orientation = orientation
        self.fittedWindowId = fittedWindowId
        self.message = message
    }
}

/// Manages an on-demand 2x HiDPI macOS virtual display tailored to mobile aspect ratios,
/// plus lossless AX window fitting and restoration (inspired by Snug MIT).
@MainActor
public final class VirtualDisplayManager {
    public nonisolated static let vendorID: UInt32 = 0x4C55 // "LU"
    public nonisolated static let productID: UInt32 = 0x444B // "DK"

    private struct SavedWindowFrame {
        let windowId: CGWindowID?
        let processId: Int32
        let windowTitle: String
        let origin: CGPoint
        let size: CGSize
    }

    private var activeDisplay: CGVirtualDisplay?
    private var activeDisplayId: CGDirectDisplayID?
    private var activeWidth: Int = 0
    private var activeHeight: Int = 0
    private var activeOrientation: String = "portrait"
    private var serialCursor: UInt32 = 1
    private var fittedWindowId: String?
    private var savedFrames: [String: SavedWindowFrame] = [:]

    public init() {}

    public nonisolated static func isLunaVirtualDisplay(_ displayId: CGDirectDisplayID) -> Bool {
        CGDisplayVendorNumber(displayId) == vendorID
    }

    public func currentSnapshot(message: String? = nil) -> VirtualDisplaySnapshot {
        VirtualDisplaySnapshot(
            enabled: activeDisplayId != nil,
            displayId: activeDisplayId,
            width: activeWidth,
            height: activeHeight,
            orientation: activeOrientation,
            fittedWindowId: fittedWindowId,
            message: message
        )
    }

    /// Creates (or updates) a 2x HiDPI virtual display matching the requested logical size.
    public func enable(width rawWidth: Int, height rawHeight: Int, orientation: String) async -> VirtualDisplaySnapshot {
        let clampedW = max(360, min(1920, (rawWidth / 2) * 2))
        let clampedH = max(360, min(1920, (rawHeight / 2) * 2))

        if let existingId = activeDisplayId,
           Self.isDisplayOnline(existingId),
           activeWidth == clampedW,
           activeHeight == clampedH,
           activeOrientation == orientation {
            return currentSnapshot(message: "已启用手机适配屏（\(clampedW)×\(clampedH) HiDPI）")
        }

        // Release any previous virtual display cleanly before creating the new orientation/ratio.
        if activeDisplay != nil {
            await releaseDisplayOnly()
        }

        var created: CGVirtualDisplay?
        for attempt in 0..<8 {
            let serial = ((serialCursor + UInt32(attempt) - 1) % 32) + 1
            if let display = makeVirtualDisplay(width: clampedW, height: clampedH, serial: serial) {
                let displayId = display.displayID
                if await waitForDisplay(displayId, online: true, timeout: 4.5) {
                    created = display
                    serialCursor = (serial % 32) + 1
                    break
                }
            }
        }

        guard let display = created else {
            return VirtualDisplaySnapshot(
                enabled: false,
                message: "未能创建手机适配虚拟屏，已保持物理显示器"
            )
        }

        activeDisplay = display
        activeDisplayId = display.displayID
        activeWidth = clampedW
        activeHeight = clampedH
        activeOrientation = orientation
        return currentSnapshot(message: "已开启手机适配屏（\(clampedW)×\(clampedH) 2x）")
    }

    /// Moves and resizes a window to fill the active virtual display, saving its original frame
    /// so switching windows or disconnecting restores it without loss.
    public func fitWindow(_ window: DeskWindowInfo) async -> VirtualDisplaySnapshot {
        guard let displayId = activeDisplayId, Self.isDisplayOnline(displayId) else {
            return currentSnapshot(message: "请先开启手机适配屏")
        }
        guard AXIsProcessTrusted() else {
            return currentSnapshot(message: "缺少辅助功能权限，无法自动铺满窗口")
        }

        // Restore previously fitted window when switching to a different window (Snug single-window model).
        if let previousId = fittedWindowId, previousId != window.windowId {
            restoreWindow(windowId: previousId)
        }

        guard let axWindow = findAxWindow(
            windowId: CGWindowID(window.windowId),
            processId: window.processId,
            title: window.title
        ) else {
            return currentSnapshot(message: "未找到窗口「\(window.appName)」的可操控句柄")
        }

        if savedFrames[window.windowId] == nil, let original = readAxFrame(axWindow) {
            savedFrames[window.windowId] = SavedWindowFrame(
                windowId: CGWindowID(window.windowId),
                processId: window.processId,
                windowTitle: window.title,
                origin: original.origin,
                size: original.size
            )
        }

        // Unminimize if needed and activate the app so macOS allows cross-display placement.
        AXUIElementSetAttributeValue(axWindow, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
        if let app = NSRunningApplication(processIdentifier: window.processId) {
            app.activate(options: [.activateAllWindows])
        }

        let targetFrame = usableAxFrame(for: displayId)
        // Two-hop staging via main display if direct cross-display move fails (Snug TouchDesk PR #26),
        // followed by retries because macOS clamps window size to source display on the first pass.
        var lastRect: CGRect?
        for attempt in 0..<5 {
            if attempt == 2, let current = lastRect,
               abs(current.origin.x - targetFrame.origin.x) > 40 || abs(current.origin.y - targetFrame.origin.y) > 80 {
                let mainBounds = CGDisplayBounds(CGMainDisplayID())
                let stageFrame = CGRect(
                    x: mainBounds.midX - min(current.width, mainBounds.width * 0.6) / 2,
                    y: mainBounds.midY - min(current.height, mainBounds.height * 0.6) / 2,
                    width: min(current.width, mainBounds.width * 0.6),
                    height: min(current.height, mainBounds.height * 0.6)
                )
                applyAxFrame(axWindow, frame: stageFrame)
                try? await Task.sleep(nanoseconds: 100_000_000)
            }
            applyAxFrame(axWindow, frame: targetFrame)
            AXUIElementPerformAction(axWindow, kAXRaiseAction as CFString)
            AXUIElementSetAttributeValue(axWindow, kAXMainAttribute as CFString, kCFBooleanTrue)
            try? await Task.sleep(nanoseconds: 110_000_000)
            if let current = readAxFrame(axWindow) {
                lastRect = current
                let dx = abs(current.origin.x - targetFrame.origin.x)
                let dy = abs(current.origin.y - targetFrame.origin.y)
                let dw = abs(current.size.width - targetFrame.size.width)
                let dh = abs(current.size.height - targetFrame.size.height)
                if dx <= 8 && dy <= 32 && dw <= 16 && dh <= 32 {
                    break
                }
            }
        }

        fittedWindowId = window.windowId
        let clampedHint: String
        if let actual = lastRect, actual.width > targetFrame.width + 24 {
            clampedHint = "（该应用存在最小宽度 \(Int(actual.width))pt，已尽量贴合）"
        } else {
            clampedHint = ""
        }
        return currentSnapshot(message: "已将「\(window.appName)」铺满手机适配屏\(clampedHint)")
    }

    /// Restores every window ever placed on the virtual display without tearing down the display yet.
    /// Call this BEFORE switching ScreenCaptureKit back to the physical main display, then call `releaseDisplayOnly()`.
    public func restoreWindowsOnly() {
        let keys = Array(savedFrames.keys)
        for key in keys {
            restoreWindow(windowId: key)
        }
        fittedWindowId = nil
    }

    /// Restores every window ever placed on the virtual display and removes the virtual display cleanly.
    public func restoreAllAndTeardown() async -> VirtualDisplaySnapshot {
        restoreWindowsOnly()
        await releaseDisplayOnly()
        return VirtualDisplaySnapshot(enabled: false, message: "已还原窗口并回到物理主屏")
    }

    private func restoreWindow(windowId: String) {
        guard let saved = savedFrames.removeValue(forKey: windowId) else { return }
        guard AXIsProcessTrusted(),
              let axWindow = findAxWindow(
                windowId: saved.windowId,
                processId: saved.processId,
                title: saved.windowTitle
              ) else {
            return
        }
        let target = CGRect(origin: saved.origin, size: saved.size)
        applyAxFrame(axWindow, frame: target)
        // Second pass ensures size applies after crossing back to the physical display.
        applyAxFrame(axWindow, frame: target)
    }

    public func releaseDisplayOnly() async {
        let oldId = activeDisplayId
        if let oldId {
            moveCursorOffDisplayIfNeeded(oldId)
        }
        autoreleasepool {
            activeDisplay = nil
        }
        activeDisplayId = nil
        activeWidth = 0
        activeHeight = 0
        if let oldId {
            _ = await waitForDisplay(oldId, online: false, timeout: 2.5)
        }
    }

    /// Moves the macOS cursor back to the primary display before retiring a virtual display
    /// so the pointer never gets stranded in an offline coordinate space (Snug issue #29).
    private func moveCursorOffDisplayIfNeeded(_ displayId: CGDirectDisplayID) {
        let bounds = CGDisplayBounds(displayId)
        guard !bounds.isEmpty, let event = CGEvent(source: nil) else { return }
        if bounds.contains(event.location) {
            let mainBounds = CGDisplayBounds(CGMainDisplayID())
            if !mainBounds.isEmpty {
                CGWarpMouseCursorPosition(CGPoint(x: mainBounds.midX, y: mainBounds.midY))
            }
        }
    }

    private func makeVirtualDisplay(width: Int, height: Int, serial: UInt32) -> CGVirtualDisplay? {
        let descriptor = CGVirtualDisplayDescriptor()
        descriptor.name = "LunaCode Phone"
        descriptor.maxPixelsWide = UInt32(width * 2)
        descriptor.maxPixelsHigh = UInt32(height * 2)
        // ~140 logical PPI keeps macOS typography and UI density crisp on phone screens.
        descriptor.sizeInMillimeters = CGSize(
            width: max(60, Double(width) / 140.0 * 25.4),
            height: max(60, Double(height) / 140.0 * 25.4)
        )
        descriptor.vendorID = Self.vendorID
        descriptor.productID = Self.productID
        descriptor.serialNum = serial
        descriptor.whitePoint = NSPoint(x: 0.3127, y: 0.3290)
        descriptor.redPrimary = NSPoint(x: 0.6400, y: 0.3300)
        descriptor.greenPrimary = NSPoint(x: 0.3000, y: 0.6000)
        descriptor.bluePrimary = NSPoint(x: 0.1500, y: 0.0600)

        return autoreleasepool { () -> CGVirtualDisplay? in
            guard let display = CGVirtualDisplay(descriptor: descriptor) else {
                return nil
            }
            let settings = CGVirtualDisplaySettings()
            settings.hiDPI = true
            settings.modes = [
                CGVirtualDisplayMode(width: UInt(width), height: UInt(height), refreshRate: 60.0),
            ]
            guard display.apply(settings) else {
                return nil
            }
            return display
        }
    }

    private func usableAxFrame(for displayId: CGDirectDisplayID) -> CGRect {
        let displayBounds = CGDisplayBounds(displayId)
        if let screen = NSScreen.screens.first(where: {
            ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID) == displayId
        }), let primary = NSScreen.screens.first(where: { $0.frame.origin == .zero }) ?? NSScreen.screens.first {
            let visible = screen.visibleFrame
            let axY = primary.frame.height - visible.maxY
            if visible.width > 100 && visible.height > 100 {
                return CGRect(x: visible.minX, y: axY, width: visible.width, height: visible.height)
            }
        }
        // Fallback: leave 28pt for macOS menu bar on the virtual display.
        let topInset: CGFloat = 28
        return CGRect(
            x: displayBounds.origin.x,
            y: displayBounds.origin.y + topInset,
            width: displayBounds.width,
            height: max(120, displayBounds.height - topInset)
        )
    }

    private func findAxWindow(windowId: CGWindowID?, processId: Int32, title: String) -> AXUIElement? {
        let appElement = AXUIElementCreateApplication(processId)
        var windowsRef: CFTypeRef?
        guard AXUIElementCopyAttributeValue(appElement, kAXWindowsAttribute as CFString, &windowsRef) == .success,
              let windows = windowsRef as? [AXUIElement] else {
            return nil
        }
        if let targetId = windowId {
            if let exactById = windows.first(where: { element in
                var wid: CGWindowID = 0
                return lunaVdmAxGetWindow(element, &wid) == .success && wid == targetId
            }) {
                return exactById
            }
        }
        if !title.isEmpty {
            if let exact = windows.first(where: {
                var titleRef: CFTypeRef?
                AXUIElementCopyAttributeValue($0, kAXTitleAttribute as CFString, &titleRef)
                return (titleRef as? String) == title
            }) {
                return exact
            }
        }
        return windows.first
    }

    private func readAxFrame(_ element: AXUIElement) -> CGRect? {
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

    private func applyAxFrame(_ element: AXUIElement, frame: CGRect) {
        var origin = frame.origin
        var size = frame.size
        if let posVal = AXValueCreate(.cgPoint, &origin) {
            AXUIElementSetAttributeValue(element, kAXPositionAttribute as CFString, posVal)
        }
        if let sizeVal = AXValueCreate(.cgSize, &size) {
            AXUIElementSetAttributeValue(element, kAXSizeAttribute as CFString, sizeVal)
        }
        if let posVal = AXValueCreate(.cgPoint, &origin) {
            AXUIElementSetAttributeValue(element, kAXPositionAttribute as CFString, posVal)
        }
    }

    private func waitForDisplay(_ id: CGDirectDisplayID, online: Bool, timeout: TimeInterval) async -> Bool {
        let deadline = ProcessInfo.processInfo.systemUptime + timeout
        while Self.isDisplayOnline(id) != online {
            if ProcessInfo.processInfo.systemUptime >= deadline {
                return false
            }
            try? await Task.sleep(nanoseconds: 120_000_000)
        }
        return true
    }

    private nonisolated static func isDisplayOnline(_ id: CGDirectDisplayID) -> Bool {
        var count: UInt32 = 0
        guard CGGetOnlineDisplayList(0, nil, &count) == .success, count > 0 else {
            return false
        }
        var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
        guard CGGetOnlineDisplayList(count, &ids, &count) == .success else {
            return false
        }
        return ids.prefix(Int(count)).contains(id)
    }
}
