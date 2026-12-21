plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "id.bpkh.dokumentasi"
    compileSdk = 34

    defaultConfig {
        applicationId = "id.bpkh.dokumentasi"
        minSdk = 26
        targetSdk = 34
        versionCode = (project.findProperty("versionCode") as String?)?.toIntOrNull() ?: 1
        versionName = (project.findProperty("versionName") as String?) ?: "3.9.36"
        // Mesin peta MapLibre hanya untuk prosesor HP (ARM 64/32-bit); x86 hanya dipakai emulator.
        ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a") }
    }

    // Library native dikemas terkompresi agar APK < 25 MB (batas berkas Cloudflare Pages untuk www/dl).
    packaging { jniLibs { useLegacyPackaging = true } }

    signingConfigs {
        create("release") {
            val ks = System.getenv("KEYSTORE_PATH")
            if (ks != null) {
                storeFile = file(ks)
                storePassword = System.getenv("KEYSTORE_PASSWORD")
                keyAlias = System.getenv("KEY_ALIAS")
                keyPassword = System.getenv("KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            if (System.getenv("KEYSTORE_PATH") != null) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }

    // Aset menu peta native (font label offline). Terpisah dari src/main/assets
    // karena workflow build menghapus dan mengisi ulang folder itu dari www/.
    sourceSets["main"].assets.srcDirs("src/main/assets", "src/peta/assets")
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.webkit:webkit:1.11.0")
    implementation("androidx.camera:camera-core:1.3.4")
    implementation("androidx.camera:camera-camera2:1.3.4")
    implementation("androidx.camera:camera-lifecycle:1.3.4")
    implementation("androidx.camera:camera-view:1.3.4")
    implementation("androidx.lifecycle:lifecycle-runtime:2.7.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.7.3")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    // Menu peta native: MapLibre 12.3.1 (mendukung pmtiles:// dan mbtiles:// lokal).
    // Jangan naik ke 13.x selama plugin Kotlin masih 1.9.x.
    implementation("org.maplibre.gl:android-sdk:12.3.1")
}
