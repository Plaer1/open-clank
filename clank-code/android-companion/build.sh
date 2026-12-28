#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
sdk=${ANDROID_HOME:?Set ANDROID_HOME to the SDK directory}
tools="$sdk/build-tools/35.0.0"
api="$sdk/platforms/android-37.0/android.jar"
if [[ ! -f "$api" ]]; then api="$sdk/platforms/android-37/android.jar"; fi
out=${OUT:-"$(pwd)/../../.clanker/artifacts/gribble-pairing/companion"}
mkdir -p "$out"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
qr=${ZXING_JAR:-"$out/core-3.5.3.jar"}
if [ ! -f "$qr" ]; then
  curl -fsSL https://repo.maven.apache.org/maven2/com/google/zxing/core/3.5.3/core-3.5.3.jar -o "$qr"
fi
echo "8d8064c1636fdaef7189dd9055c7d59950a8940a12f2293956446ec3c109fd82  $qr" | sha256sum -c -
cp -R assets "$work/assets"
cp assets/ZXing-LICENSE.txt "$work/assets/OCR-Apache-2.0.txt"
# Offline recognition, bundled across all four Android ABIs.
fetch() {
    local dest="$out/$1"
    if ! echo "$2  $dest" | sha256sum --check --status 2>/dev/null; then
        curl -fsSL "$3" -o "$work/$1"
        echo "$2  $work/$1" | sha256sum -c -
        mv "$work/$1" "$dest"
    fi
}
fetch tess-4.9.0.aar bce5d6413a1a5ae3d7240033fbbc851ba3217d0a08d9769400e17a077f42cb2a https://jitpack.io/cz/adaptech/tesseract4android/tesseract4android/4.9.0/tesseract4android-4.9.0.aar
fetch eng.traineddata 7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2 https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/main/eng.traineddata
unzip -q "$out/tess-4.9.0.aar" 'jni/*' classes.jar -d "$work"
mv "$work/jni" "$work/lib"
cp "$out/eng.traineddata" "$work/assets/"

cp ../static/brand/open-clank/PNG-Transparent-1024/open-clank-primary-logo-wide.png "$work/assets/logo.png"
cp ../static/fonts/ComicClank-OFL.txt "$work/assets/"
for weight in Regular Bold; do
  cp "../static/fonts/ComicClank-$weight.woff2" "$work/assets/"
  (cd "$work/assets" && woff2_decompress "ComicClank-$weight.woff2" && rm "ComicClank-$weight.woff2")
done
node --input-type=module > "$work/assets/themes.json" <<'JS'
import { THEMES } from '../static/js/theme/tokens.js';
import { CLANKER_THEME_DEFAULTS } from '../static/js/themeDefaults.js';
console.log(JSON.stringify(Object.fromEntries(Object.entries(THEMES).map(([id, {bg,fg,panel,border,red}]) =>
  [id, {bg,fg,panel,border,red,pattern:CLANKER_THEME_DEFAULTS[id]?.pattern || ''}]))));
JS
"$tools/aapt2" compile --dir res -o "$work/res.zip"
"$tools/aapt2" link -o "$work/app.apk" -I "$api" --manifest AndroidManifest.xml -A "$work/assets" "$work/res.zip"
javac --release 17 -cp "$api:$qr:$work/classes.jar" -d "$work/classes" $(find src -name '*.java')
jar cf "$work/app.jar" -C "$work/classes" .
"$tools/d8" --lib "$api" --min-api 31 --output "$work" "$work/app.jar" "$qr" "$work/classes.jar"
jar uf "$work/app.apk" -C "$work" classes.dex -C "$work" lib
"$tools/zipalign" -f 4 "$work/app.apk" "$work/aligned.apk"
if [ -n "${COMPANION_RELEASE_KEY:-}" ]; then
  : "${COMPANION_STORE_PASS_FILE:?Set the release keystore password file}"
  apk="$out/open-clank-companion-release.apk"
  "$tools/apksigner" sign --ks "$COMPANION_RELEASE_KEY" --ks-pass "file:$COMPANION_STORE_PASS_FILE" --out "$apk" "$work/aligned.apk"
else
  key="$out/debug.jks"
  if [ ! -e "$key" ]; then
    (umask 077; keytool -genkeypair -keystore "$key" -alias androiddebugkey -keyalg RSA -validity 3650 -storepass android -keypass android -dname "CN=Android Debug")
  fi
  apk="$out/open-clank-companion-debug.apk"
  "$tools/apksigner" sign --ks "$key" --ks-pass pass:android --out "$apk" "$work/aligned.apk"
fi
"$tools/apksigner" verify "$apk"
echo "$apk"
