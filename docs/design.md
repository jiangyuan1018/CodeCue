# CodeCue 的工作原理

[首页](../README.md) · [使用指南](guide.zh-CN.md) · [开发和测试](../CONTRIBUTING.md)

CodeCue 是一个 macOS 应用。窗口、音频和系统授权由 Swift 处理。Node.js 子进程维护各个项目的成员、会话、队列和工作区。每个编程助手仍由本机安装的 CLI 执行。

```text
SwiftUI / AppKit                    WKWebView
窗口、麦克风、钥匙串、画面选择  ←→  任务面板、模型选择、差异确认
                ↕ 标准输入输出，每行一个 JSON 对象
             Node.js
                ├── Desk / Board  →  会话、队列、项目副本
                ├── Backend       →  acpx / ACP  →  本机 CLI
                ├── Accounts      →  CLI 状态和服务商用量接口
                └── VoiceRouter   →  可选的豆包或 MiniCPM 实时语音
```

## 一句话如何变成三份任务

1. [Web 界面](../Web/app.js)把输入交给 [Swift 桥接层](../Sources/BoardView.swift)。[本地服务入口](../engine/main.mjs)接收指令和音频事件。打字和系统听写可以直接走本机解析；云端语音通过[工具调用](../engine/voice-tools.mjs)提交请求。
2. [Desk](../engine/desk.mjs)结合当前项目、成员和别名识别目标。[分工解析器](../engine/assignment.mjs)提取点名的任务和共同要求。出现多个收件人但规则无法可靠拆分时，由用户补充草稿。
3. 在分工面板点确认后，[Board](../engine/board.mjs)复核当前项目、成员、CLI 路径和设置，检查可获取的登录信息。接着[工作区模块](../engine/workspaces.mjs)用同一个起点为各成员建立独立副本。每位成员只收到自己的任务、职责和共同约束。
4. [Backend](../engine/backend.mjs)通过 [acpx](https://github.com/openclaw/acpx) 启动 ACP 会话。Codex 和 Claude Code 经本地适配器连接已安装的程序，其他启动参数也在此定义。文本、工具调用、权限请求和结束事件返回对应成员的面板。

## 会话和插话

成员 ID 和 CLI 类型分开保存。两个 Codex 成员可以共享账号查询结果，同时分别保留任务历史和模型选择。项目目录、分工和成员共同确定目标。CLI 能否恢复原生上下文取决于具体后端，历史文字仍可用于引用。

直接在原项目中发给不同成员的任务按目录排队。并行分工各自使用独立目录。运行中追加要求时，只有明确声明支持 `steer` 的会话才能在同一轮接收补充。其他情况可以排到下一轮，或等待中断确认后发送新内容。停止语音播放和取消编程任务是两个独立操作。

[账号读取](../engine/accounts.mjs)、[模型目录](../engine/catalogs.mjs)和[会话参数](../engine/session-options.mjs)分别处理。预选可以先显示，实际发送前由后端复核。查不到额度的工具只展示可核实的信息。

## 修改如何回到原项目

快照从当前工作目录读取普通文件，包含部分尚未提交的内容，也会跳过依赖目录、符号链接、常见凭据文件等。每份副本都有自己的 Git 基线。查看改动时生成差异，应用前重新检查已审阅的内容及目标文件。如果原文件已有其他修改，保留副本供手工处理。

副本之间不实时同步，文件过滤也不能识别所有机密。只应选择可信目录，并检查各个 CLI 的实际权限和配置。

## 本机数据

默认目录为 `~/Library/Application Support/CodeCue`。开发时可通过 `CODECUE_HOME` 指定隔离的引擎数据目录。这个变量不改变系统钥匙串、macOS 偏好设置或第三方 CLI 自身的账号和历史目录。

| 数据 | 用途 |
| --- | --- |
| `teams.json` | 按项目保存成员、名称和职责 |
| `tasks.json` 和 acpx 会话文件 | 任务状态、消息、执行记录和会话恢复 |
| `model-lists.json` | 过滤后的选项、项目和 CLI 路径，用于快速打开模型列表 |
| `workspaces/` | 独立副本、基线与尚未应用的修改 |

[语音路由](../engine/voice-router.mjs)只在选择相应服务并开麦时连接云端。语音 API Key 由 [macOS 钥匙串](../Sources/VoiceMode.swift)保存。详见[数据处理和报告问题](../SECURITY.md)。
