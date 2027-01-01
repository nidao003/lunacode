// swift-tools-version: 5.10
import PackageDescription

let package = Package(
    name: "LunaDeskHost",
    platforms: [
        .macOS(.v14),
    ],
    products: [
        .library(name: "DeskHostCore", targets: ["DeskHostCore"]),
        .executable(name: "luna-desk-host", targets: ["LunaDeskHost"]),
    ],
    dependencies: [
        .package(url: "https://github.com/stasel/WebRTC.git", exact: "159.0.0"),
    ],
    targets: [
        .target(
            name: "CGVirtualDisplayBridge",
            publicHeadersPath: "include"
        ),
        .target(
            name: "DeskHostCore",
            dependencies: [
                "CGVirtualDisplayBridge",
                .product(name: "WebRTC", package: "WebRTC"),
            ],
            linkerSettings: [
                .linkedFramework("ScreenCaptureKit"),
                .linkedFramework("ApplicationServices"),
                .linkedFramework("AppKit"),
                .linkedFramework("CoreGraphics"),
                .linkedFramework("CoreImage"),
                .linkedFramework("CoreMedia"),
                .linkedFramework("CoreVideo"),
                .linkedFramework("VideoToolbox"),
            ]
        ),
        .executableTarget(
            name: "LunaDeskHost",
            dependencies: ["DeskHostCore"]
        ),
        .testTarget(
            name: "DeskHostTests",
            dependencies: ["DeskHostCore"]
        ),
    ]
)
