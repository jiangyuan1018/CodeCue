#!/bin/bash
# No input device or cloud credentials. say renders directly to temporary files.
set -euo pipefail
cd "$(dirname "$0")/.."
temp="$(mktemp -d -t codecue-speech)"
trap 'rm -rf "$temp"' EXIT
mkdir -p .build/modules
swift_flags=(-module-cache-path .build/modules -swift-version 5 Sources/Voice.swift Sources/SpeechGate.swift)
xcrun swiftc "${swift_flags[@]}" tests/MicFramesTests.swift -o .build/MicFramesTests
.build/MicFramesTests

models="${CODECUE_TEST_MODELS:-}"
if [ -z "$models" ]; then
  xcrun swift -module-cache-path .build/modules scripts/voice-models.swift
  models=.build/VoiceModels
fi
xcrun swiftc "${swift_flags[@]}" tests/VoiceInputTests.swift -o .build/VoiceInputTests
render_voice() {
  /usr/bin/say -v "$1" -r "${4:-190}" --file-format=WAVE --data-format=LEI16@16000 -o "$temp/$2.wav" "$3"
}
# Voice names in parentheses are localized by macOS.
voices="$(/usr/bin/say -v '?')"
guest="$(printf '%s\n' "$voices" | awk '/^Eddy .*zh_CN/ && !seen++ {sub(/ +zh_CN.*/, ""); print}')"
short=()
if [[ -n "$guest" && "$voices" == *Tingting* ]]; then
  render_voice Tingting first '帮我总结一下这个项目的主要功能，顺便查查有什么明显的错误。'
  render_voice Tingting owner '等一下'
  render_voice "$guest" guest '今天我们就来看看这款软件的几个功能，接下来是第一个例子。'
  render_voice Tingting stop '停'
  render_voice Tingting intro '我们在做一个小测试，这个项目叫白鲸，暂时别派任务。' 188
  render_voice Tingting mixed '现在给科德克斯下个任务。只回复两个英文字母，O K，不要使用任何工具。' 188
  render_voice Tingting restricted '现在给克劳德派个任务。只读当前目录唯一的文本文件，原样回复文件内容，不要修改。' 188
  short=("$temp/stop.wav" "$temp/intro.wav" "$temp/mixed.wav" "$temp/restricted.wav")
else
  render_voice Samantha first 'Check the project for obvious issues and tell me what you found.'
  render_voice Samantha owner 'Wait a second.'
  render_voice Daniel guest 'Today we will take a look at a few of the new features in this app.'
fi
.build/VoiceInputTests "$models" "$temp/first.wav" "$temp/owner.wav" "$temp/guest.wav" ${short[@]+"${short[@]}"}
