#!/bin/bash
# Sets Zen Notes up for Cra (or any Chromium browser) on macOS:
#   1. installs the helper that reads and writes the .md files,
#   2. registers it with Cra (and Chrome, if you use it too),
#   3. builds the Chromium version of the extension into build/cra-extension.
# Usage: ./install-cra.sh ["/path/to/notes folder"]
set -euo pipefail

HOST_NAME="zen_notes"
# Fixed by the "key" in extension/manifest.chromium.json, so it is the same
# wherever the folder is loaded from.
EXT_ID="icjhpjcidganfgafdlnnmapeapgnaoml"
SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(cd "$SRC_DIR/.." && pwd)"
APP_DIR="$HOME/Library/Application Support/ZenNotes"
HOST_PATH="$APP_DIR/zen_notes_host.py"
OUT="$REPO_DIR/build/cra-extension"

if ! /usr/bin/env python3 -V >/dev/null 2>&1; then
  echo "python3 is required. Install the Xcode command line tools with: xcode-select --install" >&2
  exit 1
fi

mkdir -p "$APP_DIR"
cp "$SRC_DIR/zen_notes_host.py" "$HOST_PATH"
chmod +x "$HOST_PATH"

if [ $# -ge 1 ]; then
  mkdir -p "$1"
  printf '{\n  "folder": "%s"\n}\n' "$1" > "$APP_DIR/config.json"
fi

MANIFEST=$(cat <<EOF
{
  "name": "$HOST_NAME",
  "description": "Zen Notes local markdown storage",
  "path": "$HOST_PATH",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$EXT_ID/"]
}
EOF
)

# Cra's Chromium reads its own NativeMessagingHosts folder. Cra rebuilds the
# links in it at every launch but keeps plain files, like this one.
for dir in "$HOME/Library/Application Support/Cra/Chromium/NativeMessagingHosts" \
           "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"; do
  [ -d "$(dirname "$dir")" ] || continue
  mkdir -p "$dir"
  echo "$MANIFEST" > "$dir/$HOST_NAME.json"
  echo "Registered helper in $dir"
done

# The Chromium extension: the same files as the Firefox one, with its own manifest.
rm -rf "$OUT"
mkdir -p "$OUT"
cd "$REPO_DIR/extension"
cp -R background.js compat.js shortcut.js note.html popup.html library.html icons dist "$OUT/"
cp manifest.chromium.json "$OUT/manifest.json"
echo "Extension folder: $OUT"

FOLDER=$(python3 -c "import json,os;print(json.load(open(os.path.expanduser('$APP_DIR/config.json'))).get('folder'))" 2>/dev/null || echo "$HOME/Zen Notes")
echo "Notes will be saved in: $FOLDER"
echo
echo "Next: in Cra open Settings > Extensions, add the extension folder above, and restart Cra."
