#!/bin/bash
# Builds Cra with a Notes page in its Library (next to Easels) that lists the
# Zen Notes in your notes folder and opens them in the Zen Notes extension.
#
# Needs Xcode 16 or newer (not just the command line tools) and about 1 GB free
# for Cra's engine. The result is "Cra with Notes.app" in ~/Applications; the
# Cra in /Applications is left as it is, so you can go back to it any time.
#
# Usage: cra-patch/build.sh [Cra version, e.g. 1.0.1]   (default: the installed one)
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
PATCH="$HERE/notes-library.patch"
SRC="$HERE/../build/cra-src"
OUT="$HOME/Applications/Cra with Notes.app"

if ! xcodebuild -version >/dev/null 2>&1; then
  echo "Xcode is needed to build Cra. Install it from the App Store, open it once, then run:" >&2
  echo "  sudo xcode-select -s /Applications/Xcode.app" >&2
  exit 1
fi

VERSION="${1:-$(defaults read /Applications/Cra.app/Contents/Info.plist CFBundleShortVersionString 2>/dev/null || true)}"
if [ -z "$VERSION" ]; then
  echo "Couldn't find Cra in /Applications. Pass the version to build, e.g. cra-patch/build.sh 1.0.1" >&2
  exit 1
fi
echo "Building Cra $VERSION with the Notes page…"

rm -rf "$SRC"
git clone --quiet --depth 1 --branch "v$VERSION" https://github.com/VictorKildahl/cra "$SRC"
cd "$SRC"
git apply "$PATCH"

# The Notes page's own tests, and the Library tests it touches.
swift test --package-path Packages/CraCore --filter 'ZenNotesTests|LibraryRailIconsTests|LibrarySwipeTests|LibraryPageTests'

# Built as the same version as the Cra it stands in for, so neither copy takes over
# from the other while it runs (Cra quits an older running copy of itself).
CRA_VERSION="$VERSION" scripts/build.sh

mkdir -p "$HOME/Applications"
rm -rf "$OUT"
cp -R build/Cra.app "$OUT"
echo
echo "Built: $OUT"
echo "Quit Cra, then open \"Cra with Notes\". It uses the same spaces, tabs and extensions."
echo "It doesn't update itself: after Cra updates, run this script again."
