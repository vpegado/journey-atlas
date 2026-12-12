// swift-tools-version:6.0
// The Swift packages in this repository. SwiftPM finds a package only at the root of a repository,
// so this file is here, and its targets' sources are in renderers/swift/ and design-system/ios/.
// Apps depend on this repository's URL, and the release tags vX.Y.Z are its versions.
import PackageDescription

let package = Package(
  name: "JourneyAtlas",
  platforms: [.iOS(.v17), .macOS(.v14)],
  products: [
    .library(name: "JourneyAtlasRenderer", targets: ["JourneyAtlasRenderer", "JourneyAtlasCore"]),
    .library(name: "AtlasDesignSystem", targets: ["AtlasDesignSystem"]),
  ],
  dependencies: [
    // Only the design system's snapshot tests use it.
    .package(url: "https://github.com/pointfreeco/swift-snapshot-testing", exact: "1.19.7"),
  ],
  targets: [
    // The engine client, steps and the journey's model: Foundation only, so it also builds on Linux.
    .target(name: "JourneyAtlasCore", path: "renderers/swift/Sources/JourneyAtlasCore"),
    // The SwiftUI views: the journey view, the component registry, notices and the fallback.
    .target(name: "JourneyAtlasRenderer", dependencies: ["JourneyAtlasCore"], path: "renderers/swift/Sources/JourneyAtlasRenderer"),
    .testTarget(
      name: "JourneyAtlasCoreTests",
      dependencies: ["JourneyAtlasCore"],
      path: "renderers/swift/Tests/JourneyAtlasCoreTests"
    ),
    // Runs only where SwiftUI is, on Apple platforms.
    .testTarget(
      name: "JourneyAtlasRendererTests",
      dependencies: ["JourneyAtlasRenderer", "JourneyAtlasCore"],
      path: "renderers/swift/Tests/JourneyAtlasRendererTests"
    ),
    // This repository's design system: its tokens and props, generated, and a SwiftUI view for
    // every component, with its registry and gallery.
    .target(
      name: "AtlasDesignSystem",
      dependencies: ["JourneyAtlasRenderer", "JourneyAtlasCore"],
      path: "design-system/ios/Sources/AtlasDesignSystem"
    ),
    // The snapshot tests run on iOS, with their images in __Snapshots__.
    .testTarget(
      name: "AtlasDesignSystemTests",
      dependencies: [
        "AtlasDesignSystem", "JourneyAtlasRenderer", "JourneyAtlasCore",
        .product(name: "SnapshotTesting", package: "swift-snapshot-testing", condition: .when(platforms: [.iOS])),
      ],
      path: "design-system/ios/Tests/AtlasDesignSystemTests",
      exclude: ["__Snapshots__"]
    ),
  ]
)
