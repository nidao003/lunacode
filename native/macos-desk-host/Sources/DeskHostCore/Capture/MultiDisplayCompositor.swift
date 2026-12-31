import CoreGraphics
import CoreImage
import CoreVideo
import Foundation

public struct MultiDisplayTile: Equatable, Sendable {
    public let displayId: String
    public let sourceBounds: CGRect
    public let cgRect: CGRect
    public let ciRect: CGRect

    public init(displayId: String, sourceBounds: CGRect, cgRect: CGRect, ciRect: CGRect) {
        self.displayId = displayId
        self.sourceBounds = sourceBounds
        self.cgRect = cgRect
        self.ciRect = ciRect
    }
}

public struct MultiDisplayLayout: Equatable, Sendable {
    public let unionBounds: CGRect
    public let canvasWidth: Int
    public let canvasHeight: Int
    public let scale: Double
    public let tiles: [MultiDisplayTile]

    public static func compute(displays: [DeskDisplayInfo], maxCanvasWidth: Int) -> MultiDisplayLayout? {
        guard !displays.isEmpty, maxCanvasWidth >= 2 else { return nil }
        let sorted = displays.sorted { a, b in
            if a.x != b.x { return a.x < b.x }
            if a.y != b.y { return a.y < b.y }
            return a.id < b.id
        }

        var minX = Double.greatestFiniteMagnitude
        var minY = Double.greatestFiniteMagnitude
        var maxX = -Double.greatestFiniteMagnitude
        var maxY = -Double.greatestFiniteMagnitude
        for d in sorted {
            minX = min(minX, d.x)
            minY = min(minY, d.y)
            maxX = max(maxX, d.x + max(0, d.width))
            maxY = max(maxY, d.y + max(0, d.height))
        }

        let unionW = max(2, maxX - minX)
        let unionH = max(2, maxY - minY)
        let scale = unionW > Double(maxCanvasWidth) ? Double(maxCanvasWidth) / unionW : 1.0
        let canvasWidth = max(2, Int((unionW * scale).rounded()) & ~1)
        let canvasHeight = max(2, Int((unionH * scale).rounded()) & ~1)
        let effScaleX = Double(canvasWidth) / unionW
        let effScaleY = Double(canvasHeight) / unionH

        let tiles = sorted.map { d -> MultiDisplayTile in
            let dstX = (d.x - minX) * effScaleX
            let dstY = (d.y - minY) * effScaleY
            let dstW = max(1, d.width * effScaleX)
            let dstH = max(1, d.height * effScaleY)
            let cgRect = CGRect(x: dstX, y: dstY, width: dstW, height: dstH)
            // CoreImage uses bottom-left origin while CGDisplayBounds / Web video use top-left origin.
            let ciY = Double(canvasHeight) - dstY - dstH
            let ciRect = CGRect(x: dstX, y: ciY, width: dstW, height: dstH)
            return MultiDisplayTile(
                displayId: d.id,
                sourceBounds: CGRect(x: d.x, y: d.y, width: d.width, height: d.height),
                cgRect: cgRect,
                ciRect: ciRect
            )
        }

        return MultiDisplayLayout(
            unionBounds: CGRect(x: minX, y: minY, width: unionW, height: unionH),
            canvasWidth: canvasWidth,
            canvasHeight: canvasHeight,
            scale: scale,
            tiles: tiles
        )
    }
}

/// Composites multiple ScreenCaptureKit display streams into one continuous CVPixelBuffer canvas
/// using a Metal-backed CIContext and throttled IOSurface pixel buffer pool.
public final class MultiDisplayCompositor: @unchecked Sendable {
    public let layout: MultiDisplayLayout
    private let ciContext: CIContext
    private let colorSpace = CGColorSpaceCreateDeviceRGB()
    private let pool: CVPixelBufferPool?
    private let tileByDisplayId: [CGDirectDisplayID: MultiDisplayTile]
    private let minIntervalNs: Int64
    private let lock = NSLock()
    private var latestFrames: [CGDirectDisplayID: CVPixelBuffer] = [:]
    private var lastEmitNs: Int64 = 0

    public var onCompositeFrame: ((CVPixelBuffer, Int64) -> Void)?

    public init(layout: MultiDisplayLayout, maxFramerate: Int) {
        self.layout = layout
        self.ciContext = CIContext(options: [.useSoftwareRenderer: false])
        self.minIntervalNs = Int64(1_000_000_000 / max(1, maxFramerate))

        var mapping: [CGDirectDisplayID: MultiDisplayTile] = [:]
        for tile in layout.tiles {
            if let id = CGDirectDisplayID(tile.displayId) {
                mapping[id] = tile
            }
        }
        self.tileByDisplayId = mapping

        let poolAttrs: [CFString: Any] = [
            kCVPixelBufferPoolMinimumBufferCountKey: 3,
        ]
        let bufferAttrs: [CFString: Any] = [
            kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey: layout.canvasWidth,
            kCVPixelBufferHeightKey: layout.canvasHeight,
            kCVPixelBufferIOSurfacePropertiesKey: [:] as [CFString: Any],
            kCVPixelBufferMetalCompatibilityKey: true,
        ]
        var createdPool: CVPixelBufferPool?
        CVPixelBufferPoolCreate(
            kCFAllocatorDefault,
            poolAttrs as CFDictionary,
            bufferAttrs as CFDictionary,
            &createdPool
        )
        self.pool = createdPool
    }

    public func updateFrame(displayId: CGDirectDisplayID, pixelBuffer: CVPixelBuffer, timeStampNs: Int64) {
        lock.lock()
        latestFrames[displayId] = pixelBuffer
        let shouldEmit = lastEmitNs == 0 || (timeStampNs - lastEmitNs) >= minIntervalNs
        if !shouldEmit {
            lock.unlock()
            return
        }
        lastEmitNs = timeStampNs
        let snapshot = latestFrames
        lock.unlock()

        guard let outPool = pool else { return }
        var outBufferRef: CVPixelBuffer?
        let status = CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, outPool, &outBufferRef)
        guard status == kCVReturnSuccess, let outBuffer = outBufferRef else { return }

        let canvasRect = CGRect(x: 0, y: 0, width: layout.canvasWidth, height: layout.canvasHeight)
        var composite = CIImage(color: .black).cropped(to: canvasRect)

        for (dispId, tile) in tileByDisplayId {
            guard let frame = snapshot[dispId] else { continue }
            let srcImage = CIImage(cvPixelBuffer: frame)
            let srcExtent = srcImage.extent
            guard srcExtent.width > 0, srcExtent.height > 0 else { continue }
            let sx = tile.ciRect.width / srcExtent.width
            let sy = tile.ciRect.height / srcExtent.height
            let transformed = srcImage
                .transformed(by: CGAffineTransform(translationX: -srcExtent.origin.x, y: -srcExtent.origin.y))
                .transformed(by: CGAffineTransform(scaleX: sx, y: sy))
                .transformed(by: CGAffineTransform(translationX: tile.ciRect.origin.x, y: tile.ciRect.origin.y))
            composite = transformed.composited(over: composite)
        }

        ciContext.render(composite, to: outBuffer, bounds: canvasRect, colorSpace: colorSpace)
        onCompositeFrame?(outBuffer, timeStampNs)
    }

    public func reset() {
        lock.lock()
        latestFrames.removeAll()
        lastEmitNs = 0
        lock.unlock()
    }
}
