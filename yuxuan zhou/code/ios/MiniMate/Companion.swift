import Foundation
import SwiftUI
import CryptoKit

struct ChatMessage: Codable, Identifiable, Equatable {
    let id, role, content, createdAt: String
    let source: String?
}
struct Robot: Codable, Identifiable {
    let id, name, applied, audio: String
    let online, stopPending: Bool
    var wakeName: String?, wakeGreeting: String?, wifiMic: Bool?, handsFree: Bool?
    var playing: Bool { ["queued", "downloading", "playing"].contains(audio) }
}
struct Snapshot: Decodable {
    let messages: [ChatMessage]?
    let devices: [Robot]
    let busy: Bool
    let revision: String
    let preferences: [String:String]?
    let memories: [SavedMemory]?
}
struct Archive: Codable {
    let binding: String
    let messages: [ChatMessage]
    let synced: Date
    let revision: String
}
struct ServerError: LocalizedError {
    var status: Int
    var message: String
    var errorDescription: String? { message }
}
private struct ResponseNote: Decodable { var error: String?; var warning: String? }

@MainActor
final class Companion: ObservableObject {
    @Published var preferences: [String:String] = [:]
    @Published var memories: [SavedMemory] = []
    @Published var options: SettingOptions?
    @Published var changingSettings = false
    @Published var paired = false
    @Published var connected = false
    @Published var messages: [ChatMessage] = []
    @Published var robots: [Robot] = []
    @Published var selectedID = ""
    @Published var draft = ""
    @Published var lastSync: Date?
    @Published var note = ""
    @Published var sending = false
    @Published var busy = false
    @Published var pairingNow = false
    var robot: Robot? { robots.first { $0.id == selectedID } }
    var canSend: Bool { connected && robot?.online == true && robot?.playing == false && !busy && !sending &&
        !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && draft.utf16.count <= 4000 }

    private var credential: Pairing?
    private var session: URLSession?
    private var socket: URLSessionWebSocketTask?
    private var periodic: Task<Void, Never>?
    private var refreshing = false
    private var generation = UUID()
    private var retryMessage: (text: String, robot: String, id: String)?
    private var revision = ""
    private var archiveURL: URL {
        URL.applicationSupportDirectory.appending(path: "conversation.json")
    }
    private func binding(_ pairing: Pairing) -> String {
        SHA256.hash(data: Data(pairing.token.utf8)).map { String(format: "%02x",$0) }.joined()
    }
    #if DEBUG
    enum PreviewState { case conversation, offline, pairing }
    init(preview state: PreviewState) {
        guard state != .pairing else { return }
        paired = true
        connected = state == .conversation
        let date = Date.now.addingTimeInterval(-240)
        lastSync = date
        let time = date.ISO8601Format(.iso8601.year().month().day().time(includingFractionalSeconds: true).timeZone(separator: .omitted))
        messages = [
            ChatMessage(id: "1", role: "user", content: "MiniMate，陪我练一下今天的演示。",
                        createdAt: time, source: "iPhone"),
            ChatMessage(id: "2", role: "assistant", content: "好。先用一句话介绍你的作品，我来当观众。",
                        createdAt: time, source: nil)
        ]
        if connected {
            let device = Robot(id: "preview", name: "MiniMate", applied: "SPEAKING",
                               audio: "playing", online: true, stopPending: false)
            robots = [device]
            selectedID = device.id
        }
    }
    #endif

    init() {
        guard let pairing = Vault.read() else { return }
        install(pairing)
        if let data = try? Data(contentsOf: archiveURL), let archive = try? JSONDecoder().decode(Archive.self,from:data),
           archive.binding == binding(pairing) {
            messages = archive.messages; lastSync = archive.synced; revision = archive.revision
        }
    }
    private func install(_ pairing: Pairing) {
        credential = pairing; paired = true
        session = PinnedSession.make(pairing.origin,pairing.pin)
    }
    private func request(_ path: String, pairing: Pairing, body: [String:String]? = nil) throws -> URLRequest {
        var req = URLRequest(url: pairing.origin.appending(path:path))
        req.setValue("Bearer "+pairing.token,forHTTPHeaderField:"Authorization")
        req.timeoutInterval = body == nil ? 5 : 165
        if let body {
            req.httpMethod = "POST"; req.setValue("application/json",forHTTPHeaderField:"Content-Type")
            req.httpBody = try JSONEncoder().encode(body)
        }
        return req
    }
    private func checked(_ req: URLRequest, session: URLSession) async throws -> Data {
        let (data,response) = try await session.data(for:req)
        guard let http = response as? HTTPURLResponse else { throw CompanionError("未收到 Mac 响应。") }
        guard (200..<300).contains(http.statusCode) else {
            let msg = try? JSONDecoder().decode(ResponseNote.self,from:data).error
            throw ServerError(status:http.statusCode,message:msg ?? "Mac 暂时无法完成请求。")
        }
        return data
    }
    func pair(_ text: String) async {
        guard !pairingNow else { return }
        pairingNow = true; defer { pairingNow = false }
        do {
            let ticket = try Invitation.read(text)
            let client = PinnedSession.make(ticket.origin,ticket.pin)
            defer { client.finishTasksAndInvalidate() }
            var req = URLRequest(url:ticket.origin.appending(path:"pair"))
            req.httpMethod = "POST"; req.timeoutInterval = 10
            req.setValue("application/json",forHTTPHeaderField:"Content-Type")
            req.httpBody = try JSONEncoder().encode(["code":ticket.code,"label":UIDevice.current.name])
            struct Reply: Decodable { let token: String }
            let data = try await checked(req,session:client)
            let saved = Pairing(origin:ticket.origin,pin:ticket.pin,token:try JSONDecoder().decode(Reply.self,from:data).token)
            try Vault.save(saved)
            clearState(); install(saved); start()
        } catch { note = error.localizedDescription }
    }
    func start() {
        guard paired, periodic == nil else { return }
        periodic = Task {
            while !Task.isCancelled {
                await refresh()
                try? await Task.sleep(for:.seconds(4))
            }
        }
    }
    func pause() {
        periodic?.cancel(); periodic = nil
        socket?.cancel(with:.goingAway,reason:nil); socket = nil; connected = false
    }
    private func subscribe(_ pairing: Pairing,_ session: URLSession) {
        guard socket == nil, periodic != nil else { return }
        var url = URLComponents(url:pairing.origin.appending(path:"events"),resolvingAgainstBaseURL:false)!
        url.scheme = "wss"
        var req = URLRequest(url:url.url!)
        req.setValue("Bearer "+pairing.token,forHTTPHeaderField:"Authorization")
        let stream = session.webSocketTask(with:req)
        socket = stream; stream.resume()
        Task {
            do { while socket === stream { _ = try await stream.receive(); await refresh() } } catch {}
            if socket === stream { socket = nil }
        }
    }
    func refresh() async {
        guard !refreshing, let pairing = credential, let session else { return }
        refreshing = true
        let stamp = generation
        defer { if generation == stamp { refreshing = false } }
        do {
            var req = try request("snapshot",pairing:pairing)
            req.setValue(revision,forHTTPHeaderField:"X-MiniMate-Revision")
            let data = try await checked(req,session:session)
            let snap = try JSONDecoder().decode(Snapshot.self,from:data)
            guard stamp == generation, !Task.isCancelled else { return }
            if let changed = snap.messages {
                let date = Date()
                let archive = Archive(binding:binding(pairing),messages:changed,synced:date,revision:snap.revision)
                try FileManager.default.createDirectory(at:archiveURL.deletingLastPathComponent(),withIntermediateDirectories:true)
                try JSONEncoder().encode(archive).write(to:archiveURL,options:[.atomic,.completeFileProtection])
                var file = archiveURL, values = URLResourceValues(); values.isExcludedFromBackup = true
                try file.setResourceValues(values)
                messages = changed; revision = snap.revision
            }
            if let prefs = snap.preferences { preferences = prefs }
            if let entries = snap.memories { memories = entries }
            robots = snap.devices; busy = snap.busy; connected = true; lastSync = Date()
            if !robots.contains(where:{$0.id == selectedID}) { selectedID = (robots.first(where: { $0.online }) ?? robots.first)?.id ?? "" }
            subscribe(pairing,session)
        } catch {
            guard stamp == generation, !Task.isCancelled else { return }
            connected = false
            if let denied = error as? ServerError {
                if denied.status == 401 { forget() }
                note = denied.message
            } else if !(error is URLError) { note = error.localizedDescription }
        }
    }
    func command(stop: Bool = false) async {
        guard let pairing = credential, let session, let robot, robot.online, connected,
              stop || canSend else { return }
        let stamp = generation
        let text = draft
        if !stop { sending = true }
        defer { if !stop && stamp == generation { sending = false } }
        do {
            var body = ["action":stop ? "stop":"message","id":robot.id]
            if !stop {
                if retryMessage?.text != text || retryMessage?.robot != robot.id {
                    retryMessage = (text,robot.id,UUID().uuidString)
                }
                body["text"] = text; body["requestId"] = retryMessage?.id
            }
            let data = try await checked(try request("command",pairing:pairing,body:body),session:session)
            guard stamp == generation else { return }
            if !stop { retryMessage = nil; if draft == text { draft = "" } }
            note = (try? JSONDecoder().decode(ResponseNote.self,from:data).warning) ?? ""
        } catch { if stamp == generation { note = error.localizedDescription } }
        await refresh()
    }
    func loadOptions() async {
        guard let pairing = credential, connected, let session else { return }
        let stamp = generation
        do {
            let req = try request("command", pairing: pairing, body: ["action":"options"])
            let data = try await checked(req, session: session)
            guard stamp == generation else { return }
            options = try JSONDecoder().decode(SettingOptions.self, from: data)
        } catch { if stamp == generation { note = error.localizedDescription } }
    }
    @discardableResult
    func change(_ action: String, _ fields: [String:String]) async -> Bool {
        guard connected, !changingSettings, let pairing = credential, let session else { return false }
        let stamp = generation
        changingSettings = true
        defer { if stamp == generation { changingSettings = false } }
        do {
            var body = fields
            body["action"] = action
            let req = try request("command", pairing: pairing, body: body)
            _ = try await checked(req, session: session)
            guard stamp == generation else { return false }
            if action == "preference", let key = fields["key"] { preferences[key] = fields["value"] }
            await refresh()
            return true
        } catch {
            if stamp == generation { note = error.localizedDescription }
            return false
        }
    }
    private func clearState() {
        preferences = [:]; memories = []; options = nil; changingSettings = false
        pause(); generation = UUID(); refreshing = false; sending = false
        session?.invalidateAndCancel(); session = nil; credential = nil
        try? FileManager.default.removeItem(at:archiveURL)
        paired = false; robots = []; selectedID = ""; messages = []; lastSync = nil
        draft = ""; retryMessage = nil; revision = ""; busy = false; note = ""
    }
    func forget() { clearState(); Vault.clear() }
}
