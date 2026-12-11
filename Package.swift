// swift-tools-version:6.0
// The Swift packages in this repository. SwiftPM finds a package only at the root of a repository,
// so this file is here, and its targets' sources are in ios-renderer/ and design-system/ios/.
// Apps depend on this repository's URL, and the release tags vX.Y.Z are its versions.
import PackageDescription

let package = Package(
  name: "JourneyAtlas",
  platforms: [.iOS(.v17), .macOS(.v14)],
  products: [
    .library(name: "JourneyAtlasRenderer", targets: ["JourneyAtlasRenderer", "JourneyAtlasCore"]),
    .library(name: "AtlasDesignSystem", targets: ["AtlasDesignSystem"]),
  ],
  targets: [
    // The engine client, steps and the journey's model: Foundation only, so it also builds on Linux.
    .target(name: "JourneyAtlasCore", path: "ios-renderer/Sources/JourneyAtlasCore"),
    // The SwiftUI views: the journey view, the component registry, notices and the fallback.
    .target(name: "JourneyAtlasRenderer", dependencies: ["JourneyAtlasCore"], path: "ios-renderer/Sources/JourneyAtlasRenderer"),
    .testTarget(
      name: "JourneyAtlasCoreTests",
      dependencies: ["JourneyAtlasCore"],
      path: "ios-renderer/Tests/JourneyAtlasCoreTests"
    ),
    // Runs only where SwiftUI is, on Apple platforms.
    .testTarget(
      name: "JourneyAtlasRendererTests",
      dependencies: ["JourneyAtlasRenderer", "JourneyAtlasCore"],
      path: "ios-renderer/Tests/JourneyAtlasRendererTests"
    ),
    // This repository's design system. So far its generated tokens and props models.
    .target(name: "AtlasDesignSystem", path: "design-system/ios/Sources/AtlasDesignSystem"),
    .testTarget(
      name: "AtlasDesignSystemTests",
      dependencies: ["AtlasDesignSystem"],
      path: "design-system/ios/Tests/AtlasDesignSystemTests"
    ),
  ]
)
