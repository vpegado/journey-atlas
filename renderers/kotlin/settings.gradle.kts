// The Android renderer: `core`, the engine client and the journey's model on the JVM, and
// `compose`, the Compose views on top of it. Also builds this repository's design system.
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "journey-atlas-renderer"
include(":core", ":compose")

// This repository's design system, which apps use with the renderer, from design-system/android.
include(":design-system")
project(":design-system").projectDir = file("../../design-system/android")
