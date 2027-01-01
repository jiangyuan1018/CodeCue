<p align="center">
  <img src="docs/images/codecue.png" width="96" alt="CodeCue">
</p>

<h1 align="center">CodeCue</h1>

<p align="center">
  <strong>一句话给多个编程助手分工，随时单独插话。</strong><br>
  Run and steer coding agents side by side on your Mac.
</p>

<p align="center">
  <a href="README.en.md">English</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="docs/guide.zh-CN.md">使用指南</a> ·
  <a href="docs/design.md">工作原理</a> ·
  <a href="CONTRIBUTING.md">参与开发</a>
</p>

<p align="center">
  <a href="https://github.com/jiangyuan1018/CodeCue/actions/workflows/ci.yml"><img src="https://github.com/jiangyuan1018/CodeCue/actions/workflows/ci.yml/badge.svg?branch=main" alt="macOS 构建与测试"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-242724" alt="MIT"></a>
</p>

CodeCue 把你在终端里用的 Codex、Claude Code、Kimi Code 等编程助手放进一个 macOS 窗口。用语音或文字点名分工，边看进度边给某一位补充要求。只装了一个 CLI 也可以开多个会话。

> 让 Kimi 排查登录超时，Codex 修复令牌刷新，Claude 补回归测试。共同要求，先别提交。

![从输入一句话，到核对三个独立任务和选择 Codex 推理强度的实际界面](docs/images/assignment.gif)

上图录到确认前为止。你可以改写每份任务、选择模型，或留空让某位成员跳过这一轮。

## 快速开始

需要 macOS 14 或更高版本、Xcode Command Line Tools、Node.js 22.13+（推荐 24）。先在终端装好并登录至少一个支持的编程 CLI。第一次使用可以全程打字。

```bash
git clone https://github.com/jiangyuan1018/CodeCue.git
cd CodeCue
npm start
```

首次启动会按锁文件安装依赖，从 Hugging Face 下载并校验约 13 MB 的[本地语音过滤模型](docs/voice-models.txt)，在项目目录编译并打开 `CodeCue.app`。以后可以直接双击。应用运行时仍需要本机的 Node.js 和 CLI。

1. 按 **⌘O** 打开一个信任的项目，在 **管理团队** 添加成员。同一个 CLI 可以取两个名字，比如「前端」和「后端」。
2. 点 **一句话分工**，输入「前端检查登录页，后端检查刷新接口。共同要求，只读，不改文件。」核对后点 **确认分派**。这一步会调用各自的模型，可能消耗额度。
3. 在 **并排** 视图查看各自的工具调用和回复。点「后端」栏的 **插话**，补一句「也检查并发请求」，前端任务继续运行。
4. 如果有修改，点 **改动** 查看差异，再决定是否 **应用到原项目**。

只有一个成员时，选中它就能直接发送任务。**原项目会话可能直接改文件**。多人分工会为每位成员建立同一起点的独立副本，各自看不到其他成员后续的修改。副本用于隔离改动，CLI 仍有自身的命令权限。

## 你可以控制什么

| 场景 | 在 CodeCue 里怎么做 |
| --- | --- |
| 只装了 Codex | 说「帮我开两个 Codex，一个叫前端负责首页，一个叫后端负责接口」。 |
| 中途想改方向 | 点名插话。支持同轮追加的会话可以直接接收，其他会话可选排队或中断后补充。 |
| 想确认谁还有额度 | 打开 **账号与额度**。登录、剩余比例和重置时间按各 CLI 能提供的数据分别显示。 |
| 同一工具想用不同模型 | 点成员旁的模型名，分别选择模型和推理强度。支持的选项取决于该 CLI 和当前会话。 |
| 要让另一位复查修改 | 审核并应用第一位的改动，再从更新后的项目发起复查。不会自动合并两份修改。 |

<p align="center">
  <img src="docs/images/model-picker.gif" width="343" alt="Codex 模型与推理强度浮窗">
</p>

**可接入的 CLI** 包括 Codex CLI、Claude Code、Kimi Code、豆包 CLI、DeepSeek Harness、TRAE CLI、Cursor Agent、Gemini CLI 和 OpenCode。各工具的 ACP 支持、登录查询、额度和模型控制能力不同，详见[接入说明](docs/guide.zh-CN.md#如何确认账号和模型)。

## 语音和数据

- **系统听写** 默认使用中文，不需要额外的语音密钥。部分设备会使用 Apple 在线识别。开麦时普通话语也可能被当作任务。
- **豆包实时 / MiniCPM** 可选，用自己的 API Key 进行实时语音对话。音频和必要的任务上下文会发给所选服务。只有主动开启 MiniCPM 画面共享，才会发送所选窗口或屏幕。
- **优先听我** 在两种云端模式下默认开启。开麦后先说一句完整的话，之后直接开口就能插话。Mac 在本次通话中比对说话人的声音，尽量减少旁人和视频声造成的误打断。
- **本机记录** 包括会话、任务和独立副本，默认放在 `~/Library/Application Support/CodeCue`。语音密钥存入 macOS 钥匙串。各编程 CLI 按自身配置访问模型服务。

[语音设置与排错](docs/guide.zh-CN.md#选择语音服务) · [安全与隐私](SECURITY.md) · [测试与贡献](CONTRIBUTING.md) · [MIT 许可证](LICENSE)
