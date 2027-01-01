import AVFoundation
import Combine
import Foundation
import Speech

// One converter per microphone stream. The tap can deliver variable-sized
// buffers at hardware rates even when we ask for 20 ms.
final class MicFrames {
    static let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000,
                                      channels: 1, interleaved: false)!
    private let converter: AVAudioConverter
    private var tail = Data()
    private var next = DispatchTime.now()

    init?(_ source: AVAudioFormat) {
        guard let converter = AVAudioConverter(from: source, to: Self.format) else { return nil }
        // macOS voice processing may present a discrete 9-channel bus.
        // AVAudioConverter can default to [-1] (a silent output) for this
        // layout. Route just the microphone, excluding reference channels.
        converter.channelMap = [0]
        self.converter = converter
    }

    func install(on input: AVAudioInputNode, receive: @escaping @MainActor (Data) -> Void) {
        let size = AVAudioFrameCount(converter.inputFormat.sampleRate * 0.02)
        input.installTap(onBus: 0, bufferSize: size, format: nil) { [self] buffer, _ in
            for packet in convert(buffer) {
                // Pace batches of frames. Sending a tap's entire buffer at once
                // makes the remote realtime stream run ahead of its clock.
                next = max(next, .now())
                DispatchQueue.main.asyncAfter(deadline: next) { receive(packet) }
                next = next + .milliseconds(20)
            }
        }
    }

    func convert(_ input: AVAudioPCMBuffer) -> [Data] {
        guard input.format == converter.inputFormat, input.frameLength > 0 else { return [] }
        let frames = ceil(Double(input.frameLength) * 16_000 / input.format.sampleRate)
        guard let out = AVAudioPCMBuffer(pcmFormat: Self.format, frameCapacity: UInt32(frames) + 64)
        else { return [] }
        var cursor: AVAudioFrameCount = 0
        let status = converter.convert(to: out, error: nil) { wanted, state in
            guard cursor < input.frameLength else { state.pointee = .noDataNow; return nil }
            let count = min(wanted, input.frameLength - cursor)
            defer { cursor += count }
            state.pointee = .haveData
            if count == input.frameLength { return input }
            // Some devices supply 4800 frames in a tap while the converter
            // asks for only 4096. Keep the remainder for its next request.
            guard let chunk = AVAudioPCMBuffer(pcmFormat: input.format, frameCapacity: count)
            else { state.pointee = .noDataNow; return nil }
            chunk.frameLength = count
            let src = UnsafeMutableAudioBufferListPointer(input.mutableAudioBufferList)
            let dst = UnsafeMutableAudioBufferListPointer(chunk.mutableAudioBufferList)
            let bytes = Int(input.format.streamDescription.pointee.mBytesPerFrame)
            for i in src.indices {
                dst[i].mData?.copyMemory(from: src[i].mData!.advanced(by: Int(cursor) * bytes),
                                         byteCount: Int(count) * bytes)
            }
            return chunk
        }
        guard status != .error, let samples = out.int16ChannelData?[0] else { return [] }
        tail.append(Data(bytes: samples, count: Int(out.frameLength) * 2))
        var packets = [Data]()
        while tail.count >= 640 {
            packets.append(tail.prefix(640))
            tail.removeFirst(640)
        }
        return packets
    }
}

@MainActor
final class Voice: NSObject, ObservableObject, AVSpeechSynthesizerDelegate {
    @Published var listening = false
    @Published var speaking = false
    @Published var partial = ""
    @Published var level = 0.0
    enum Focus: String { case off, learning, ready }
    @Published private(set) var focus = Focus.off
    private(set) var frames = 0
    private(set) var lastSignalFrame = 0
    @Published var error = ""
    var onStart: () -> Void = {}
    var onFailure: () -> Void = {}
    var onText: (String) -> Void = { _ in }
    var onAudio: (String) -> Void = { _ in }

    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    private let playbackFormat = AVAudioFormat(standardFormatWithSampleRate: 24_000, channels: 1)!
    private let synth = AVSpeechSynthesizer()
    private var utterance: AVSpeechUtterance?
    private var pendingLines: [String] = []
    private var spoken = "", echoUntil = 0.0
    private var playbackID = 0, buffers = 0

    private var recognizer: SFSpeechRecognizer?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var watchdog: Timer?
    private var session = 0, roundID = 0, retries = 0
    private var lastFrame = 0.0, lastLoud = 0.0, lastChange = 0.0, began = 0.0
    private var gate: SpeechGate?
    private var cloud: Bool { gate != nil }
    private var hearing = false, loudCount = 0
    private var floor = 0.002
    private var now: Double { ProcessInfo.processInfo.systemUptime }

    override init() {
        super.init()
        synth.delegate = self
    }

    func start(cloud: Bool, focus: Bool = true) {
        stop()
        error = ""
        let id = session
        Task { [weak self] in
            let allowed = await AVCaptureDevice.requestAccess(for: .audio)
            guard let self, self.session == id else { return }
            guard allowed else { return self.fail("请在「系统设置 → 隐私与安全性 → 麦克风」允许 CodeCue。") }
            if cloud {
                do {
                    let models = (Bundle.main.resourceURL ?? Bundle.main.bundleURL).appendingPathComponent("VoiceModels")
                    try await self.prepareCloudInput(models: models, focus: focus)
                } catch {
                    guard self.session == id else { return }
                    return self.fail("本地语音过滤模型加载失败，请重新构建或安装 CodeCue。")
                }
                guard self.session == id else { return }
            } else {
                let auth = await withCheckedContinuation { continuation in
                    SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
                }
                guard self.session == id else { return }
                guard auth == .authorized else {
                    return self.fail("请在「系统设置 → 隐私与安全性 → 语音识别」允许 CodeCue。")
                }
                guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "zh-CN")),
                      recognizer.locale.identifier.hasPrefix("zh") else {
                    return self.fail("请在「系统设置 → 键盘 → 听写」添加普通话。")
                }
                recognizer.queue = .main
                self.recognizer = recognizer
            }
            self.connect(id)
        }
    }

    func prepareCloudInput(models: URL, focus: Bool) async throws {
        let id = session
        let input = try await Task.detached(priority: .userInitiated) {
            try SpeechGate(models: models, focus: focus)
        }.value
        guard id == session else { return }
        gate = input
        self.focus = focus ? .learning : .off
    }

    func resetSpeaker() {
        guard let gate, focus == .ready else { return }
        Task {
            guard self.gate === gate else { return }
            do { try await prepareCloudInput(models: gate.directory, focus: true) }
            catch {
                if self.gate === gate { self.error = "重新识别失败，请结束语音后再开麦。" }
            }
        }
    }

    private func connect(_ id: Int) {
        let audio = AVAudioEngine()
        let input = audio.inputNode
        do {
            try input.setVoiceProcessingEnabled(true)
            input.voiceProcessingOtherAudioDuckingConfiguration =
                .init(enableAdvancedDucking: false, duckingLevel: .min)
        } catch {
            self.error = "当前设备未启用回声消除，建议戴上耳机。"
        }
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0, let stream = MicFrames(format)
        else { return fail("请连接麦克风并检查系统音频输入。") }

        if cloud {
            let node = AVAudioPlayerNode()
            audio.attach(node)
            audio.connect(node, to: audio.mainMixerNode, format: playbackFormat)
            player = node
        }
        engine = audio
        stream.install(on: input) { [weak self] packet in
            guard let self, id == self.session else { return }
            self.receive(packet)
        }
        do { try audio.start() }
        catch { return fail("打开麦克风失败。\(error.localizedDescription)") }

        lastFrame = now
        floor = 0.002
        retries = 0
        listening = true
        watchdog = Timer.scheduledTimer(withTimeInterval: 0.15, repeats: true) { [weak self] _ in
            DispatchQueue.main.async { self?.tick() }
        }
        if !cloud { beginRound() }
    }

    func stop() {
        session += 1
        gate = nil
        focus = .off
        watchdog?.invalidate()
        watchdog = nil
        silence()
        if let engine {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
        }
        player = nil
        engine = nil
        closeRound()
        recognizer = nil
        listening = false
        frames = 0
        lastSignalFrame = 0
        lastLoud = 0
        level = 0
    }

    private func fail(_ reason: String) {
        stop()
        error = reason
        onFailure()
    }

    func receive(_ packet: Data) {
        guard packet.count == 640 else { return }
        lastFrame = now
        if let gate {
            gate.submit(packet) { [weak self, weak gate] result in
                guard let self, let gate, self.gate === gate else { return }
                guard case .success(let decision) = result else {
                    return self.fail("本地语音过滤已中断，请重新开麦。")
                }
                self.meter(decision.rms)
                if decision.enrolled && self.focus == .learning { self.focus = .ready }
                self.hearing = decision.hearing
                if decision.hearing { self.lastLoud = self.now }
                if decision.start {
                    self.silence()
                    self.onStart()
                }
                self.onAudio(decision.packet.base64EncodedString())
            }
            return
        }

        // System dictation has its own Apple recognition and endpointing path.
        guard let pcm = AVAudioPCMBuffer(pcmFormat: MicFrames.format, frameCapacity: 320),
              let samples = pcm.int16ChannelData?[0] else { return }
        pcm.frameLength = 320
        packet.copyBytes(to: UnsafeMutableRawBufferPointer(start: samples, count: 640))
        var power = 0.0
        for i in 0..<320 {
            let x = Double(samples[i]) / 32768
            power += x * x
        }
        let rms = sqrt(power / 320)
        meter(rms)
        floor += (rms - floor) * (rms < floor ? 0.08 : 0.002)
        let loud = rms > max(speaking ? 0.015 : 0.005, min(0.045, floor * 2.6))
        loudCount = loud ? loudCount + 1 : 0
        if loud { lastLoud = lastFrame }
        if !hearing && loudCount >= 2 {
            hearing = true
            silence()
            onStart()
        }
        request?.append(pcm)
    }

    private func meter(_ rms: Double) {
        frames += 1
        if rms > 0.001 { lastSignalFrame = frames }
        level = min(1, max(rms * 9, level * 0.85))
    }

    // Rolling recognition requests keep the same input tap alive. All request
    // mutations, audio appends and endAudio() calls run on the main actor.
    private func beginRound() {
        guard listening, let recognizer else { return }
        guard recognizer.isAvailable else { return fail("系统听写暂不可用。请检查普通话听写设置。") }
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        req.taskHint = .dictation
        req.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition
        req.contextualStrings = ["CodeCue", "Codex", "Claude", "Claude Code", "CLI",
                                 "Git", "GitHub", "API", "只读", "取消任务", "停止播报", "查进度"]
        began = now
        request = req
        let id = roundID
        task = recognizer.recognitionTask(with: req) { [weak self] result, failure in
            DispatchQueue.main.async {
                guard let self, self.roundID == id else { return }
                if let result {
                    let text = result.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !text.isEmpty && text != self.partial {
                        self.lastChange = self.now
                        self.partial = text
                        self.retries = 0
                    }
                    if result.isFinal { return self.finishRound() }
                }
                guard let failure = failure as NSError? else { return }
                if failure.code == 1110 && self.now - self.began > 2 { return self.finishRound() }
                self.closeRound()
                self.retries += 1
                if self.retries > 2 { return self.fail("系统听写中断。\(failure.localizedDescription)") }
                let expected = self.roundID
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
                    guard let self, self.roundID == expected else { return }
                    self.beginRound()
                }
            }
        }
    }

    private func tick() {
        guard listening else { return }
        let t = now
        if engine?.isRunning != true || t - lastFrame > 4 {
            return fail("音频输入已中断。请检查麦克风并重新开麦。")
        }
        if !pendingLines.isEmpty, !speaking, !hearing, t - lastLoud > (cloud ? 1.3 : 0.55) {
            readAloud(pendingLines.removeFirst())
        }
        guard task != nil else { return }
        let quiet = t - max(lastLoud, began)
        if partial.isEmpty && quiet > 1.2 { hearing = false }
        if (!partial.isEmpty && quiet > 0.86 && t - lastChange > 0.55)
            || (t - began > 48 && quiet > 1) || t - began > 56 {
            finishRound()
        }
    }

    private func finishRound() {
        let text = partial
        let echo = !text.isEmpty && now < echoUntil && spoken.contains(text)
        closeRound()
        if !text.isEmpty && !echo {
            if speaking { silence() }
            onText(text)
        }
        beginRound()
    }

    private func closeRound() {
        roundID += 1
        request?.endAudio()
        task?.cancel()
        request = nil
        task = nil
        partial = ""
        hearing = false
        loudCount = 0
    }

    func say(_ text: String) {
        guard !text.isEmpty else { return }
        if speaking || (listening && (hearing || now - lastLoud < (cloud ? 1.3 : 0.55))) {
            pendingLines.append(text)
            return
        }
        readAloud(text)
    }

    private func readAloud(_ text: String) {
        let line = AVSpeechUtterance(string: text)
        line.voice = AVSpeechSynthesisVoice(language: "zh-CN")
        utterance = line
        spoken = text
        echoUntil = .infinity
        speaking = true
        synth.speak(line)
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer,
                                        didFinish utterance: AVSpeechUtterance) {
        let id = ObjectIdentifier(utterance)
        DispatchQueue.main.async { [weak self] in
            guard let self, let current = self.utterance, id == ObjectIdentifier(current) else { return }
            self.utterance = nil
            self.speaking = false
            self.echoUntil = self.now + 1.3
            if !self.listening && !self.pendingLines.isEmpty {
                self.readAloud(self.pendingLines.removeFirst())
            }
        }
    }

    func silence() {
        playbackID += 1
        pendingLines.removeAll()
        if utterance != nil {
            echoUntil = now + 1.3
            utterance = nil
            synth.stopSpeaking(at: .immediate)
        }
        player?.stop()
        buffers = 0
        speaking = false
    }

    func play(_ base64: String) {
        guard let player, engine?.isRunning == true, let data = Data(base64Encoded: base64),
              !data.isEmpty, data.count.isMultiple(of: 2),
              let pcm = AVAudioPCMBuffer(pcmFormat: playbackFormat, frameCapacity: UInt32(data.count / 2)),
              let out = pcm.floatChannelData?[0] else { return }
        if utterance != nil { silence() }
        pcm.frameLength = pcm.frameCapacity
        data.withUnsafeBytes { raw in
            for i in 0..<Int(pcm.frameLength) {
                out[i] = Float(raw.loadUnaligned(fromByteOffset: 2 * i, as: Int16.self)) / 32768
            }
        }
        let id = playbackID
        buffers += 1
        speaking = true
        player.scheduleBuffer(pcm, completionCallbackType: .dataPlayedBack) { [weak self] _ in
            DispatchQueue.main.async {
                guard let self, id == self.playbackID else { return }
                self.buffers -= 1
                if self.buffers == 0 { self.speaking = false }
            }
        }
        if !player.isPlaying { player.play() }
    }
}
