#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
bundle="${CODECUE_BUNDLE_PATH:-$PWD/CodeCue.app}"
app="$bundle/Contents"
mkdir -p "$app/MacOS" "$app/Resources" .build/modules .build/CodeCue.iconset
export CLANG_MODULE_CACHE_PATH="$PWD/.build/modules"
plutil -lint Info.plist
cp Info.plist "$app/"
node --check Web/app.js
node --check Web/controls.js
node --check Web/picker.js
node scripts/board.mjs "$app/Resources/Workspace.html"
xcrun swift -module-cache-path "$PWD/.build/modules" scripts/voice-models.swift
rsync -a --delete .build/VoiceModels/ "$app/Resources/VoiceModels/"
# The service must be able to boot before a user grants access to a project.
# Keep only app-owned code here, never the user's projects or CLI credentials.
runtime="$app/Resources/Runtime"
mkdir -p "$runtime/engine" "$runtime/node_modules"
cp package.json "$runtime/"
rsync -a --delete --include='*.mjs' --exclude='*' engine/ "$runtime/engine/"
rsync -a --delete --exclude='.DS_Store' --exclude='.npmrc' --exclude='.env*' \
  --exclude='.package-lock.json' --exclude='*.map' --exclude='*.d.ts' --exclude='*.d.cts' \
  --exclude='*.d.mts' --exclude='*.exe' node_modules/ "$runtime/node_modules/"
test -x "$runtime/node_modules/.bin/claude-agent-acp"
test -x "$runtime/node_modules/.bin/codex-acp"
xcrun swift scripts/icon.swift .build/CodeCue.iconset
iconutil -c icns .build/CodeCue.iconset -o "$app/Resources/CodeCue.icns"
xcrun swiftc -module-name CodeCue -swift-version 5 -target "$(uname -m)-apple-macosx14.0" \
  -module-cache-path "$PWD/.build/modules" Sources/*.swift -o "$app/MacOS/CodeCue"
codesign --force --sign - --timestamp=none "$bundle"
codesign --verify --strict "$bundle"
echo 'CodeCue.app 已就绪'
