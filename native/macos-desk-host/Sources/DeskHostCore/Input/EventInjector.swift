import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

public final class EventInjector: @unchecked Sendable {
    private let lock = NSLock()
    private var tokens: Double = 120
    private var lastRefill = Date()
    private let maxTokens: Double = 120
    private let refillPerSecond: Double = 120

    public init() {}

    private func consumeRateToken() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        let now = Date()
        let elapsed = max(0, now.timeIntervalSince(lastRefill))
        lastRefill = now
        tokens = min(maxTokens, tokens + elapsed * refillPerSecond)
        guard tokens >= 1 else { return false }
        tokens -= 1
        return true
    }

    /// macOS WindowServer routes CGEvent mouse/keyboard input to the frontmost active app.
    /// Explicitly activate and raise the target window before injecting clicks or Cmd+V.
    @discardableResult
    public func focusWindow(processId: Int32, windowTitle: String? = nil) -> Bool {
        guard let app = NSRunningApplication(processIdentifier: processId) else {
            return false
        }
        let activated = app.activate(options: [.activateAllWindows])
        guard AXIsProcessTrusted() else {
            return activated
        }
        let appElement = AXUIElementCreateApplication(processId)
        var windowsRef: CFTypeRef?
        let err = AXUIElementCopyAttributeValue(appElement, kAXWindowsAttribute as CFString, &windowsRef)
        if err == .success, let windows = windowsRef as? [AXUIElement] {
            let match = windows.first { win in
                guard let targetTitle = windowTitle, !targetTitle.isEmpty else { return true }
                var titleRef: CFTypeRef?
                AXUIElementCopyAttributeValue(win, kAXTitleAttribute as CFString, &titleRef)
                return (titleRef as? String) == targetTitle
            } ?? windows.first
            if let target = match {
                AXUIElementPerformAction(target, kAXRaiseAction as CFString)
                AXUIElementSetAttributeValue(target, kAXMainAttribute as CFString, kCFBooleanTrue)
            }
        }
        return true
    }

    public func moveMouse(x: Double, y: Double, bounds: CGRect) {
        guard consumeRateToken() else { return }
        let clamped = DeskSecurity.clampPoint(x: x, y: y, width: bounds.width, height: bounds.height)
        let point = CGPoint(x: bounds.origin.x + clamped.x, y: bounds.origin.y + clamped.y)
        CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left)?
            .post(tap: .cghidEventTap)
    }

    public func mouseButton(down: Bool, button: Int, x: Double, y: Double, bounds: CGRect) {
        guard consumeRateToken() else { return }
        let clamped = DeskSecurity.clampPoint(x: x, y: y, width: bounds.width, height: bounds.height)
        let point = CGPoint(x: bounds.origin.x + clamped.x, y: bounds.origin.y + clamped.y)
        let cgButton: CGMouseButton
        let eventType: CGEventType
        switch button {
        case 2:
            cgButton = .right
            eventType = down ? .rightMouseDown : .rightMouseUp
        case 1:
            cgButton = .center
            eventType = down ? .otherMouseDown : .otherMouseUp
        default:
            cgButton = .left
            eventType = down ? .leftMouseDown : .leftMouseUp
        }
        CGEvent(mouseEventSource: nil, mouseType: eventType, mouseCursorPosition: point, mouseButton: cgButton)?
            .post(tap: .cghidEventTap)
    }

    public func scroll(deltaX: Int32, deltaY: Int32, isLineMode: Bool) {
        guard consumeRateToken() else { return }
        let units: CGScrollEventUnit = isLineMode ? .line : .pixel
        CGEvent(scrollWheelEvent2Source: nil, units: units, wheelCount: 2, wheel1: deltaY, wheel2: deltaX, wheel3: 0)?
            .post(tap: .cghidEventTap)
    }

    public func keyEvent(keyCode: CGKeyCode, down: Bool, flags: CGEventFlags = []) {
        guard consumeRateToken() else { return }
        guard let event = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: down) else { return }
        event.flags = flags
        event.post(tap: .cghidEventTap)
    }

    public func sendShortcut(keyCode: CGKeyCode, flags: CGEventFlags) {
        keyEvent(keyCode: keyCode, down: true, flags: flags)
        keyEvent(keyCode: keyCode, down: false, flags: flags)
    }

    public func pasteCommandV() {
        // Virtual key 0x09 = 'v'
        sendShortcut(keyCode: 0x09, flags: .maskCommand)
    }

    public func pressReturn() {
        // Virtual key 0x24 = Return
        sendShortcut(keyCode: 0x24, flags: [])
    }

    public func pressEscape() {
        // Virtual key 0x35 = Escape
        sendShortcut(keyCode: 0x35, flags: [])
    }

    public func toggleInputSource() {
        // Ctrl+Space is the standard macOS input source toggle shortcut.
        sendShortcut(keyCode: 0x31, flags: .maskControl)
    }

    public func adjustZoom(direction: String) {
        switch direction {
        case "in":
            // Cmd+= (kVK_ANSI_Equal = 0x18)
            sendShortcut(keyCode: 0x18, flags: .maskCommand)
        case "out":
            // Cmd+- (kVK_ANSI_Minus = 0x1B)
            sendShortcut(keyCode: 0x1B, flags: .maskCommand)
        case "reset":
            // Cmd+0 (kVK_ANSI_0 = 0x1D)
            sendShortcut(keyCode: 0x1D, flags: .maskCommand)
        default:
            break
        }
    }

    public static func virtualKeyCode(forDomCode code: String) -> CGKeyCode? {
        switch code {
        case "Enter", "NumpadEnter": return 0x24
        case "Escape": return 0x35
        case "Tab": return 0x30
        case "Backspace": return 0x33
        case "Delete": return 0x75
        case "Space": return 0x31
        case "ArrowLeft": return 0x7B
        case "ArrowRight": return 0x7C
        case "ArrowDown": return 0x7D
        case "ArrowUp": return 0x7E
        case "Home": return 0x73
        case "End": return 0x77
        case "PageUp": return 0x74
        case "PageDown": return 0x79
        case "Minus": return 0x1B
        case "Equal": return 0x18
        case "BracketLeft": return 0x21
        case "BracketRight": return 0x1E
        case "Backslash": return 0x2A
        case "Semicolon": return 0x29
        case "Quote": return 0x27
        case "Comma": return 0x2B
        case "Period": return 0x2F
        case "Slash": return 0x2C
        case "Backquote": return 0x32
        case "F1": return 0x7A
        case "F2": return 0x78
        case "F3": return 0x63
        case "F4": return 0x76
        case "F5": return 0x60
        case "F6": return 0x61
        case "F7": return 0x62
        case "F8": return 0x64
        case "F9": return 0x65
        case "F10": return 0x6D
        case "F11": return 0x67
        case "F12": return 0x6F
        case "KeyA": return 0x00
        case "KeyB": return 0x0B
        case "KeyC": return 0x08
        case "KeyD": return 0x02
        case "KeyE": return 0x0E
        case "KeyF": return 0x03
        case "KeyG": return 0x05
        case "KeyH": return 0x04
        case "KeyI": return 0x22
        case "KeyJ": return 0x26
        case "KeyK": return 0x28
        case "KeyL": return 0x25
        case "KeyM": return 0x2E
        case "KeyN": return 0x2D
        case "KeyO": return 0x1F
        case "KeyP": return 0x23
        case "KeyQ": return 0x0C
        case "KeyR": return 0x0F
        case "KeyS": return 0x01
        case "KeyT": return 0x11
        case "KeyU": return 0x20
        case "KeyV": return 0x09
        case "KeyW": return 0x0D
        case "KeyX": return 0x07
        case "KeyY": return 0x10
        case "KeyZ": return 0x06
        case "Digit0": return 0x1D
        case "Digit1": return 0x12
        case "Digit2": return 0x13
        case "Digit3": return 0x14
        case "Digit4": return 0x15
        case "Digit5": return 0x17
        case "Digit6": return 0x16
        case "Digit7": return 0x1A
        case "Digit8": return 0x1C
        case "Digit9": return 0x19
        default: return nil
        }
    }
}
