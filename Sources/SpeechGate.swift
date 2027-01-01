import CoreML
import Foundation

// Session-local Core ML state. Only the serial microphone worker calls these
// models. The reference vector never leaves this class.
private final class SpeechModels {
    private let detector: MLModel
    private let speaker: MLModel?
    private var hidden: MLMultiArray
    private var cell: MLMultiArray
    private var context = [Float](repeating: 0, count: 64)
    private var probability: Float = 0
    private var reference: [Float]?
    private var matchMargin: Float = 0

    enum ModelError: Error { case invalidOutput }

    init(at directory: URL, focus: Bool) throws {
        let config = MLModelConfiguration()
        config.computeUnits = .cpuOnly
        detector = try MLModel(contentsOf: directory.appendingPathComponent("Speech.mlmodelc"), configuration: config)
        speaker = focus ? try MLModel(contentsOf: directory.appendingPathComponent("Speaker.mlmodelc"), configuration: config) : nil
        hidden = try Self.input(Array(repeating: 0, count: 128))
        cell = try Self.input(Array(repeating: 0, count: 128))
    }

    private static func input(_ samples: [Float]) throws -> MLMultiArray {
        let array = try MLMultiArray(shape: [1, NSNumber(value: samples.count)], dataType: .float32)
        array.withUnsafeMutableBufferPointer(ofType: Float.self) { buffer, _ in
            _ = buffer.initialize(from: samples)
        }
        return array
    }

    // Silero consumes 32 ms at a time with 64 samples of left context. Keep
    // streaming the original signal, including background and silent frames.
    func isSpeech(_ samples: [Float]) throws -> Bool {
        context.append(contentsOf: samples)
        if context.count >= 576 {
            let input = try MLDictionaryFeatureProvider(dictionary: [
                "audio_input": Self.input(Array(context.prefix(576))),
                "hidden_state": hidden, "cell_state": cell
            ])
            let result = try detector.prediction(from: input)
            guard let nextHidden = result.featureValue(for: "new_hidden_state")?.multiArrayValue,
                  let nextCell = result.featureValue(for: "new_cell_state")?.multiArrayValue,
                  let score = result.featureValue(for: "vad_output")?.multiArrayValue?[0].floatValue,
                  score.isFinite else { throw ModelError.invalidOutput }
            hidden = nextHidden
            cell = nextCell
            probability = score
            context.removeFirst(512)
        }
        return probability >= 0.50
    }

    var learning: Bool { speaker != nil && reference == nil }
    var enrolled: Bool { reference != nil }

    private func embedding(_ samples: [Float]) throws -> [Float] {
        guard let speaker, (4_000...160_000).contains(samples.count) else { throw ModelError.invalidOutput }
        let input = try MLDictionaryFeatureProvider(dictionary: ["waveform": Self.input(samples)])
        let result = try speaker.prediction(from: input)
        guard let array = result.featureValue(for: "embedding")?.multiArrayValue, array.count == 192
        else { throw ModelError.invalidOutput }
        let vector = array.withUnsafeBufferPointer(ofType: Float.self) { Array($0.prefix(192)) }
        let norm = sqrt(vector.reduce(Float(0)) { $0 + $1 * $1 })
        guard norm.isFinite, norm > 0 else { throw ModelError.invalidOutput }
        return vector.map { $0 / norm }
    }

    func enroll(_ samples: [Float]) throws {
        reference = try embedding(samples)
        // Some voices have much higher match scores even over short clips.
        // Measure that spread on the opening sentence only. Avoid overlapping
        // nearly identical slices when the opening is shorter than a second.
        let width = 23 * 320
        guard samples.count >= 50 * 320 else { return }
        let end = samples.count - width
        let scores = try [0, end / 2, end].map { start in
            try similarity(Array(samples[start..<(start + width)]))
        }
        matchMargin = min(0.08, max(0, (scores.reduce(0, +) / 3 - 0.74) * 0.75))
    }

    private func similarity(_ samples: [Float]) throws -> Float {
        guard let reference else { throw ModelError.invalidOutput }
        let current = try embedding(samples)
        return zip(reference, current).reduce(Float(0)) { $0 + $1.0 * $1.1 }
    }

    func matches(_ window: [Float], continuing: Bool, rejoining: Bool = false, ending: Bool = false) throws -> Bool {
        // A short command may end before the next periodic check. Longer
        // background speech gets many chances to match, so require more
        // evidence there. Use hysteresis once a phrase has been accepted.
        let similarityScore = try similarity(Array(window.suffix((continuing ? 23 : 36) * 320)))
        if continuing { return similarityScore >= 0.27 }
        let score = similarityScore - matchMargin
        let frames = window.count / 320
        // A breath before a spelled token can reset the speech detector.
        // Require fresh speaker evidence even across that short gap.
        if rejoining && (21...30).contains(frames) && score >= 0.42 { return true }
        if ending { return score >= (frames <= 21 ? 0.43 : 0.48) }
        if (19...24).contains(frames) { return score >= 0.48 }
        if score >= 0.56 { return true }

        // When a video keeps the detector open, a foreground voice can start
        // mid-window. A level change only requests a fresh speaker comparison.
        let count = 19 * 320
        guard window.count >= 2 * count else { return false }
        let recent = window.suffix(count)
        let previous = window.dropLast(count).suffix(count)
        let energy = recent.reduce(Float(0)) { $0 + $1 * $1 }
        guard energy > 3 * previous.reduce(Float(0), { $0 + $1 * $1 }) else { return false }
        return try similarity(Array(recent)) >= 0.46 + matchMargin
    }
}

// All mutable state belongs to a single FIFO worker. Each call gets a new
// worker, so pending packets and the reference cannot cross calls.
final class SpeechGate: @unchecked Sendable {
    private let worker = DispatchQueue(label: "app.codecue.speech", qos: .userInitiated)
    let directory: URL
    struct Output: Sendable {
        let packet: Data
        let rms: Double
        let start: Bool
        let hearing: Bool
        let enrolled: Bool
    }

    private struct Pending {
        let packet: Data
        var allowed = false
    }

    private let models: SpeechModels
    private static let silence = Data(count: 640)
    private let delay: Int
    private var pending = [Pending]()
    private var window = [Float]()
    private var tick = 0, onset = 0, voiced = 0
    private var lastSpeech = -100, lastCheck = -100, lastAccepted = -100
    private var matched = false

    init(models directory: URL, focus: Bool) throws {
        self.directory = directory
        models = try SpeechModels(at: directory, focus: focus)
        // Hold the initial consonants until the speaker decision is available.
        delay = focus ? 27 : 10
    }

    func submit(_ data: Data, to receive: @escaping @MainActor @Sendable (Result<Output, Error>) -> Void) {
        worker.async { [weak self] in
            guard let self else { return }
            let result = Result { try autoreleasepool { try self.process(data) } }
            DispatchQueue.main.async { receive(result) }
        }
    }

    // One decision drives local interruption and cloud input. Count 20 ms
    // microphone packets, independent of gaps between player buffers.
    private func process(_ data: Data) throws -> Output {
        guard data.count == 640 else { throw SpeechModels.ModelError.invalidOutput }
        let samples = data.withUnsafeBytes { raw in
            (0..<320).map { Float(raw.loadUnaligned(fromByteOffset: $0 * 2, as: Int16.self)) / 32768 }
        }
        tick += 1
        pending.append(Pending(packet: data))
        let energy = samples.reduce(Float(0)) { $0 + $1 * $1 }
        let audible = energy > 320 * 0.0015 * 0.0015
        let speech = try models.isSpeech(samples) && audible
        var start = false

        if !speech && voiced == 0 {
            // The detector's first positive block trails the onset, especially
            // for a one-syllable "停". Keep up to 80 ms of audible lead-in.
            if audible {
                window.append(contentsOf: samples)
                if window.count > 4 * 320 { window.removeFirst(320) }
            } else {
                window.removeAll(keepingCapacity: true)
            }
        } else {
            if voiced == 0 { onset = tick - window.count / 320 }
            window.append(contentsOf: samples)
            if speech {
                lastSpeech = tick
                voiced += 1
                if !models.enrolled {
                    matched = voiced >= 5
                    // A natural opening sentence doubles as the reference.
                    // Never update it with a later speaker in the same call.
                    if models.learning && voiced >= 75 {
                        try models.enroll(window)
                        lastCheck = tick
                    }
                } else if voiced >= 8 && tick - onset >= 13 && tick - lastCheck >= (matched ? 9 : 5) {
                    let approved = try models.matches(window, continuing: matched, rejoining: onset - lastAccepted <= 20)
                    if matched && !approved {
                        // The speaker changed without a pause. The tail of the
                        // last check is still local, so we can withhold it.
                        let held = 8
                        for i in pending.indices.suffix(held) { pending[i].allowed = false }
                        // Roll back the cursor too. A quick positive recheck
                        // can then release these still-buffered syllables.
                        lastAccepted = min(lastAccepted, tick - held)
                    }
                    matched = approved
                    lastCheck = tick
                }
                if matched { start = accept() }
            } else if models.enrolled && !matched && tick - lastSpeech == 2 && voiced >= 7
                        && (13...32).contains(window.count / 320) {
                let length = max(13 * 320, window.count - 640)
                matched = try models.matches(Array(window.prefix(length)), continuing: false, ending: true)
                if matched { start = accept() }
            } else if tick - lastSpeech >= 10 {
                if models.learning && voiced >= 32 {
                    try models.enroll(Array(window.dropLast((tick - lastSpeech) * 320)))
                }
                voiced = 0
                matched = false
                window.removeAll(keepingCapacity: true)
            } else if matched && tick - lastSpeech <= 5 {
                pending[pending.count - 1].allowed = true
            }
            if window.count > 120 * 320 { window.removeFirst(320) }
        }
        var packet = Self.silence
        if pending.count > delay {
            let released = pending.removeFirst()
            if released.allowed { packet = released.packet }
        }
        return Output(packet: packet, rms: sqrt(Double(energy) / 320),
                      start: start, hearing: tick - lastAccepted <= 27, enrolled: models.enrolled)
    }

    private func accept() -> Bool {
        // Discount the comparison time so a breath inside a sentence doesn't
        // reset the remote turn. Release held packets in order, never in a burst.
        let start = max(onset, tick - 18) - lastAccepted > 27
        // During continuous background speech, only release the recent
        // foreground window, not the entire preceding conversation.
        let lookback = tick - onset >= 37 ? 19 : delay
        let since = max(onset - 5, lastAccepted + 1, tick - lookback)
        for i in pending.indices.suffix(tick - since + 1) { pending[i].allowed = true }
        lastAccepted = tick
        return start
    }
}
