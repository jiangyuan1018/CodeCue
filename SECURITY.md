# 安全与隐私 · Security

## 私下报告

如果发现未经授权的命令执行、越权写入、凭据泄露或其他安全问题，请使用 [GitHub 私密漏洞报告](https://github.com/jiangyuan1018/CodeCue/security/advisories/new)。请给出版本、复现步骤、影响范围和脱敏后的最小示例。不要在公开 Issue、截图或日志中粘贴密钥、真实对话和私有代码。

## 使用前请了解

- **编程工具**　CodeCue 用你的本机身份启动 CLI。CLI 可以按自身配置读取文件、执行命令或访问远程模型。面板能展示 CLI 发来的审批请求，已被 CLI 允许的动作可能直接执行。请只打开可信项目。
- **工作目录**　单人任务可以直接修改原项目。并行分工创建独立副本，这些目录不能限制进程访问其他路径。副本可能包含未提交代码或无法识别的私密文件。请先检查项目内容与各工具的授权范围。
- **本地记录**　默认数据目录 `~/Library/Application Support/CodeCue` 包含对话、任务、模型列表缓存、项目路径和副本。分享前请勿整体打包此目录。删除前请先确认没有需要保留的未应用改动。CLI 还可能维护自己的历史。
- **语音**　系统听写可能使用 Apple 在线识别。选择云端语音并开麦后，音频、成员名称、可用 CLI 和相关工具结果会发送给所选服务。主动查询账号、额度或模型时，结果可能包含相应的摘要。语音服务的 API Key 保存在 macOS 钥匙串。
- **说话人比对**　云端模式的“优先听我”默认使用开麦后的首段清晰语音作为参考。声音特征只保留在本机内存里，重新识别或结束通话后丢弃。开场语音和通过过滤的片段仍会发给服务商。过滤可能误放行旁人或重叠语音，不能用来验证身份或保护机密谈话。
- **共享画面**　使用 MiniCPM 共享时，所选屏幕或窗口中可见的内容会随音频发送给服务商。请先隐藏通知、凭据和私人内容。关闭共享也会结束本次语音。CodeCue 不把原始录音或共享画面存入本地任务历史。

## Reporting in English

Use [GitHub private vulnerability reporting](https://github.com/jiangyuan1018/CodeCue/security/advisories/new) for security issues. Include the affected version, impact and a minimal reproduction with redacted data. Keep credentials, real conversations, private code and personal file paths out of public issues.

Open trusted folders only. Agents run under your account and may contact their own model services. Direct tasks can change the original folder. Parallel copies separate file changes but do not sandbox CLI processes. Local task records and copies may include sensitive code, including uncommitted files.

macOS dictation may use Apple services. Cloud voice sessions transmit audio and relevant team or task information to the selected provider. Explicit account queries can include usage summaries. Sharing a screen or window with MiniCPM transmits visible content. Check for notifications and secrets first. Voice service credentials are stored in macOS Keychain.

Cloud sessions default to on-device speaker matching. Resetting the speaker or ending the call discards the in-memory reference. The first utterance and accepted audio still go to the provider. Background speech can pass through. Do not rely on this filter for authentication or confidentiality.
