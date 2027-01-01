<p align="center">
  <img src="docs/images/codecue.png" width="96" alt="CodeCue">
</p>

<h1 align="center">CodeCue</h1>

<p align="center">
  <strong>Run coding agents side by side. Steer one while the others keep working.</strong>
</p>

<p align="center">
  <a href="README.md">简体中文</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="CONTRIBUTING.md">Contribute</a> ·
  <a href="SECURITY.md">Security</a> ·
  <a href="LICENSE">MIT</a>
</p>

CodeCue is a macOS app for the coding CLIs you already use. Give Codex a bug fix, ask Claude Code for regression tests and have Kimi investigate the cause. Review each assignment before it starts, follow the tool calls in parallel and send a follow-up to just one agent.

**The interface and voice commands are currently in Simplified Chinese.** You can type English tasks for individual agents or use the manual assignment form. You can also run several named sessions of the same CLI.

![CodeCue turning one Chinese instruction into three editable assignments and selecting a reasoning level before dispatch](docs/images/assignment.gif)

## Quick start

You need macOS 14+, Xcode Command Line Tools and Node.js 22.13 or later. We test with Node.js 24. Install and sign in to at least one supported CLI in your terminal.

```bash
git clone https://github.com/jiangyuan1018/CodeCue.git
cd CodeCue
npm start
```

On first launch, the script installs the locked dependencies, downloads and verifies about 13 MB of [local speech models](docs/voice-models.txt) from Hugging Face, then builds and opens a locally signed `CodeCue.app`. Keep Node.js and the CLIs installed. Text input works without a microphone or voice service key.

1. Press **⌘O** to open a trusted folder. Use **管理团队** (Manage team) to add or rename agents.
2. For a single agent, select the recipient and send a prompt. **A direct session can change files in your project.**
3. For parallel work, choose **一句话分工 → 手动分配** (Assign → Manual), fill in one task per agent and select **确认分派** (Confirm). Leave a row empty to skip it. The agents use your own accounts and may incur charges.
4. Use **插话** (Follow up) on one agent's panel. If the session cannot accept a message mid-turn, queue it or interrupt and continue. Review **改动** (Changes) before applying files to the original project.

Each parallel task gets a separate copy of the same starting snapshot. Agents do not see each other's edits in flight. For a review of a completed change, apply it first, then start a new review. Workspace copies isolate edits. A CLI can still run commands with its configured permissions.

## Integrations

The app has launchers for Codex CLI, Claude Code, Kimi Code, Doubao CLI, DeepSeek Harness, TRAE CLI, Cursor Agent, Gemini CLI and OpenCode. Support for sign-in checks, usage windows, model selection, reasoning effort and mid-turn steering varies by CLI version, session and account.

<p align="center">
  <img src="docs/images/model-picker.gif" width="343" alt="Model and reasoning controls for a Codex session">
</p>

## Voice and privacy

- Start with text or macOS dictation. Dictation can use Apple's online recognition and may treat speech as an instruction.
- Doubao Realtime and MiniCPM are optional cloud voice providers. They receive audio and relevant team or task information. MiniCPM can receive the contents of a window or screen you explicitly share. Voice keys are stored in macOS Keychain.
- **优先听我** (Prefer my voice) is on by default for both cloud providers. Speak a full sentence first, then interrupt naturally. Speaker matching runs locally and forgets the reference when the call ends. Similar voices and overlapping speech can still get through.
- Session records and workspace copies live under `~/Library/Application Support/CodeCue` by default. CLIs use their own accounts, configuration and model services. Only open projects you trust.

See the [detailed Chinese guide](docs/guide.zh-CN.md), [architecture notes](docs/design.md), [contribution guide](CONTRIBUTING.md) and [security policy](SECURITY.md). CodeCue is available under the [MIT License](LICENSE).
