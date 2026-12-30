// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "MeetingSpeakers",
    platforms: [.macOS(.v14)],
    targets: [
        .target(name: "FastClusterWrapper", path: ".build-local/FastClusterWrapper",
                exclude: ["README.md"], publicHeadersPath: "include"),
        .target(name: "FluidAudio", dependencies: ["FastClusterWrapper"], path: ".build-local/FluidAudio-local"),
        .executableTarget(name: "meeting-speakers", dependencies: ["FluidAudio"], path: "Sources")
    ],
    cxxLanguageStandard: .cxx17
)
