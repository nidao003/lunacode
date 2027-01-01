import ApplicationServices
import AppKit
import CoreGraphics
import Foundation

public struct TCCPermissionStatus: Codable, Equatable, Sendable {
    public let screenRecording: Bool
    public let accessibility: Bool

    public init(screenRecording: Bool, accessibility: Bool) {
        self.screenRecording = screenRecording
        self.accessibility = accessibility
    }

    public var allGranted: Bool {
        screenRecording && accessibility
    }
}

public enum TCCProbe {
    public static func currentStatus() -> TCCPermissionStatus {
        let screen = CGPreflightScreenCaptureAccess()
        let ax = AXIsProcessTrusted()
        return TCCPermissionStatus(screenRecording: screen, accessibility: ax)
    }

    public static func requestScreenRecording() -> Bool {
        CGRequestScreenCaptureAccess()
    }

    @discardableResult
    public static func requestAccessibility() -> Bool {
        let key = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
        let options = [key: true] as CFDictionary
        return AXIsProcessTrustedWithOptions(options)
    }

    public static func openScreenRecordingSettings() {
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") {
            NSWorkspace.shared.open(url)
        }
    }

    public static func openAccessibilitySettings() {
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
            NSWorkspace.shared.open(url)
        }
    }

    public static func activeDisplayCount() -> Int {
        var count: UInt32 = 0
        let err = CGGetActiveDisplayList(0, nil, &count)
        guard err == .success else { return 0 }
        return Int(count)
    }
}
