// This repository's design system for Android: its tokens and props, generated, and a Compose view
// for every component, with its registry and gallery. The Android renderer's build includes it.
plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.kotlin.compose)
    `maven-publish`
    alias(libs.plugins.kotlin.serialization)
    // Snapshot tests on the JVM, with no emulator; the images are in src/test/snapshots.
    alias(libs.plugins.paparazzi)
}

android {
    publishing { singleVariant("release") { withSourcesJar() } }
    namespace = "journeyatlas.designsystem"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }
    defaultConfig { minSdk = 26 }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    testOptions {
        unitTests.all {
            it.useJUnitPlatform()
            // The renderer fixtures, drawn by every engine; see conformance/README.md.
            it.systemProperty("fixtures", projectDir.resolve("../../conformance/renderer-fixtures").absolutePath)
            // What the tests read, so a change to any of it runs them again.
            it.inputs.dir(projectDir.resolve("../../conformance/renderer-fixtures")).withPathSensitivity(PathSensitivity.RELATIVE)
            it.inputs.file(projectDir.resolve("../../design-system/supported.json")).withPathSensitivity(PathSensitivity.RELATIVE)
            it.inputs.dir(projectDir.resolve("../../journeys")).withPathSensitivity(PathSensitivity.RELATIVE)
        }
    }
}

kotlin {
    explicitApi()
    compilerOptions { allWarningsAsErrors.set(true) }
}

dependencies {
    api(project(":compose"))
    api(libs.serialization.json)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.foundation)
    implementation(libs.compose.material3)
    implementation(libs.lifecycle.runtime.compose)
    implementation(libs.zxing.core)

    testImplementation(kotlin("test-junit5"))
    testImplementation(platform(libs.junit.bom))
    testImplementation(libs.junit.jupiter)
    testRuntimeOnly(libs.junit.launcher)
}

publishing {
    publications {
        create<MavenPublication>("release") { afterEvaluate { from(components["release"]) } }
    }
}
