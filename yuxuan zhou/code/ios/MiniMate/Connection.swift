import Foundation
import Security
import CryptoKit

struct CompanionError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
    init(_ message: String) { self.message = message }
}

struct Invitation: Decodable {
    let v: Int
    let origin: URL
    let pin: String
    let code: String

    static func read(_ text: String) throws -> Self {
        guard let value = try? JSONDecoder().decode(Self.self, from: Data(text.utf8)),
              value.v == 1, value.origin.scheme == "https", value.origin.host != nil,
              value.origin.user == nil, value.origin.password == nil, value.origin.path.isEmpty,
              value.origin.query == nil, value.origin.fragment == nil,
              [value.code, value.pin].allSatisfy({ $0.count == 64 && $0.allSatisfy { "0123456789abcdef".contains($0) } })
        else { throw CompanionError("请扫描 Mac 网页上「连接手机」生成的二维码。") }
        return value
    }
}

struct Pairing: Codable {
    let origin: URL
    let pin: String
    let token: String
}

enum Vault {
    static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "app.minimate.companion",
        kSecAttrAccount as String: "pairedMac"
    ]
    static func read() -> Pairing? {
        var search = query
        search[kSecReturnData as String] = true
        var item: CFTypeRef?
        guard SecItemCopyMatching(search as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data else { return nil }
        return try? JSONDecoder().decode(Pairing.self, from: data)
    }
    static func save(_ pairing: Pairing) throws {
        let data = try JSONEncoder().encode(pairing)
        var record = query
        record[kSecValueData as String] = data
        record[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        var result = SecItemAdd(record as CFDictionary, nil)
        if result == errSecDuplicateItem {
            result = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        }
        guard result == errSecSuccess else { throw CompanionError("无法保存配对凭证。") }
    }
    static func clear() { SecItemDelete(query as CFDictionary) }
}

final class PinnedSession: NSObject, URLSessionDelegate, URLSessionTaskDelegate, @unchecked Sendable {
    let host: String
    let pin: String
    init(origin: URL, pin: String) { self.host = origin.host ?? ""; self.pin = pin }
    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              space.host.lowercased() == host.lowercased(), let trust = space.serverTrust,
              let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let leaf = chain.first,
              SHA256.hash(data: SecCertificateCopyData(leaf) as Data).map({ String(format: "%02x", $0) }).joined() == pin
        else { completionHandler(.cancelAuthenticationChallenge, nil); return }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
    static func make(_ origin: URL, _ pin: String) -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.urlCache = nil
        return URLSession(configuration: configuration, delegate: PinnedSession(origin: origin, pin: pin), delegateQueue: nil)
    }
}
