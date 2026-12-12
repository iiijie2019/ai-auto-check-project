#!/usr/bin/env bash
set -euo pipefail

scripts_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
project_dir="$(cd "$scripts_dir/../.." && pwd)"
output_dir="${1:-$project_dir/release/windows-x64}"
cache_dir="${VIDEO_REVIEW_WINDOWS_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/video-review/windows-x64}"
work_dir="$(mktemp -d "${TMPDIR:-/tmp}/video-review-windows.XXXXXXXX")"
trap 'rm -rf "$work_dir"' EXIT
mkdir -p "$output_dir" "$cache_dir"
output_dir="$(cd "$output_dir" && pwd)"
cache_dir="$(cd "$cache_dir" && pwd)"

checksum() {
  if command -v shasum >/dev/null; then
    shasum -a 256 "$1"
  else
    sha256sum "$1"
  fi
}

fetch_asset() {
  local filename="$1" url="$2" expected="$3" cached="$cache_dir/$1" actual
  if [[ ! -f "$cached" ]] || [[ "$(checksum "$cached" | cut -d ' ' -f 1)" != "$expected" ]]; then
    curl --fail --location --silent --show-error --retry 2 --max-time 240 "$url" -o "$work_dir/$filename"
    actual="$(checksum "$work_dir/$filename" | cut -d ' ' -f 1)"
    if [[ "$actual" != "$expected" ]]; then
      printf 'SHA-256 mismatch for %s\n' "$filename" >&2
      return 1
    fi
    mv "$work_dir/$filename" "$cached"
  fi
}

command -v makensis >/dev/null || { printf 'Install NSIS (makensis) first.\n' >&2; exit 1; }
command -v zip >/dev/null || { printf 'Install zip first.\n' >&2; exit 1; }
node_version="22.24.0"
fetch_asset node-win-x64.zip "https://nodejs.org/dist/v$node_version/node-v$node_version-win-x64.zip" \
  4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366

payload="$work_dir/payload"
mkdir -p "$payload/app" "$payload/runtime" "$payload/ffmpeg"
unzip -p "$cache_dir/node-win-x64.zip" "node-v$node_version-win-x64/node.exe" > "$payload/runtime/node.exe"
unzip -p "$cache_dir/node-win-x64.zip" "node-v$node_version-win-x64/LICENSE" > "$payload/runtime/LICENSE.txt"

case "${VIDEO_REVIEW_WINDOWS_MEDIA:-legacy}" in
  btbn)
    ffmpeg_release="autobuild-2026-12-11-12-45"
    ffmpeg_prefix="ffmpeg-n8.1.4-18-g22b33bc196-win64-lgpl-shared-8.1"
    ffmpeg_url="https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/$ffmpeg_release/$ffmpeg_prefix.zip"
    fetch_asset "$ffmpeg_prefix.zip" "$ffmpeg_url" b1f3e1db6c559c6af2848ff727dbb719cf0a5b91a8b0c62e307ddf89851ef7c5
    unzip -q "$cache_dir/$ffmpeg_prefix.zip" -d "$work_dir"
    cp "$work_dir/$ffmpeg_prefix/bin/ffmpeg.exe" "$work_dir/$ffmpeg_prefix/bin/ffprobe.exe" \
      "$work_dir/$ffmpeg_prefix/bin/"*.dll "$payload/ffmpeg/"
    find "$work_dir/$ffmpeg_prefix" -maxdepth 1 -type f -exec cp {} "$payload/ffmpeg/" \;
    cat > "$payload/ffmpeg/SOURCE.txt" <<MEDIA_SOURCE
FFmpeg LGPL 8.1 branch build ($ffmpeg_release)
Build archive: $ffmpeg_url
Corresponding source: https://github.com/FFmpeg/FFmpeg/tree/22b33bc196
Build instructions: https://github.com/FFmpeg-Builds/FFmpeg-Builds/tree/$ffmpeg_release
MEDIA_SOURCE
    ;;
  legacy)
    ffmpeg_tarball="ffmpeg-installer-win32-x64-4.1.0.tgz"
    ffprobe_tarball="ffprobe-installer-win32-x64-5.1.0.tgz"
    fetch_asset "$ffmpeg_tarball" https://registry.npmjs.org/@ffmpeg-installer/win32-x64/-/win32-x64-4.1.0.tgz \
      2aa313be3585994d710197bc4196f5fcbb6a1469be1013b24d200e45d773592f
    fetch_asset "$ffprobe_tarball" https://registry.npmjs.org/@ffprobe-installer/win32-x64/-/win32-x64-5.1.0.tgz \
      97992b5e3b651c7df625831fd369eecc5ec0e9532ac98921138b1c4fbc8de96e
    tar -xOf "$cache_dir/$ffmpeg_tarball" package/ffmpeg.exe > "$payload/ffmpeg/ffmpeg.exe"
    tar -xOf "$cache_dir/$ffprobe_tarball" package/ffprobe.exe > "$payload/ffmpeg/ffprobe.exe"
    tar -xOf "$cache_dir/$ffmpeg_tarball" package/README.md > "$payload/ffmpeg/ffmpeg-README.txt"
    tar -xOf "$cache_dir/$ffprobe_tarball" package/README.md > "$payload/ffmpeg/ffprobe-README.txt"
    cat > "$payload/ffmpeg/SOURCE.txt" <<'MEDIA_SOURCE'
Windows test builds sourced from the project's npm media dependencies.
FFmpeg: https://www.npmjs.com/package/@ffmpeg-installer/win32-x64/v/4.1.0
FFprobe: https://www.npmjs.com/package/@ffprobe-installer/win32-x64/v/5.1.0
FFmpeg source: https://github.com/FFmpeg/FFmpeg/tree/f22fcd4
FFprobe source: https://github.com/FFmpeg/FFmpeg/tree/2296078
GPL-3.0 license: https://www.gnu.org/licenses/gpl-3.0.txt
MEDIA_SOURCE
    ;;
  *)
    printf 'Unknown VIDEO_REVIEW_WINDOWS_MEDIA setting.\n' >&2
    exit 1
    ;;
esac

if [[ "${VIDEO_REVIEW_SKIP_BUILD:-0}" != 1 ]]; then
  (cd "$project_dir" && npm run build)
fi
for required in dist/main.js dist/video-review/ui/index.html dist/video-review/ui/app.js dist/video-review/ui/video-review.svg; do
  [[ -f "$project_dir/$required" ]] || { printf 'Missing build file %s\n' "$required" >&2; exit 1; }
done
cp -R "$project_dir/dist" "$payload/app/"
cp "$project_dir/package.json" "$project_dir/package-lock.json" "$payload/app/"
(cd "$payload/app" && npm ci --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund)
rm -f "$payload/app/package-lock.json"
# Some npm dependencies ship their own publishing configuration.
find "$payload/app" -type f \( -name '.env' -o -name '.env.*' -o -name '.npmrc' \) -delete
find "$payload/app/dist" -name '*.js.map' -delete
find "$payload/app/dist" -name '*.tsbuildinfo' -delete
find "$payload/app/node_modules" -name '*.node' -print > "$work_dir/native-modules.txt"
if [[ -s "$work_dir/native-modules.txt" ]]; then
  printf 'Native Node modules require a Windows x64 build.\n' >&2
  exit 1
fi

cp "$scripts_dir/launch.cjs" "$payload/"
cp "$scripts_dir/VideoReview.ico" "$payload/"
sed 's/$/'$'\r/' "$scripts_dir/Start.cmd" > "$payload/Start.cmd"
{ printf '\357\273\277'; sed 's/$/'$'\r/' "$scripts_dir/使用说明.txt"; } > "$payload/使用说明.txt"
makensis -V3 "-DOUTPUT=$payload/VideoReview.exe" "$scripts_dir/launcher.nsi"
makensis -V3 "-DOUTPUT=$work_dir/VideoReview-Setup-x64.exe" "-DPAYLOAD=$payload" "$scripts_dir/install.nsi"

# Only the portable archive keeps user data next to the executable.
touch "$payload/portable.flag"
printf '@echo off\r\n"%%~dp0VideoReview.exe" --restart\r\n' > "$payload/Restart.cmd"
printf '@echo off\r\n"%%~dp0VideoReview.exe" --stop\r\n' > "$payload/Stop.cmd"
mv "$payload" "$work_dir/VideoReview"
(cd "$work_dir" && zip -qr VideoReview-Portable-x64.zip VideoReview)
cp "$work_dir/VideoReview-Setup-x64.exe" "$work_dir/VideoReview-Portable-x64.zip" "$output_dir/"
(cd "$output_dir" && {
  checksum VideoReview-Setup-x64.exe
  checksum VideoReview-Portable-x64.zip
} > SHA256SUMS.txt)
printf 'Windows x64 installer: %s/VideoReview-Setup-x64.exe\n' "$output_dir"
printf 'Windows x64 portable: %s/VideoReview-Portable-x64.zip\n' "$output_dir"
