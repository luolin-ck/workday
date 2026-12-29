// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "MeetingSpeakers",
    platforms: [.macOS(.v14)],
    targets: [
        .target(name: "FluidAudio", path: ".build-local/FluidAudio-local"),
        .executableTarget(name: "meeting-speakers", dependencies: ["FluidAudio"], path: "Sources")
    ]
)
