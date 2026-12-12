// The sample app: J-014 against a local engine, and the design system's gallery. It builds the
// renderer and the design system from android-renderer, as an included build, and shares its
// version catalog, so every version is pinned in one place.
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
        // Google's mirror of Maven Central first: Maven Central answers GitHub's runners with
        // "429 Too Many Requests" when they download the test libraries.
        maven("https://maven-central.storage-download.googleapis.com/maven2/")
        mavenCentral()
    }
    versionCatalogs {
        create("libs") { from(files("../../android-renderer/gradle/libs.versions.toml")) }
    }
}

rootProject.name = "journey-atlas-sample"
include(":app")
includeBuild("../../android-renderer")
