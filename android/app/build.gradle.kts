plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "ai.learnharness.phone"
    compileSdk = 34
    defaultConfig {
        applicationId = "ai.learnharness.phone"
        minSdk = 26
        targetSdk = 34
        versionCode = 1
        versionName = "0.7.0"
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            // Signed with the local debug key so the APK installs without a Play Store account.
            signingConfig = signingConfigs.getByName("debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}
