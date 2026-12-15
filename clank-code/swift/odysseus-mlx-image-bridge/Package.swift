// swift-tools-version: 6.3
import PackageDescription

let package = Package(
    name: "odysseus-mlx-image-bridge",
    platforms: [.macOS(.v26)],
    products: [
        .executable(name: "odysseus-mlx-inpaint", targets: ["OdysseusMLXInpaint"]),
        .executable(name: "odysseus-mlx-colorize", targets: ["OdysseusMLXColorize"]),
    ],
    dependencies: [
        .package(url: "https://github.com/xocialize/mlx-lama-swift", revision: "f085b8f4fddf6320a347e0e3ecb28fad20959b53"),
        .package(url: "https://github.com/xocialize/mlx-ddcolor-swift", revision: "0bf684108316260a42c5c59db52e936c6a9336b6"),
    ],
    targets: [
        .executableTarget(
            name: "OdysseusMLXInpaint",
            dependencies: [
                .product(name: "LaMa", package: "mlx-lama-swift"),
                .product(name: "MIGAN", package: "mlx-lama-swift"),
            ]
        ),
        .executableTarget(
            name: "OdysseusMLXColorize",
            dependencies: [
                .product(name: "DDColor", package: "mlx-ddcolor-swift"),
            ]
        ),
    ]
)
