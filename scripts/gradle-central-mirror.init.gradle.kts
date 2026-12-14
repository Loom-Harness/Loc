// Gradle init script: resolve Maven Central and the plugin portal through
// Google's Central mirror first, and keep the originals behind it as fallback.
//
// repo.maven.apache.org answers 429 Too Many Requests under load (CI runners
// and the sandbox proxy alike), and plugins.gradle.org redirects plugin
// artifacts back to that host.  The mirror serves the same artifacts.  The
// mirror goes FIRST and the build's own repositories stay behind it: a Gradle
// repository that fails with anything but a 404 is skipped for the rest of the
// build and resolution moves on to the next one, so a mirror outage degrades to
// today's behaviour instead of failing the build.
//
//   gradle -I scripts/gradle-central-mirror.init.gradle.kts bootJar
//   cp scripts/gradle-central-mirror.init.gradle.kts ~/.gradle/init.d/    # every build on the machine
//
// CI installs it through .github/actions/gradle-mirror; docker builds of the
// emitted Dockerfile get it through scripts/gradle-mirror.mjs.
// LOOM_GRADLE_MIRROR_URL overrides the mirror (tests point it at a dead host to
// exercise the fallback).
val mirror = System.getenv("LOOM_GRADLE_MIRROR_URL") ?: "https://maven-central.storage-download.googleapis.com/maven2"

fun RepositoryHandler.centralMirror() {
    maven {
        name = "CentralMirror"
        setUrl(mirror)
    }
}

gradle.beforeSettings {
    pluginManagement.repositories {
        centralMirror()
        // naming any plugin repository drops Gradle's default, so restore it as the fallback
        gradlePluginPortal()
    }
}

gradle.allprojects {
    buildscript.repositories.centralMirror()
    repositories.centralMirror()
}
