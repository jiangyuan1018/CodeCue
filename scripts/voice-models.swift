import CoreML
import CryptoKit
import Foundation

// Fetch only the pinned model data at build time. Never download code, model
// updates or weights from a running CodeCue session.
let fm = FileManager.default
let root = URL(fileURLWithPath: fm.currentDirectoryPath, isDirectory: true)
let cache = root.appendingPathComponent(".build/VoiceSources")
let output = root.appendingPathComponent(".build/VoiceModels")

struct AssetError: LocalizedError {
    let name: String
    var errorDescription: String? { "语音模型文件下载或校验失败：\(name)" }
}

func fetch(_ base: String, _ path: String, _ hash: String) throws -> URL {
    let dest = cache.appendingPathComponent(path)
    func valid(_ file: URL) -> Bool {
        guard let data = try? Data(contentsOf: file) else { return false }
        return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() == hash
    }
    if valid(dest) { return dest }
    try fm.createDirectory(at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
    let temp = cache.appendingPathComponent(UUID().uuidString)
    defer { try? fm.removeItem(at: temp) }
    let curl = Process()
    curl.executableURL = URL(fileURLWithPath: "/usr/bin/curl")
    curl.arguments = ["-q", "-fsSL", "--proto", "=https", "--connect-timeout", "10",
                      "--max-time", "90", "--retry", "2", "-o", temp.path, base + path]
    print("Downloading \(path)")
    try curl.run()
    curl.waitUntilExit()
    guard curl.terminationStatus == 0, valid(temp) else { throw AssetError(name: path) }
    try Data(contentsOf: temp).write(to: dest, options: .atomic)
    return dest
}

func install(_ file: URL, as name: String) throws {
    let destination = output.appendingPathComponent(name)
    if fm.fileExists(atPath: destination.path) { try fm.removeItem(at: destination) }
    try fm.copyItem(at: file, to: destination)
}

func compile(_ base: String, _ path: String, as name: String,
             manifest: String, model: String, weights: String) throws {
    let folder = try fetch(base, path + "/Manifest.json", manifest).deletingLastPathComponent()
    _ = try fetch(base, path + "/Data/com.apple.CoreML/model.mlmodel", model)
    _ = try fetch(base, path + "/Data/com.apple.CoreML/weights/weight.bin", weights)
    let compiled = try MLModel.compileModel(at: folder)
    defer { try? fm.removeItem(at: compiled) }
    try install(compiled, as: name + ".mlmodelc")
}

do {
    try fm.createDirectory(at: output, withIntermediateDirectories: true)
    let silero = "https://huggingface.co/FluidInference/silero-vad-coreml/resolve/b419383c55c110e2c9271fa6ee0ea83d03c70d96/"
    let titanet = "https://huggingface.co/notaneimu/titanet-s-optimized-onnx/resolve/283246c06875a204ea6cc47d39576a4c090bbe75/"
    try compile(silero, "silero-vad-unified-v6.0.0.mlpackage", as: "Speech",
        manifest: "277a653e3968df81c0b3a5eca8f8cf8a19cb46578f83e15d08dfb769abfdf8f9",
        model: "532a63e7db357d739761635285c295b6d440a07d081951e914351efc1f6fd8d9",
        weights: "853cf34740d3f5061f977ebe2976f7c921b064261c9c4753b3a1196f2dba42b4")
    try compile(titanet, "coreml/tuned_waveform_fp16.mlpackage", as: "Speaker",
        manifest: "bd15b1edf05df83b6c51081928aea6711eb12058728c5bca56d4fbd165c011c2",
        model: "2a058692911afb5c1df62583362b02c57300d170882c13e681b92e50fd21d7be",
        weights: "b16f3b5719d1722c9549754d464a386799e9c0ca058c467059b3f45e453b3d1a")
    try install(fetch(titanet, "LICENSE", "43070e2d4e532684de521b885f385d0841030efa2b1a20bafb76133a5e1379c1"),
                as: "TitaNet-LICENSE.txt")
    try install(fetch(titanet, "NOTICE", "f151f821910b138403365255d80fbc90b4b3fcede8c70b57ebda5cc61721e3c7"),
                as: "TitaNet-NOTICE.txt")
    try install(root.appendingPathComponent("docs/voice-models.txt"), as: "NOTICE.txt")
} catch {
    FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
    exit(1)
}
