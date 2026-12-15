#!/usr/bin/env bash
# Android builds on a fresh cloud machine (2026-12-12: a new container had no SDK, Maven Central answered 429 and
# the signing key, kept only in the old container's scratchpad, was lost). Run in the background by session-start.sh;
# idempotent, prints nothing a session needs. The log is /tmp/android-setup.log.
#  1. The Android SDK in /opt/android-sdk: command-line tools, platform 37, build-tools 37, platform-tools.
#  2. A Gradle init script sending every Maven Central request (Gradle's and Robolectric's) to Google's mirror.
#  3. The release signing key from Secret Manager (android-upload-keystore, android-upload-keystore-password in
#     gemstrack-pos), when the service account may read it, into ~/.android-signing (0600). Never printed.
set -u
SDK=/opt/android-sdk
if [ ! -x "$SDK/cmdline-tools/latest/bin/sdkmanager" ]; then
  tmp=$(mktemp -d)
  zip=$(curl -fsS https://dl.google.com/android/repository/repository2-3.xml | grep -o 'commandlinetools-linux-[0-9]*_latest.zip' | sort -u | tail -1)
  if [ -n "$zip" ] && curl -fsS -o "$tmp/clt.zip" "https://dl.google.com/android/repository/$zip"; then
    mkdir -p "$SDK/cmdline-tools" && unzip -q "$tmp/clt.zip" -d "$tmp" && rm -rf "$SDK/cmdline-tools/latest" && mv "$tmp/cmdline-tools" "$SDK/cmdline-tools/latest"
  fi
  rm -rf "$tmp"
fi
if [ -x "$SDK/cmdline-tools/latest/bin/sdkmanager" ] && [ ! -d "$SDK/platforms/android-37.0" ]; then
  export ANDROID_HOME=$SDK ANDROID_SDK_ROOT=$SDK
  yes | "$SDK/cmdline-tools/latest/bin/sdkmanager" --licenses >/dev/null 2>&1
  "$SDK/cmdline-tools/latest/bin/sdkmanager" "platforms;android-37.0" "build-tools;37.0.0" "platform-tools" >/dev/null 2>&1
fi

mkdir -p "$HOME/.gradle/init.d"
cat > "$HOME/.gradle/init.d/mirror.gradle" <<'GRADLE'
// Maven Central through Google's mirror (Central answers 429 to cloud machines): every repository pointing at Central.
def mirror = 'https://maven-central.storage-download.googleapis.com/maven2/'
def redirect = { repos ->
    repos.withType(MavenArtifactRepository).configureEach { r ->
        if (r.url.toString().contains('repo.maven.apache.org') || r.url.toString().contains('repo1.maven.org')) r.url = mirror
    }
}
settingsEvaluated { s ->
    redirect(s.pluginManagement.repositories)
    redirect(s.dependencyResolutionManagement.repositories)
}
allprojects {
    redirect(buildscript.repositories)
    redirect(repositories)
    tasks.withType(Test).configureEach { systemProperty 'robolectric.dependency.repo.url', mirror }
}
GRADLE

if command -v gcloud >/dev/null 2>&1; then
  K="$HOME/.android-signing"
  if [ ! -s "$K/release.jks" ]; then
    (umask 077; mkdir -p "$K"
     env -u CLOUDSDK_AUTH_ACCESS_TOKEN gcloud secrets versions access latest --secret=android-upload-keystore --project gemstrack-pos --out-file="$K/release.jks" >/dev/null 2>&1 \
       && env -u CLOUDSDK_AUTH_ACCESS_TOKEN gcloud secrets versions access latest --secret=android-upload-keystore-password --project gemstrack-pos --out-file="$K/kp" >/dev/null 2>&1 \
       || rm -f "$K/release.jks" "$K/kp")
  fi
fi
exit 0
