import AppKit
import CoreGraphics
import Foundation
import ScreenCaptureKit

/// Captures low-resolution JPEG thumbnails for non-minimized AI windows purely in memory
/// for transmission over the encrypted desk-thumbs WebRTC DataChannel. Never writes to disk.
public enum WindowThumbnailCapturer {
    public static func computeThumbnailSize(width: Double, height: Double, maxWidth: Int) -> (width: Int, height: Int) {
        let clampedMax = max(160, min(480, maxWidth))
        let safeW = max(2.0, width)
        let safeH = max(2.0, height)
        let scale = safeW > Double(clampedMax) ? Double(clampedMax) / safeW : 1.0
        let outW = max(2, Int((safeW * scale).rounded()) & ~1)
        let outH = max(2, Int((safeH * scale).rounded()) & ~1)
        return (outW, outH)
    }

    public static func encodeThumbnailMessage(
        window: DeskWindowInfo,
        jpegData: Data,
        width: Int,
        height: Int,
        capturedAtMs: Int64
    ) -> Data? {
        guard !jpegData.isEmpty, jpegData.count <= DeskProtocol.maxThumbnailBytes else {
            return nil
        }
        let payload: [String: Any] = [
            "type": "window.thumbnail",
            "windowId": window.windowId,
            "appId": window.appId.rawValue,
            "appName": window.appName,
            "width": width,
            "height": height,
            "mimeType": "image/jpeg",
            "base64": jpegData.base64EncodedString(),
            "capturedAt": capturedAtMs,
        ]
        return try? JSONSerialization.data(withJSONObject: payload)
    }

    public static func captureThumbnails(
        windows: [DeskWindowInfo],
        maxWidth: Int = DeskProtocol.defaultThumbnailMaxWidth,
        maxCount: Int = 8
    ) async -> [Data] {
        guard CGPreflightScreenCaptureAccess(), !windows.isEmpty else {
            return []
        }
        guard let content = try? await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false) else {
            return []
        }
        let scWindowById = Dictionary(uniqueKeysWithValues: content.windows.map { (String($0.windowID), $0) })
        let targets = windows.filter { !$0.isMinimized }.prefix(maxCount)
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)

        var frames: [Data] = []
        for win in targets {
            guard let scWin = scWindowById[win.windowId] else { continue }
            let size = computeThumbnailSize(
                width: Double(scWin.frame.width),
                height: Double(scWin.frame.height),
                maxWidth: maxWidth
            )
            let filter = SCContentFilter(desktopIndependentWindow: scWin)
            let cfg = SCStreamConfiguration()
            cfg.width = size.width
            cfg.height = size.height
            cfg.showsCursor = false
            cfg.ignoreShadowsSingleWindow = true
            cfg.scalesToFit = true
            guard let cgImage = try? await SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg) else {
                continue
            }
            let rep = NSBitmapImageRep(cgImage: cgImage)
            var jpeg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.55])
            if let first = jpeg, first.count > DeskProtocol.maxThumbnailBytes {
                jpeg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.35])
            }
            if let jpegData = jpeg,
               let frame = encodeThumbnailMessage(
                   window: win,
                   jpegData: jpegData,
                   width: size.width,
                   height: size.height,
                   capturedAtMs: nowMs
               ) {
                frames.append(frame)
            }
        }
        return frames
    }
}
