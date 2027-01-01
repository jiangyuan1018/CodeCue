import AppKit
import SwiftUI
import Combine
import AVFoundation
import Darwin

struct CLIProgram: Identifiable {
    let id: String
    let title: String
}

struct Packet {
    let raw:[String:Any]
    var type:String { raw["type"] as? String ?? "" }
    var text:String? { raw["text"] as? String }
    var agent:String? { raw["agent"] as? String }
    var path:String? { raw["path"] as? String }
    var version:String? { raw["version"] as? String }
    var cwd:String? { raw["cwd"] as? String }
    var voiceId:String? { raw["voiceId"] as? String }
    var status:String? { raw["status"] as? String }
}
final class Bridge {
    let child = Process(), input = Pipe(), output = Pipe()
    let writer = DispatchQueue(label:"app.codecue.write")
    private var pending = Data()

    static var search: [String] {
        let home = FileManager.default.homeDirectoryForCurrentUser
        let nvm = home.appendingPathComponent(".nvm/versions/node")
        let versions = (try? FileManager.default.contentsOfDirectory(atPath:nvm.path)) ?? []
        let bins = versions.sorted { $0.compare($1,options:.numeric) == .orderedDescending }
            .map{ nvm.appendingPathComponent($0 + "/bin").path }
        let current = (ProcessInfo.processInfo.environment["PATH"] ?? "").components(separatedBy:":")
            .filter { $0.hasPrefix("/") && !$0.contains("node_modules/") }
        return [home.path+"/.local/bin"] + bins + current + ["/usr/local/bin","/opt/homebrew/bin","/usr/bin","/bin"]
    }
    func open(_ receive: @escaping @MainActor (Packet) -> Void) throws {
        let dirs = Self.search
        guard let dir = dirs.first(where:{FileManager.default.isExecutableFile(atPath:$0+"/node")}) else {
            throw NSError(domain:"CodeCue",code:1,userInfo:[NSLocalizedDescriptionKey:"未找到 Node.js，请安装 Node 24。"])
        }
        child.executableURL = URL(fileURLWithPath:dir+"/node")
        guard let main = Bundle.main.url(forResource: "main", withExtension: "mjs", subdirectory: "Runtime/engine") else {
            throw NSError(domain:"CodeCue",code:2,userInfo:[NSLocalizedDescriptionKey:"应用缺少本地服务，请重新构建 CodeCue。"])
        }
        child.arguments = [main.path]
        child.currentDirectoryURL = FileManager.default.temporaryDirectory
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = dirs.joined(separator:":")
        child.environment = env
        child.standardInput = input
        child.standardOutput = output
        child.standardError = FileHandle.standardError
        output.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            guard let self, !data.isEmpty else { handle.readabilityHandler = nil; return }
            pending.append(data)
            while let end = pending.firstIndex(of:10) {
                let line = pending.prefix(upTo:end)
                pending.removeSubrange(...end)
                if let raw = try? JSONSerialization.jsonObject(with:line) as? [String:Any] {
                    let event = Packet(raw:raw)
                    DispatchQueue.main.async { receive(event) }
                }
            }
        }
        child.terminationHandler = { _ in
            DispatchQueue.main.async { receive(Packet(raw:["type":"exit"])) }
        }
        try child.run()
    }
    func post(_ message:[String:Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject:message) else {return}
        writer.async { [input] in try? input.fileHandleForWriting.write(contentsOf:data + Data([10])) }
    }
}

@MainActor final class Model: ObservableObject {
    let voice = Voice()
    let link = Bridge()
    let defaults = UserDefaults.standard
    @Published var cwd = ""
    @Published var agent = ""
    @Published var team = [[String:String]]()
    @Published var archived = [[String:String]]()
    @Published var programs = [CLIProgram]()
    @Published var projects:[String] = []
    @Published var rooms:[[String]:[String:Any]] = [:]
    @Published var group = ""
    @Published var branch = ""
    @Published var preparing = false
    @Published var proposal:[String:Any] = [:]
    @Published var panel:[String:Any] = [:]
    private let preview = CommandLine.arguments.contains("--preview")
    @Published var agents:[String:Packet] = [:]
    @Published var accounts:[String:[String:Any]] = [:]
    @Published var ready = false
    @Published private var restoringProject:String?
    @Published var settings = false {
        didSet { if settings {stopSharing()} }
    }
    @Published var connecting = false
    @Published private(set) var mode = VoiceMode.system
    var cloud:Bool { mode != .system }
    private var voiceId:String?
    private var confirmedSeconds = 0
    private let screen = ScreenShare()
    private enum ShareStage:String {case off, choosing, connecting, sharing}
    @Published private var shareStage = ShareStage.off
    private var framesSent = 0, framesConfirmed = 0
    @Published var autoSpeak = true
    @Published var caption = ""
    @Published var problem = ""
    var closing = false
    var busy:Bool {
        preparing || rooms.values.contains { ["running","waiting","cancelling","opening","permission"].contains($0["phase"] as? String ?? "") }
    }
    private var tokens = Set<AnyCancellable>()

    init() {
        projects = defaults.stringArray(forKey:"projects") ?? []
        agent = defaults.string(forKey:"agent") ?? ""
        autoSpeak = defaults.object(forKey:"speak") as? Bool ?? true
        mode = VoiceMode.saved(in:defaults)
        voice.onStart = { [weak self] in
            guard let self else {return}
            if self.cloud { self.sendVoice("speechStart") }
            else { self.send("speechStart") }
        }
        voice.onAudio = { [weak self] data in self?.sendVoice("audio",["data":data]) }
        voice.onText = { [weak self] text in self?.send("dictation",["text":text]) }
        voice.$listening.removeDuplicates().dropFirst().sink { [weak self] active in
            if active { self?.connecting=false }
        }.store(in:&tokens)
        voice.onFailure = { [weak self] in self?.endConnection() }
    }
    func boot() {
        do { try link.open { [weak self] event in self?.receive(event) } }
        catch { problem = error.localizedDescription }
    }

    func send(_ type:String,_ extras:[String:Any]=[:]) {
        link.post(extras.merging(["type":type]){ _,new in new })
    }
    func sendVoice(_ type:String,_ extras:[String:Any]=[:]) {
        guard let voiceId else {return}
        send(type,extras.merging(["voiceId":voiceId]){ _,new in new })
    }
    func receive(_ p:Packet) {
        if let id=p.voiceId, id != voiceId {return}
        switch p.type {
        case "ready":
            programs = (p.raw["providers"] as? [[String:String]] ?? []).compactMap { item -> CLIProgram? in
                guard let id=item["id"],let title=item["name"] else {return nil}
                return CLIProgram(id:id,title:title)
            }
            team=p.raw["team"] as? [[String:String]] ?? []
            if !team.contains(where:{$0["id"]==agent}) && projects.isEmpty {agent=team.first?["id"] ?? ""}
            ready = true
            send("history")
            if preview {
                let args=CommandLine.arguments
                func value(_ key:String) -> String {
                    guard let index=args.firstIndex(of:key),index+1<args.count else {return ""}
                    return args[index+1]
                }
                if !value("--preview-project").isEmpty {
                    select(value("--preview-project"),"",group:value("--preview-group"))
                }
            } else if let path=projects.first {
                restoreProject(path)
            }
        case "exit":
            ready = false
            restoringProject = nil
            voiceId=nil
            stopVoice()
            if !closing { problem = "本地服务已退出，请重新启动 CodeCue。上次运行的任务需要核实。" }
        case "cli": if let a=p.agent { agents[a]=p }
        case "account":
            if let cli=p.raw["cli"] as? String,let account=p.raw["account"] as? [String:Any] {
                accounts[cli]=account
            }
        case "focus":
            guard let path=p.cwd,let selected=p.agent else{return}
            let next=p.raw["group"] as? String ?? ""
            if cwd != path { branch="" }
            if cwd != path || group != next { proposal=[:];panel=[:] }
            if let roster=p.raw["team"] as? [[String:String]] {
                team=roster
                archived=p.raw["archived"] as? [[String:String]] ?? []
            }
            cwd=path;group=next;agent=selected
            projects=[path]+projects.filter{$0 != path}.prefix(9)
            if !preview {
                defaults.set(projects,forKey:"projects")
                defaults.set(selected,forKey:"agent")
                defaults.set(group,forKey:"group")
            }
        case "state":
            if let s=p.raw["state"] as? [String:Any], let path=s["cwd"] as? String, let a=s["agent"] as? String {
                rooms[[path,s["group"] as? String ?? "",a]]=s
            }
        case "preparing": preparing=p.raw["active"] as? Bool ?? false
        case "branch": if cwd==p.cwd {branch=p.text ?? ""}
        case "proposal": proposal=p.raw["payload"] as? [String:Any] ?? [:]
        case "panel": panel=p.raw["payload"] as? [String:Any] ?? [:]
        case "say": if p.raw["force"] as? Bool == true || autoSpeak {voice.say(p.text ?? "")}
        case "silence","barge": voice.silence()
        case "error": problem=p.text ?? "出错了"
        case "audio": if cloud && voice.listening {voice.play(p.raw["data"] as? String ?? "")}
        case "cloud":
            guard p.voiceId != nil else {return}
            if p.status=="error" || p.status=="closed" {
                if p.status=="error" { problem=p.text ?? "语音连接出错" }
                stopVoice()
            } else if p.status=="ready" && !voice.listening {
                let focus = defaults.object(forKey:"speakerFocus") as? Bool ?? true
                voice.start(cloud:true, focus:focus)
            }
        case "videoSent":
            guard p.voiceId != nil, shareStage != .off else {return}
            framesSent = p.raw["sent"] as? Int ?? framesSent
            if shareStage == .connecting { shareStage = .sharing }
        case "voiceProgress":
            confirmedSeconds = p.raw["confirmed"] as? Int ?? 0
            if p.raw["video"] as? Bool == true && shareStage != .off {
                framesConfirmed = confirmedSeconds
            }
        case "transcript": caption=(p.raw["role"] as? String == "user" ? "你  " : "小 Q  ")+(p.text ?? "")
        default:break
        }
    }
    func pick() {
        let panel=NSOpenPanel()
        panel.canChooseDirectories=true;panel.canChooseFiles=false;panel.allowsMultipleSelection=false
        panel.prompt="选择项目"
        if panel.runModal() == .OK, let url=panel.url { select(url.path,agent) }
    }
    // The directory check can wait for a macOS consent dialog. Do it off
    // the UI and engine threads so accounts work while access is pending.
    private func restoreProject(_ path:String) {
        restoringProject = path
        let lastGroup = defaults.string(forKey:"group") ?? ""
        Task { [weak self] in
            let status = await Task.detached(priority: .utility) {
                let fd = Darwin.open(path,O_RDONLY | O_DIRECTORY | O_CLOEXEC)
                guard fd >= 0 else { return errno }
                Darwin.close(fd)
                return Int32(0)
            }.value
            guard let self, self.restoringProject == path, self.cwd.isEmpty, self.ready else { return }
            self.restoringProject=nil
            if status == 0 {
                self.select(path,self.agent,group:lastGroup)
            } else if status == EACCES || status == EPERM {
                self.problem="无法访问上次的项目，请重新选择有访问权限的文件夹。仍可查看账号与额度。"
            }
        }
    }
    func select(_ path:String,_ target:String,group:String="") {
        restoringProject=nil
        problem=""
        if cwd != path || self.group != group { stopVoice() }
        send("select",["cwd":path,"agent":target,"group":group])
    }
    func changeMode(_ next:VoiceMode) {
        guard next != mode else {return}
        stopVoice()
        mode=next
        problem="";voice.error=""
        defaults.set(next.id,forKey:"voiceMode")
    }
    private func endConnection() {
        sendVoice("cloudStop")
        voiceId=nil
        if shareStage != .off {
            screen.onFrame=nil
            screen.onEnd=nil
            screen.stop()
            shareStage = .off
        }
        framesSent=0;framesConfirmed=0
        connecting=false
        confirmedSeconds=0
        caption=""
    }
    func stopVoice(){
        endConnection()
        voice.stop()
    }
    func stopSharing(){
        if shareStage != .off {stopVoice()}
    }
    private func beginSharing(){
        guard shareStage == .off, ready else {return}
        stopVoice()
        changeMode(.minicpm)
        startVoice(video:true)
    }
    func toggleMic(){
        if voice.listening || connecting || shareStage != .off {stopVoice();return}
        if cwd.isEmpty {pick();return}
        guard ready else {problem="本地服务尚未就绪。";return}
        startVoice(video:false)
    }
    private func startVoice(video: Bool){
        problem="";voice.error=""
        if !cloud {
            connecting=true
            send("dictationStart")
            voice.start(cloud:false)
            return
        }
        let provider=mode
        let key=VoiceKey(mode:provider).get()
        guard !key.isEmpty else {settings=true;return}
        let id=UUID().uuidString
        voiceId=id
        if video {shareStage = .choosing}
        connecting=true
        Task { [weak self] in
            let allowed=await AVCaptureDevice.requestAccess(for:.audio)
            guard let self, self.voiceId==id else {return}
            guard allowed else {
                self.stopVoice()
                self.problem="请在「系统设置 → 隐私与安全性 → 麦克风」允许 CodeCue。"
                return
            }
            if video {
                self.pickScreen(for:id,key:key)
            } else {
                self.sendVoice("cloudStart",["provider":provider.id,"apiKey":key,"autoSpeak":self.autoSpeak])
            }
        }
    }
    // Only start after a picker selection. Pass frames directly to the cloud
    // adapter through the native bridge, never through the web view.
    private func pickScreen(for id:String, key:String) {
        screen.onEnd={ [weak self] error in
            guard let self, self.voiceId == id else {return}
            self.stopVoice()
            if let error {self.problem=error}
        }
        screen.onFrame={ [weak self] data,width,height in
            guard let self, self.voiceId == id, self.shareStage == .choosing else {return}
            self.shareStage = .connecting
            self.sendVoice("cloudStart",["provider":"minicpm","apiKey":key,"autoSpeak":self.autoSpeak,"video":true])
            self.sendFrame(data,width,height)
            self.screen.onFrame={ [weak self] data,width,height in
                guard let self, self.voiceId == id, self.shareStage != .off else {return}
                self.sendFrame(data,width,height)
            }
        }
        screen.pick()
    }
    private func sendFrame(_ data:String,_ width:Int,_ height:Int){
        sendVoice("videoFrame",["data":data,"width":width,"height":height])
    }
    func boardState()->[String:Any] {
        let visible = rooms.map { key, value -> [String:Any] in
            if key[0]==cwd && key[1]==group { return value }
            let base = key[0]==cwd && key[1].isEmpty
            return value.filter {
                ["cwd","agent","name","cli","role","order","group","created","started","phase","source","task","title","jobTitle","permission","lastUsed"].contains($0.key) ||
                (base && ["settings","choiceLabel","configuring","options","verifiedAt","catalogAt","choiceAck","loadingCatalog","slowSetup","configError","unconfirmed","initial","key"].contains($0.key))
            }
        }
        let cli = Dictionary(uniqueKeysWithValues: agents.map { agent,info in
            (agent,["version":info.version ?? "","path":info.path ?? ""])
        })
        return ["ready":ready,"restoringProject":restoringProject != nil,"cwd":cwd,"group":group,"agent":agent,"branch":branch,
                "team":team,"archived":archived,"providers":programs.map{["id":$0.id,"name":$0.title]},
                "rooms":visible,"cli":cli,"accounts":accounts,"preparing":preparing,"problem":problem,
                "proposal":proposal,"panel":panel,"mode":mode.id,"autoSpeak":autoSpeak,
                "projects":projects,"connecting":connecting,"shareStage":shareStage.rawValue]
    }
    func boardAudio()->[String:Any] {
        ["listening":voice.listening,"speaking":voice.speaking,"level":voice.level,
         "speakerFocus":voice.focus.rawValue,
         "caption":caption,"partial":voice.partial,"error":voice.error,
         "framesSent":framesSent,"framesConfirmed":framesConfirmed,
         "inputSeconds":voice.frames/50,"confirmedSeconds":confirmedSeconds,
         "quietSeconds":(voice.frames - voice.lastSignalFrame)/50]
    }
    func boardMessage(_ m:[String:Any]) {
        switch m["type"] as? String {
        case "board":
            guard ready, m["cwd"] as? String == cwd, m["group"] as? String == group else {
                problem="请核对当前项目和任务。";return
            }
            if m["op"] as? String == "switchGroup" {stopVoice()}
            problem=""
            link.post(m)
        case "pick":pick()
        case "select":
            if let path=m["cwd"] as? String, projects.contains(path) || rooms.keys.contains(where:{$0[0]==path}) {
                select(path,m["agent"] as? String ?? "",group:m["group"] as? String ?? "")
            }
        case "settings":settings=true
        case "mode":
            if let next=VoiceMode(rawValue:m["mode"] as? String ?? "") {
                changeMode(next)
                if cloud && !VoiceKey(mode:next).exists(){settings=true}
            }
        case "mic": toggleMic()
        case "resetSpeaker": voice.resetSpeaker()
        case "startShare": beginSharing()
        case "stopShare": stopSharing()
        case "autoSpeak":
            autoSpeak.toggle()
            defaults.set(autoSpeak,forKey:"speak")
            sendVoice("autoSpeak",["enabled":autoSpeak])
            if !autoSpeak {voice.silence()}
        case "silence":voice.silence();sendVoice("silence")
        case "open":
            guard !cwd.isEmpty else {return}
            var path=cwd
            if let a=m["agent"] as? String, !group.isEmpty {
                guard let dir=rooms[[cwd,group,a]]?["dir"] as? String else {return}
                path=dir
            }
            var isDir:ObjCBool=false
            if FileManager.default.fileExists(atPath:path,isDirectory:&isDir), isDir.boolValue {
                NSWorkspace.shared.open(URL(fileURLWithPath:path))
            } else {problem="找不到工作目录。"}
        case "copy":
            if let text=m["text"] as? String {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(text,forType:.string)
            }
        case "dismissError":problem="";voice.error=""
        case "received":
            if let id=m["id"] as? String {
                if proposal["id"] as? String == id {proposal=[:]}
                if panel["id"] as? String == id {panel=[:]}
            }
        default:break
        }
    }
}
