plugins {
    alias(libs.plugins.android.library) apply false
    alias(libs.plugins.kotlin.jvm) apply false
    alias(libs.plugins.kotlin.serialization) apply false
    alias(libs.plugins.kotlin.compose) apply false
    alias(libs.plugins.paparazzi) apply false
}

allprojects {
    group = "journeyatlas"
    version = providers.gradleProperty("version").get()
}

// `./gradlew publish` writes every library, with its POM and sources, to build/repository: a Maven
// repository that each release attaches as a zip.
subprojects {
    plugins.withId("maven-publish") {
        extensions.configure<PublishingExtension> {
            repositories { maven { name = "release"; url = uri(rootProject.layout.buildDirectory.dir("repository")) } }
        }
    }
}
