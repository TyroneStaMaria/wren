#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

identity="${APPLE_SIGNING_IDENTITY:--}"
timestamp=(--timestamp)
if [[ "$identity" == '-' ]]; then
  timestamp=(--timestamp=none)
fi

codesign --force --options runtime "${timestamp[@]}" --sign "$identity" src-tauri/resources/libpdfium.dylib
payload=src-tauri/resources/chatgpt-sidecar
if [[ "$identity" == '-' ]]; then
  # Ad hoc signatures have no Team ID for macOS library validation to match.
  codesign --force "${timestamp[@]}" --sign "$identity" "$payload/node"
else
  codesign --force --options runtime "${timestamp[@]}" --sign "$identity" \
    --entitlements scripts/chatgpt-node-entitlements.plist "$payload/node"
fi
while IFS= read -r -d '' addon; do
  codesign --force --options runtime "${timestamp[@]}" --sign "$identity" "$addon"
done < <(find "$payload/node_modules" -name '*.node' -print0)
