import SwiftUI

struct Preferences: View {
    @ObservedObject var m: Model
    @State private var drafts: [VoiceMode: String] = [:]
    @State private var message = ""
    @State private var stored = false
    @AppStorage("speakerFocus") private var speakerFocus = true

    private var account: VoiceKey { VoiceKey(mode: m.mode) }

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(spacing: 9) {
                Image(nsImage: cueMark()).accessibilityHidden(true)
                Text("CodeCue 偏好设置").font(.system(size: 18, weight: .semibold))
                Spacer()
                Button(action: save) {
                    Text("完成").fontWeight(.medium).foregroundStyle(.white)
                        .padding(.horizontal, 17).frame(height: 31)
                        .background(Color.ink, in: RoundedRectangle(cornerRadius: 7))
                }
                .buttonStyle(.plain).keyboardShortcut(.defaultAction)
            }
            voiceSettings
            programs
            VStack(alignment: .leading, spacing: 7) {
                Text("⌘O  选择项目     ⌘N  新建任务     ⌘K  搜索任务     ⇧⌘M  开关语音")
                    .fontWeight(.medium)
                Text("说「查进度」听取状态。「别说了」停止播报，「取消任务」中断执行。")
                    .foregroundStyle(Color.quiet)
            }.font(.system(size: 12))
            HStack {
                Button {
                    let folder = FileManager.default.homeDirectoryForCurrentUser
                        .appendingPathComponent("Library/Application Support/CodeCue")
                    NSWorkspace.shared.open(folder)
                } label: {
                    Label("查看本地记录", systemImage: "folder")
                }.buttonStyle(InlineAction())
                Spacer()
                Text("CodeCue  0.7.3").font(.system(size: 12)).foregroundStyle(Color.quiet)
            }
        }
        .padding(24).frame(width: 580).background(Color.white)
        .foregroundStyle(Color.ink).tint(Color.ink)
        .onAppear { stored = m.cloud && account.exists() }
    }

    private var voiceSettings: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack {
                Text("语音模式").fontWeight(.semibold)
                Spacer()
                Text("切换模式会结束收听，编程任务继续运行。")
                    .font(.system(size: 11)).foregroundStyle(Color.quiet)
            }
            HStack(spacing: 3) {
                ForEach(VoiceMode.allCases) { mode in
                    let active = m.mode == mode
                    Button { select(mode) } label: {
                        HStack(spacing: 6) {
                            Image(systemName: mode == .system ? "mic" : "waveform")
                            Text(mode.title)
                        }
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(active ? Color.ink : Color.quiet)
                        .frame(maxWidth: .infinity).frame(height: 30)
                        .background {
                            if active {
                                RoundedRectangle(cornerRadius: 7).fill(.white)
                                    .shadow(color: .black.opacity(0.10), radius: 1.5, y: 1)
                            }
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).accessibilityAddTraits(active ? .isSelected : [])
                }
            }
            .padding(4).background(Color(0xf2f3ef), in: RoundedRectangle(cornerRadius: 9))
            .accessibilityElement(children: .contain).accessibilityLabel("语音模式")
            Text(m.mode.hint).font(.system(size: 12)).lineSpacing(3)
                .foregroundStyle(Color.quiet).fixedSize(horizontal: false, vertical: true)
            if let url = m.mode.console {
                HStack(spacing: 10) {
                    SecureField(stored ? "已存入钥匙串，输入新密钥可替换" :
                                (m.mode == .minicpm ? "面壁开放平台 API Key" : "火山引擎语音 API Key"),
                                text: draft(for: m.mode))
                        .id(m.mode).textFieldStyle(.plain).padding(.horizontal, 10).frame(height: 30)
                        .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Color.rule).allowsHitTesting(false))
                    Link("获取密钥", destination: url).font(.system(size: 12, weight: .medium))
                    if stored {
                        Button("清除", action: clearKey).buttonStyle(InlineAction(tone: .danger))
                    }
                }
                if !message.isEmpty { Text(message).font(.caption).foregroundStyle(Color.quiet) }
                HStack(spacing: 12) {
                    Toggle("优先听我", isOn: $speakerFocus)
                        .toggleStyle(.switch).controlSize(.small).fixedSize()
                    Text(speakerFocus
                         ? "开麦后先说一句完整的话。声音特征仅在本机保留到挂断。"
                         : "允许多人直接插话，仍会过滤敲击等杂音。")
                        .foregroundStyle(Color.quiet).fixedSize(horizontal: false, vertical: true)
                    if m.voice.listening { Text("下次开麦生效").foregroundStyle(Color.quiet).fixedSize() }
                }.font(.system(size: 12))
            }
        }
    }

    private var programs: some View {
        VStack(alignment: .leading, spacing: 9) {
            Text("本机程序").fontWeight(.semibold)
            ScrollView {
              VStack(spacing: 0) {
                ForEach(m.programs) { agent in
                    let info = m.agents[agent.id]
                    if agent.id != m.programs.first?.id { Color.rule.frame(height: 1) }
                    HStack(spacing: 12) {
                        Badge(agent: agent)
                        VStack(alignment: .leading, spacing: 3) {
                            HStack {
                                Text(agent.title).fontWeight(.medium)
                                Spacer()
                                Text(info?.version ?? "").foregroundStyle(Color.quiet)
                                    .font(.system(size: 11, design: .monospaced))
                            }
                            Text(info?.path == "" ? "未找到程序" : info?.path ?? "正在检查")
                                .font(.system(size: 11, design: .monospaced))
                                .foregroundStyle(info?.path == "" ? Color.danger : Color.quiet)
                                .lineLimit(1).truncationMode(.middle).textSelection(.enabled)
                                .help(info?.path ?? "")
                        }
                    }
                    .padding(.horizontal, 14).frame(height: 51)
                }
              }
            }
            .frame(height:172)
            .overlay(RoundedRectangle(cornerRadius: 11).strokeBorder(Color.rule).allowsHitTesting(false))
        }
    }

    private func draft(for mode: VoiceMode) -> Binding<String> {
        Binding(get: { drafts[mode] ?? "" }, set: { drafts[mode] = $0 })
    }

    private func select(_ mode: VoiceMode) {
        guard mode != m.mode else { return }
        message = ""
        m.changeMode(mode)
        stored = m.cloud && account.exists()
    }

    private func clearKey() {
        guard account.clear() else {
            message = "清除失败，请检查钥匙串访问权限。"
            return
        }
        m.stopVoice()
        stored = false
        drafts[m.mode] = nil
        message = "已清除 " + m.mode.title + " 的密钥"
    }

    private func save() {
        for mode in VoiceMode.allCases where mode != .system {
            let value = (drafts[mode] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if value.isEmpty { continue }
            guard VoiceKey(mode: mode).put(value) else {
                select(mode)
                message = mode.title + " 密钥保存失败，请检查钥匙串访问权限。"
                return
            }
            if mode == m.mode { m.stopVoice() }
            drafts[mode] = nil
        }
        m.settings = false
    }
}
