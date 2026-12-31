import AVFoundation
import Foundation

// Run the real microphone converter without starting an input device.
@main struct MicFramesTests {
    static func main() {
        var failed = false
        func check(_ format: AVAudioFormat, _ channel: Int, expectSound: Bool) {
            let stream = MicFrames(format)!
            var level = 0.0, count = 0
            let batch = Int(format.sampleRate / 10)
            let buffer = AVAudioPCMBuffer(pcmFormat:format,frameCapacity:AVAudioFrameCount(batch))!
            buffer.frameLength = buffer.frameCapacity
            for i in 0..<Int(format.channelCount) {
                buffer.floatChannelData![i].update(repeating:0, count:batch)
            }
            if channel >= 0 {
                for i in 0..<batch {
                    buffer.floatChannelData![channel][i] = Float(0.2*sin(2*Double.pi*440*Double(i)/format.sampleRate))
                }
            }
            for _ in 0..<10 {
                for packet in stream.convert(buffer) {
                    precondition(packet.count==640)
                    packet.withUnsafeBytes { raw in
                        for i in 0..<320 {
                            let v = Double(raw.loadUnaligned(fromByteOffset:i*2,as:Int16.self))/32768
                            level += v*v
                            count += 1
                        }
                    }
                }
            }
            let rms = sqrt(level / Double(max(count,1)))
            let ok = (15680...16000).contains(count) && (expectSound ? (0.13...0.15).contains(rms) : rms == 0)
            print(ok ? "PASS" : "FAIL", "\(format.channelCount)ch \(Int(format.sampleRate))Hz, source \(channel), samples \(count), rms \(rms)")
            if !ok { failed = true }
        }
        for rate in [44100.0,48000.0] {
            let layout = AVAudioChannelLayout(layoutTag:kAudioChannelLayoutTag_DiscreteInOrder | 9)!
            let voice = AVAudioFormat(standardFormatWithSampleRate:rate,channelLayout:layout)
            check(voice,0,expectSound:true)
            check(voice,8,expectSound:false)
            check(voice,-1,expectSound:false)
            check(AVAudioFormat(standardFormatWithSampleRate:rate,channels:1)!,0,expectSound:true)
            check(AVAudioFormat(standardFormatWithSampleRate:rate,channels:2)!,0,expectSound:true)
        }
        if failed { exit(1) }
    }
}
