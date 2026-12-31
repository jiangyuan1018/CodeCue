import Foundation
import Security

enum VoiceMode:String, CaseIterable, Identifiable {
    case system, seeduplex, minicpm
    var id:String { rawValue }
    var title:String {
        switch self {
        case .system: return "系统听写"
        case .seeduplex: return "豆包实时"
        case .minicpm: return "MiniCPM-o 5.5"
        }
    }
    var hint:String {
        switch self {
        case .system: return "说完后自动发送给当前助手。优先使用设备端识别，部分设备需要连接 Apple 语音服务。"
        case .seeduplex: return "开麦后，语音、团队成员名、CLI 类型和简短任务状态会发送至火山引擎。查询时还会发送对应的账号状态、额度或模型设置摘要。请使用已开通全双工语音服务的密钥。"
        case .minicpm: return "开麦后向面壁发送语音、成员名、CLI 类型和简短任务状态。查询时还会发送对应的账号状态、额度或模型设置摘要。点「共享画面」并选择窗口或屏幕后，每秒还会发送一张画面。"
        }
    }
    var console:URL? {
        switch self {
        case .system: return nil
        case .seeduplex: return URL(string:"https://console.volcengine.com/speech/new/setting/apikeys")
        case .minicpm: return URL(string:"https://platform.modelbest.cn/console/")
        }
    }
    static func saved(in defaults:UserDefaults) -> VoiceMode {
        if let name = defaults.string(forKey:"voiceMode") { return VoiceMode(rawValue:name) ?? .system }
        // CodeCue 0.1 had one cloud service. Keep its original Keychain account.
        return defaults.bool(forKey:"cloud") ? .seeduplex : .system
    }
}

struct VoiceKey {
    let mode:VoiceMode
    var query: [String: Any] {
        [kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:"app.codecue.desktop",kSecAttrAccount as String:mode.rawValue]
    }
    func exists() -> Bool {
        var q = query
        q[kSecReturnAttributes as String] = true
        var metadata: CFTypeRef?
        return SecItemCopyMatching(q as CFDictionary, &metadata) == errSecSuccess
    }
    func get() -> String {
        var q = query
        q[kSecReturnData as String] = true
        var item: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return "" }
        return String(decoding:data,as:UTF8.self)
    }
    func put(_ key:String) -> Bool {
        let attrs = [kSecValueData as String:Data(key.utf8)]
        let code = SecItemUpdate(query as CFDictionary,attrs as CFDictionary)
        if code == errSecItemNotFound {
            return SecItemAdd(query.merging(attrs){ _,new in new } as CFDictionary, nil) == errSecSuccess
        }
        return code == errSecSuccess
    }
    func clear() -> Bool {
        let code = SecItemDelete(query as CFDictionary)
        return code == errSecSuccess || code == errSecItemNotFound
    }
}
