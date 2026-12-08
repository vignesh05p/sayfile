#!/usr/bin/env bash
# Builds dist/Sayfile-share.zip to send to someone who loads the extension by hand
# ("Load unpacked"): a "Sayfile" folder with the extension, plus the install guide.
set -euo pipefail
cd "$(dirname "$0")/.."
node --test tests/ >/dev/null
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/Sayfile"
cp -r manifest.json background.js content.js lib platforms popup options viewer offscreen ui fonts icons "$work/Sayfile/"
# Windows line endings so the guide reads well in any text editor.
sed 's/$/\r/' "docs/How to install Sayfile.txt" > "$work/How to install Sayfile.txt"
mkdir -p dist
out="$PWD/dist/Sayfile-share.zip"
rm -f "$out"
(cd "$work" && zip -qr "$out" Sayfile "How to install Sayfile.txt" -x '*.DS_Store')
echo "Built dist/Sayfile-share.zip ($(du -h "$out" | cut -f1))"
