#!/usr/bin/env bash
# Builds the zip to upload to the Chrome Web Store (also accepted by the Edge Add-ons store).
# Only the files the extension needs: no tests, dev mocks or docs.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(node -p "require('./manifest.json').version")
node --test tests/ >/dev/null
out="dist/sayfile-${version}.zip"
mkdir -p dist
rm -f "$out"
zip -qr "$out" manifest.json background.js content.js lib platforms popup options viewer offscreen ui fonts icons \
  -x '*.DS_Store'
echo "Built $out"
unzip -l "$out" | tail -n +4 | head -n -2 | awk '{print "  " $4}'
