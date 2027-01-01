#!/bin/bash
# Opt-in. A fresh CodeCue state and an empty directory, using the installed CLI.
set -euo pipefail
cd "$(dirname "$0")/.."
temp="$(mktemp -d -t codecue-picker)"
trap 'rm -rf "$temp"' EXIT
temp="$(cd "$temp" && pwd -P)"
contents="$temp/PickerTest.app/Contents"
mkdir -p .build/modules "$contents/MacOS" "$contents/Resources/Runtime" "$temp/project" "$temp/data"
node scripts/board.mjs "$contents/Resources/Workspace.html"
ln -s "$PWD/engine" "$contents/Resources/Runtime/engine"
xcrun swiftc -swift-version 5 -target "$(uname -m)-apple-macosx14.0" \
  -module-cache-path "$PWD/.build/modules" \
  Sources/{BoardView,Model,Style,Preferences,Views,ScreenShare,SpeechGate,Voice,VoiceMode}.swift \
  tests/PickerLive.swift -o "$contents/MacOS/PickerTest"
export CODECUE_HOME="$temp/data"
run_picker_test() {
  "$contents/MacOS/PickerTest" --preview --preview-project "$temp/project" "$@"
}
if [[ "${1:-}" == "--latency" ]]; then
  run_picker_test --latency --cold
  run_picker_test --latency
else
  run_picker_test
fi
