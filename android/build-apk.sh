#!/usr/bin/env bash
set -euo pipefail

project="$(cd "$(dirname "$0")/.." && pwd)"
sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
tools="$sdk/build-tools/35.0.0"
platform="$sdk/platforms/android-35/android.jar"
if [[ ! -x "$tools/apksigner" || ! -f "$platform" ]]; then
    echo 'Indica la ubicación de Android SDK 35 y Build Tools 35.0.0 en ANDROID_HOME.' >&2
    exit 1
fi

output="${1:-$project/android/app/build/outputs/apk/debug/app-debug.apk}"
mkdir -p "$(dirname "$output")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work"/{assets,classes,dex}

page="$project/Editor de video.html"
if [[ ! -f "$page" ]]; then page="$project/Editor_de_video_local.html"; fi
cp "$page" "$work/assets/editor.html"
cp -R "$project"/{css,fuentes,js} "$work/assets/"
cp -R "$project/android/app/src/main/assets/." "$work/assets/"
shopt -s globstar
sources=("$project"/android/app/src/main/java/**/*.java)
jdk="${JAVA_HOME:+$JAVA_HOME/bin/}"
"${jdk}javac" --release 17 -encoding UTF-8 -classpath "$platform" -d "$work/classes" "${sources[@]}"
"${jdk}jar" --create --file "$work/classes.jar" -C "$work/classes" .
"$tools/d8" --lib "$platform" --min-api 29 --output "$work/dex" "$work/classes.jar"

manifest="$project/android/app/src/main/AndroidManifest.xml"
settings="$project/android/app/build.gradle"
version_code="$(awk '$1 == "versionCode" { print $2; exit }' "$settings")"
version_name="$(awk '$1 == "versionName" { print $2; exit }' "$settings" | tr -d "'")"
default_app_id="$(awk '$1 == "applicationId" { print $2; exit }' "$settings" | tr -d "'")"
app_id="${ANDROID_APP_ID:-$default_app_id}"
if [[ ! "$version_code" =~ ^[0-9]+$ || ! "$version_name" =~ ^[0-9]+(\.[0-9]+)+$ ||
      ! "$app_id" =~ ^[a-zA-Z][a-zA-Z0-9_.]+$ ]]; then
    echo 'Revisa el identificador de aplicación y la versión en android/app/build.gradle.' >&2
    exit 1
fi
sed "1s/<manifest /<manifest package=\"$app_id\" android:versionCode=\"$version_code\" android:versionName=\"$version_name\" /" \
    "$manifest" > "$work/AndroidManifest.xml"
if [[ "$app_id" != "$default_app_id" ]]; then
    sed -i 's/android:label="Editor de vídeo"/android:label="Editor de vídeo (prueba)"/' "$work/AndroidManifest.xml"
fi
"$tools/aapt2" link -I "$platform" -A "$work/assets" --manifest "$work/AndroidManifest.xml" \
    --min-sdk-version 29 --target-sdk-version 35 --debug-mode -o "$work/unsigned.apk"
zip -qj "$work/unsigned.apk" "$work/dex/classes.dex"
"$tools/zipalign" -f 4 "$work/unsigned.apk" "$work/aligned.apk"

key="${ANDROID_DEBUG_KEYSTORE:-$HOME/.android/debug.keystore}"
if [[ ! -f "$key" ]]; then
    mkdir -p "$(dirname "$key")"
    "${jdk}keytool" -genkeypair -keystore "$key" -storepass android -keypass android -alias androiddebugkey \
        -dname 'CN=Android Debug,O=Android,C=US' -keyalg RSA -keysize 2048 -validity 10000
fi
"$tools/apksigner" sign --ks "$key" --ks-pass pass:android --key-pass pass:android --v4-signing-enabled false \
    --out "$output" "$work/aligned.apk"
"$tools/apksigner" verify "$output"
printf '%s\n' "$output"
