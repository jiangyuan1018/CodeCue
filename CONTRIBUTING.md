# 参与 CodeCue 开发

可以用中文或英文提交 Issue 和 Pull Request。欢迎修复日常使用中遇到的问题，尤其是 CLI 版本差异、插话目标错误、权限提示和语音体验。涉及敏感数据或未经授权执行的问题，请按[安全说明](SECURITY.md)私下报告。

## 从源码运行

在 macOS 14 或更高版本上安装 Xcode Command Line Tools 和 Node.js 24。进入项目根目录后执行以下命令。

```bash
npm ci --omit=optional --ignore-scripts
npm run build
npm start
```

`npm start` 只在依赖或应用缺失时安装或构建。修改源码后，退出当前应用，重新执行 `npm run build` 再启动。构建会生成图标、合并 WebKit 页面、编译 Swift、复制运行依赖并进行本地签名。不要把生成的应用包提交到仓库。

- [Sources/](Sources/) 负责 macOS 窗口、语音、屏幕选择和钥匙串。
- [Web/](Web/) 负责工作台、对话、分工和模型面板。修改这里的源文件，构建时由 [scripts/board.mjs](scripts/board.mjs) 合成页面。
- [engine/](engine/) 负责本地调度、ACP 会话和可选的云端语音。参见[工作原理](docs/design.md)。
- [tests/](tests/) 区分不依赖登录的测试与需要本机账号的实测。

## 常规检查

以下检查无需编程助手账号、语音密钥、麦克风或屏幕权限。GitHub Actions 也会在 macOS 上执行这些检查。

首次构建或运行音频测试时，[构建脚本](scripts/voice-models.swift)会从 Hugging Face 下载约 13 MB 的 Core ML 模型和许可证。脚本锁定版本并校验 SHA-256，缓存到 `.build/VoiceSources/`。离线构建可从已完成下载的检出目录复制这份缓存。应用包内的 `Contents/Resources/VoiceModels/` 包含编译好的模型和[第三方许可说明](docs/voice-models.txt)。运行时不再下载。

```bash
npm test
npm run test:settings
npm run test:mic
npm run build
```

`npm test` 运行 `tests/*.test.mjs`，覆盖中文指令、会话、分工、工作区、账号、模型和语音协议。Swift 测试检查偏好迁移、钥匙串标识和多通道音频转换。`npm run test:mic` 用系统 `say` 向临时文件合成两种声音，经过本机的语音过滤器检查插话、停顿后换人、挂断清理和多人模式。安装了对应中文音色时还检查中英混说和只读指令的完整性。测试结束后删除音频。这些检查无法衡量房间混响和真实的外放串音。

## 按需使用真实 CLI

以下检查会调用本机账号或 CLI，可能创建本地会话、查询服务商或载入 CLI 配置。默认 CI 不运行这些命令。请先确认允许在该环境使用自己的账号。

| 命令 | 检查内容 |
| --- | --- |
| `npm run test:picker` | 用已登录的 Codex 和一个空会话检查真实 WebKit 模型菜单，需要至少两个模型和可调的推理档位 |
| `npm run test:picker-speed` | 用已登录的 Codex 和 Claude Code 测量初次加载、重开和快速切换 |
| `node tests/p0.live.mjs codex --reopen` | 检查指定 CLI 的账号、模型和会话参数，可换成已安装的 CLI 标识 |

**以下检查会发送真实模型指令，可能产生费用。** 仅在确有需要时单独执行。`tests/p0.live.mjs` 加 `--turns` 会向选中的 CLI 发送短指令。`tests/instances.live.mjs` 使用两个 Codex 会话。`tests/team.live.mjs` 验证多成员并行。`tests/desk.live.mjs`、`tests/steering.live.mjs` 和 `tests/backend.live.mjs` 检查编辑、插话、取消和恢复。执行前请先阅读相应文件。

`node tests/directions.live.mjs` 在临时空目录调用本机 Codex 和 Claude Code，检查问进度、收件人冲突、撤单、排队记录和连续改口。测试核对 CLI 返回的随机口令，清理临时项目。它会直接调用本地指令处理逻辑，不开麦，也不消耗语音服务额度。

## 提交改动

请说明要解决的具体场景、复现方法、实际跑过的测试和仍未验证的部分。调度或解析行为变化请附上回归测试。界面变化可以附上空白项目的截图。不要附带真实用户目录、账号、密钥、额度、对话或私有项目文件。

## Contributing in English

Issues and pull requests in English are welcome. Use macOS 14+, Xcode Command Line Tools and Node.js 24. Follow the build and test commands above. The default checks require no service accounts. The optional picker checks and `*.live.mjs` files use local CLIs and may contact providers. Some send real prompts and incur charges.

Describe the issue, what changed and what you tested. Include a regression test for behavior changes. Use an empty project for screenshots and remove all private information. Report security issues [privately](SECURITY.md).
