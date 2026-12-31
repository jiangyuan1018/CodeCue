#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
[ -d node_modules/acpx ] || npm ci --omit=optional --ignore-scripts --no-audit --no-fund
[ -x CodeCue.app/Contents/MacOS/CodeCue ] || bash scripts/build.sh
open CodeCue.app
