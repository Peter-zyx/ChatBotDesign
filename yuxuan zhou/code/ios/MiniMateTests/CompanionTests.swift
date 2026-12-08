import XCTest
import CoreImage
import WebKit
import SwiftUI
@testable import MiniMate

final class CompanionTests: XCTestCase {
    func testInvitationRequiresPinnedHTTPS() {
        let hex = String(repeating:"a",count:64)
        let ticket = "{\"v\":1,\"origin\":\"https://mini.local:8789\",\"pin\":\"\(hex)\",\"code\":\"\(hex)\"}"
        XCTAssertNoThrow(try Invitation.read(ticket))
        XCTAssertThrowsError(try Invitation.read(ticket.replacingOccurrences(of:"https:",with:"http:")))
        XCTAssertThrowsError(try Invitation.read(ticket.replacingOccurrences(of:hex,with:"x")))
        XCTAssertThrowsError(try Invitation.read(ticket.replacingOccurrences(of:"mini.local",with:"user@mini.local")))
    }

    @MainActor
    func testBundledFaceRendersHappyExpression() async throws {
        let controller = UIHostingController(rootView: AnimatedFace(face:.happy))
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene:scene)
        window.rootViewController = controller
        window.isHidden = false
        defer { window.isHidden = true }
        func webView(in view: UIView) -> WKWebView? {
            if let web = view as? WKWebView { return web }
            return view.subviews.compactMap { webView(in:$0) }.first
        }
        var pixels = 0
        for _ in 0..<60 {
            if let web = webView(in:controller.view),
               let count = try? await web.evaluateJavaScript("""
               (() => {
                 if (!window.face) return 0;
                 const c=document.querySelector('canvas');
                 return c.getContext('2d').getImageData(0,0,c.width,c.height).data.filter((v,i)=>i%4===3 && v>0).length;
               })()
               """) as? Int {
                pixels = count
                if pixels > 0 { break }
            }
            try await Task.sleep(for:.milliseconds(100))
        }
        XCTAssertGreaterThan(pixels,0)
    }

    #if targetEnvironment(simulator)
    @MainActor
    func testMacPairSendSyncAndOfflineRelaunch() async throws {
        guard let endpoint = ProcessInfo.processInfo.environment["MINIMATE_IOS_FIXTURE"], let base = URL(string:endpoint),
              base.host == "127.0.0.1" else { throw XCTSkip("Run with the isolated Mac fixture.") }
        guard Vault.read() == nil else { throw XCTSkip("Preserving the simulator's existing pairing.") }
        func fixture(_ path: String) async throws -> Data {
            let (data,response) = try await URLSession.shared.data(from:base.appending(path:path))
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode,200)
            return data
        }
        struct QR: Decodable { let image: String }
        let image = try JSONDecoder().decode(QR.self,from:try await fixture("invite")).image
        let bytes = try XCTUnwrap(Data(base64Encoded:String(image.split(separator:",")[1])))
        let bitmap = try XCTUnwrap(CIImage(data:bytes))
        let detector = try XCTUnwrap(CIDetector(ofType:CIDetectorTypeQRCode,context:nil,options:nil))
        let code = try XCTUnwrap((detector.features(in:bitmap).first as? CIQRCodeFeature)?.messageString)
        let model = Companion()
        defer { model.forget() }
        var fake = try XCTUnwrap(JSONSerialization.jsonObject(with:Data(code.utf8)) as? [String:Any])
        fake["pin"] = String(repeating:"0",count:64)
        await model.pair(String(decoding:try JSONSerialization.data(withJSONObject:fake),as:UTF8.self))
        XCTAssertFalse(model.paired,"Wrong certificate fingerprint must fail")
        await model.pair(code)
        XCTAssertTrue(model.paired,model.note)
        guard model.paired else { return }
        for _ in 0..<80 where !model.connected { try await Task.sleep(for:.milliseconds(100)) }
        XCTAssertTrue(model.connected,model.note)
        XCTAssertTrue(model.messages.contains { $0.content == "Desktop seed" })
        await model.loadOptions()
        XCTAssertEqual(model.options?.models.first?.id,"test")
        func change(_ name: String,_ fields: [String:String]) async throws {
            let saved = await model.change(name,fields)
            XCTAssertTrue(saved,model.note)
        }
        for (key,value) in [("reasoning","medium"),("voice","neural:bm_george"),("voiceRate","0.95")] {
            try await change("preference",["key":key,"value":value])
        }
        let prefs = try JSONDecoder().decode([String:String].self,from:try await fixture("webSettings"))
        XCTAssertEqual(prefs["reasoning"],"medium")
        _ = try await fixture("webChange")
        try await change("wakeSettings",["id":model.selectedID,"name":"Atlas","greeting":""])
        try await change("memorySave",["content":"Fixture memory"])
        try await change("face",["id":model.selectedID,"face":"HAPPY"])
        for _ in 0..<50 where model.robot?.applied != "HAPPY" { try await Task.sleep(for:.milliseconds(100)) }
        await model.refresh()
        XCTAssertEqual(model.robot?.applied,"HAPPY")
        XCTAssertEqual(model.robot?.wakeName,"Atlas")
        XCTAssertEqual(model.preferences["webSearch"],"off")
        let memory = try XCTUnwrap(model.memories.first { $0.content=="Fixture memory" })
        try await change("memoryDelete",["entryId":memory.id])
        model.draft = "Phone input"
        XCTAssertTrue(model.canSend)
        await model.command()
        XCTAssertTrue(model.draft.isEmpty,model.note)
        let history = String(decoding:try await fixture("webHistory"),as:UTF8.self)
        XCTAssertTrue(history.contains("Phone input") && history.contains("iPhone"))
        struct Used: Decodable { let reasoning,voice: String; let search: Bool; let speed: Double }
        let used = try JSONDecoder().decode(Used.self,from:try await fixture("usedSettings"))
        XCTAssertEqual(used.reasoning,"medium"); XCTAssertFalse(used.search)
        XCTAssertEqual(used.voice,"bm_george"); XCTAssertEqual(used.speed,0.95)
        await model.command(stop:true)
        _ = try await fixture("webReply")
        for _ in 0..<30 where !model.messages.contains(where:{$0.content == "Desktop update"}) {
            try await Task.sleep(for:.milliseconds(100))
        }
        XCTAssertTrue(model.messages.contains { $0.content == "Desktop update" },"WebSocket update should arrive before periodic polling")
        model.pause()
        _ = try await fixture("halt")
        let offline = Companion()
        XCTAssertTrue(offline.paired)
        XCTAssertEqual(offline.messages,model.messages)
        XCTAssertNotNil(offline.lastSync)
        offline.draft = "Offline draft"
        await offline.refresh()
        XCTAssertFalse(offline.connected)
        XCTAssertFalse(offline.canSend)
        await offline.command()
        XCTAssertEqual(offline.draft,"Offline draft")
    }
    #endif
}
