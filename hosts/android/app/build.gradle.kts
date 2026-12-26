plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

// The engine the app talks to. The emulator reaches the computer it runs on at 10.0.2.2, where the
// Node host listens on 4001 by default. Set another with -Patlas.engine=<url>.
val engine = providers.gradleProperty("atlas.engine").orElse("http://10.0.2.2:4001/")

// The site whose journey addresses open in the app. Set yours with -Patlas.domain=<host>.
val domain = providers.gradleProperty("atlas.domain").orElse("atlas.example.com")

android {
    namespace = "journeyatlas.sample"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }
    defaultConfig {
        applicationId = "journeyatlas.sample"
        minSdk = 26
        // The newest API Robolectric runs, which the tests use.
        targetSdk = 36
        versionCode = 1
        versionName = "1.0"
        buildConfigField("String", "ENGINE", "\"${engine.get()}\"")
        buildConfigField("String", "DOMAIN", "\"${domain.get()}\"")
        manifestPlaceholders["atlasDomain"] = domain.get()
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    // The renderer fixtures, every state of J-014 to J-017, for the gallery.
    sourceSets["main"].assets.directories.add(rootDir.resolve("../../conformance/renderer-fixtures").path)
    testOptions {
        unitTests {
            isIncludeAndroidResources = true
            all {
                it.useJUnitPlatform()
                // The end-to-end test runs when it is given an engine, as CI does.
                providers.gradleProperty("atlas.test-engine").orNull?.let { url -> it.systemProperty("atlas.engine", url) }
            }
        }
    }
}

kotlin {
    compilerOptions { allWarningsAsErrors.set(true) }
}

dependencies {
    implementation("journeyatlas:compose")
    implementation("journeyatlas:design-system")
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.material3)
    implementation(libs.activity.compose)
    implementation(libs.serialization.json)

    testImplementation(platform(libs.compose.bom))
    testImplementation(libs.compose.ui.test.junit4)
    testImplementation(libs.robolectric)
    testImplementation(platform(libs.junit.bom))
    testRuntimeOnly(libs.junit.vintage)
    testRuntimeOnly(libs.junit.launcher)
    debugImplementation(libs.compose.ui.test.manifest)
}
