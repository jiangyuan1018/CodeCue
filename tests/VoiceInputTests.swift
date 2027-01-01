import AVFoundation
import Foundation

// Feed the actual microphone packet handler without opening a device or a socket.
@main @MainActor struct VoiceInputTests {
    static let quiet = Data(count: 640)
    static var failures = 0
    static var firstStart = 0

    static func check(_ ok: Bool, _ label: String) {
        print(ok ? "PASS" : "FAIL", label)
        if !ok { failures += 1 }
    }

    static func speech(_ url: URL, peak: Double) throws -> [Data] {
        let file = try AVAudioFile(forReading: url, commonFormat: .pcmFormatInt16, interleaved: false)
        precondition(file.processingFormat.sampleRate == 16_000 && file.processingFormat.channelCount == 1)
        let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: UInt32(file.length))!
        try file.read(into: buffer)
        let pcm = buffer.int16ChannelData![0]
        let samples = (0..<Int(buffer.frameLength)).map { Double(pcm[$0]) }
        let maximum = samples.map(abs).max()!
        precondition(maximum > 0)
        var frames = [Data]()
        for start in stride(from: 0, through: samples.count - 320, by: 320) {
            let scaled = samples[start..<start+320].map { Int16($0 * 32767 * peak / maximum) }
            frames.append(scaled.withUnsafeBytes { Data($0) })
        }
        return frames
    }

    static func run(_ packets: [Data], through voice: Voice, playing: Bool) async -> (Int, [Data]) {
        voice.speaking = playing
        var starts = 0
        var output = [Data]()
        let input = packets + Array(repeating: quiet, count: 65)
        firstStart = 0
        voice.onStart = {
            if starts == 0 { firstStart = (output.count + 1) * 20 }
            starts += 1
        }
        voice.onAudio = { value in
            let frame = Data(base64Encoded: value)!
            precondition(frame.count == 640)
            output.append(frame)
        }
        for frame in input { voice.receive(frame) }
        let deadline = Date().addingTimeInterval(8)
        while output.count < input.count && Date() < deadline {
            try? await Task.sleep(for: .milliseconds(5))
        }
        precondition(output.count == input.count, "Expected one 20 ms packet per microphone frame")
        return (starts, output)
    }

    static func overlay(_ foreground: [Data], on background: [Data], at offset: Int) -> [Data] {
        var result = background
        for (i, frame) in foreground.enumerated() {
            let mixed = frame.withUnsafeBytes { front in
                background[i + offset].withUnsafeBytes { back in
                    (0..<320).map { n -> Int16 in
                        let a = front.loadUnaligned(fromByteOffset: n * 2, as: Int16.self)
                        let b = back.loadUnaligned(fromByteOffset: n * 2, as: Int16.self)
                        return Int16(clamping: Int(a) + Int(b))
                    }
                }
            }
            result[i + offset] = mixed.withUnsafeBytes { Data($0) }
        }
        return result
    }

    static func main() async throws {
        let args = CommandLine.arguments
        let models = URL(fileURLWithPath: args[1])
        let voice = Voice()
        try await voice.prepareCloudInput(models: models, focus: true)
        let click = (0..<320).map { Int16($0.isMultiple(of: 2) ? 650 : -650) }.withUnsafeBytes { Data($0) }
        let (hits, clicks) = await run([click, click], through: voice, playing: true)
        check(hits == 0 && voice.speaking && clicks.allSatisfy { $0 == quiet }, "40 ms click stays local and does not cut playback")
        check(voice.focus == .learning, "a click cannot enroll a speaker")
        let first = try speech(URL(fileURLWithPath: args[2]), peak: 0.35)
        let owner = try speech(URL(fileURLWithPath: args[3]), peak: 0.17)
        let guest = URL(fileURLWithPath: args[4])
        let (began, original) = await run(first, through: voice, playing: false)
        check(began == 1 && original.contains { $0 != quiet } && voice.focus == .ready, "first sentence is a real turn, no passphrase")
        for peak in [0.04, 0.35, 0.65] {
            let other = try speech(guest, peak: peak)
            for playing in [true, false] {
                let (cuts, audio) = await run(other, through: voice, playing: playing)
                check(cuts == 0 && voice.speaking == playing && audio.allSatisfy { $0 == quiet },
                      "other speaker stays muted at \(peak), playback \(playing)")
            }
        }
        let (stops, spoken) = await run(owner, through: voice, playing: true)
        check(stops == 1 && !voice.speaking && firstStart <= 540, "owner can interrupt hands-free at \(firstStart) ms")
        let audible = owner.filter { $0 != quiet }
        check(!audible.isEmpty && spoken.filter { $0 != quiet }.starts(with: audible.prefix(6)),
              "preserve the beginning of the interruption")
        let other = try speech(guest, peak: 0.35)
        let firstPart = Array(owner.prefix((owner.lastIndex { $0 != quiet } ?? 0) + 1))
        let nextSpeaker = Array(other.drop { $0 == quiet })
        let reply = firstPart + Array(repeating: quiet, count: 13) + nextSpeaker
        let (turns, filtered) = await run(reply, through: voice, playing: true)
        check(turns == 1 && filtered.contains { $0 != quiet } &&
              filtered.dropFirst(firstPart.count + 13 + 27).allSatisfy { $0 == quiet },
              "a different speaker after a short pause does not inherit acceptance")
        let video = try speech(guest, peak: 0.025)
        let mixed = overlay(owner, on: video, at: 50)
        let (overlap, stream) = await run(mixed, through: voice, playing: true)
        check(overlap == 1 && (1000...1700).contains(firstStart) && stream.prefix(50).allSatisfy { $0 == quiet }
              && stream.suffix(60).allSatisfy { $0 == quiet } && stream.contains { $0 != quiet },
              "speaker can break into a quieter continuous voice at \(firstStart - 1000) ms")
        if args.count > 5 {
            let stop = try speech(URL(fileURLWithPath: args[5]), peak: 0.30)
            let (short, _) = await run(stop, through: voice, playing: true)
            check(short == 1 && firstStart <= 540, "single-syllable interruption at \(firstStart) ms")
        }

        voice.resetSpeaker()
        let deadline = Date().addingTimeInterval(3)
        while voice.focus == .ready && Date() < deadline { try await Task.sleep(for: .milliseconds(5)) }
        check(voice.focus == .learning, "reset the speaker in this call")
        let (replaced, _) = await run(other, through: voice, playing: false)
        let (blocked, denied) = await run(owner, through: voice, playing: true)
        check(replaced == 1 && voice.focus == .ready && blocked == 0 && denied.allSatisfy { $0 == quiet },
              "new reference supersedes the old one")
        var late = false
        voice.onStart = { late = true }
        voice.onAudio = { _ in late = true }
        for frame in other { voice.receive(frame) }
        voice.stop()
        try await voice.prepareCloudInput(models: models, focus: true)
        let (newSession, fresh) = await run(first, through: voice, playing: false)
        check(!late && newSession == 1 && fresh.contains { $0 != quiet }, "hanging up drops in-flight audio and the previous speaker")
        voice.stop()
        if args.count > 7 {
            try await voice.prepareCloudInput(models: models, focus: true)
            let intro = try speech(URL(fileURLWithPath: args[6]), peak: 0.34)
            let words = try speech(URL(fileURLWithPath: args[7]), peak: 0.34)
            _ = await run(intro, through: voice, playing: false)
            let (beginnings, received) = await run(words, through: voice, playing: true)
            // Losing a short acronym can reverse a task even when most of
            // the sentence is intact. Compare the actual non-silent packets.
            let audible = words.filter { $0 != quiet }
            let kept = received.filter { $0 != quiet }
            check(beginnings == 1 && kept.count * 100 >= audible.count * 98,
                  "keep short English letters across pauses in one Chinese instruction")
            if args.count > 8 {
                let order = try speech(URL(fileURLWithPath: args[8]), peak: 0.34)
                let (turns, stream) = await run(order, through: voice, playing: true)
                // A single failed speaker comparison must not leave a hole
                // in the middle of a restriction once the speaker rematches.
                var missing = 0, longest = 0
                for (source, output) in zip(order, stream.dropFirst(27)) {
                    missing = source != output ? missing + 1 : 0
                    longest = max(longest, missing)
                }
                check(turns == 1 && longest <= 3, "no lost syllable in a read-only request (longest gap \(longest * 20) ms)")
            }
            voice.stop()
        }
        try await voice.prepareCloudInput(models: models, focus: false)
        let (one, _) = await run(first, through: voice, playing: false)
        let (two, _) = await run(other, through: voice, playing: true)
        check(voice.focus == .off && one == 1 && two == 1, "optional group mode accepts both speakers")
        let (tap, muted) = await run([click, click], through: voice, playing: true)
        check(tap == 0 && muted.allSatisfy { $0 == quiet }, "group mode still filters clicks")
        voice.stop()
        if failures > 0 { exit(1) }
    }
}
