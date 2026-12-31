import Foundation
import Security

// Exercise migration and Keychain labels without looking up any credentials.
@main struct VoiceModeTests {
    static func main() {
        let prefs = UserDefaults(suiteName:"test.codecue."+UUID().uuidString)!
        func saved(_ values:[String:Any]) -> VoiceMode {
            prefs.removeVolatileDomain(forName:UserDefaults.argumentDomain)
            prefs.setVolatileDomain(values,forName:UserDefaults.argumentDomain)
            return VoiceMode.saved(in:prefs)
        }
        precondition(saved([:]) == .system)
        precondition(saved(["cloud":true]) == .seeduplex)
        precondition(saved(["cloud":true,"voiceMode":"system"]) == .system)
        precondition(saved(["voiceMode":"minicpm"]) == .minicpm)
        precondition(saved(["cloud":true,"voiceMode":"unknown"]) == .system)
        let seed = VoiceKey(mode:.seeduplex).query
        let mini = VoiceKey(mode:.minicpm).query
        precondition(seed[kSecAttrService as String] as? String == "app.codecue.desktop")
        precondition(seed[kSecAttrAccount as String] as? String == "seeduplex")
        precondition(mini[kSecAttrAccount as String] as? String == "minicpm")
        print("VoiceMode preferences and Keychain labels passed")
    }
}
