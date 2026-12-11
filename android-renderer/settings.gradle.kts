// The Android renderer: `core`, the engine client and the journey's model on the JVM, and
// `compose`, the Compose views on top of it.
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
