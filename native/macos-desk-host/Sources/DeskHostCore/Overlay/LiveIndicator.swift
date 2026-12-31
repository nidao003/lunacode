import AppKit
import ApplicationServices
import Foundation

public final class LiveIndicator: @unchecked Sendable {
    private var panel: NSPanel?
    private let onDisconnect: () -> Void

    public init(onDisconnect: @escaping () -> Void) {
        self.onDisconnect = onDisconnect
    }

    public func show(viewerLabel: String) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.panel?.orderOut(nil)
            let rect = NSRect(x: 24, y: 24, width: 320, height: 44)
            let panel = NSPanel(
                contentRect: rect,
                styleMask: [.nonactivatingPanel, .hudWindow, .utilityWindow],
                backing: .buffered,
                defer: false
            )
            panel.level = .floating
            panel.isOpaque = false
            panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]

            let container = NSView(frame: NSRect(origin: .zero, size: rect.size))
            let label = NSTextField(labelWithString: "LunaCode 远程控制中：\(viewerLabel)")
            label.frame = NSRect(x: 12, y: 12, width: 220, height: 20)
            label.font = .systemFont(ofSize: 12, weight: .medium)
            label.textColor = .white
            container.addSubview(label)

            let button = NSButton(title: "断开", target: self, action: #selector(self.handleDisconnect))
            button.bezelStyle = .rounded
            button.frame = NSRect(x: 244, y: 8, width: 64, height: 28)
            container.addSubview(button)

            panel.contentView = container
            panel.orderFrontRegardless()
            self.panel = panel
        }
    }

    public func hide() {
        DispatchQueue.main.async { [weak self] in
            self?.panel?.orderOut(nil)
            self?.panel = nil
        }
    }

    @objc private func handleDisconnect() {
        onDisconnect()
    }
}
