import SwiftUI
import WebKit

enum Expression: String, CaseIterable, Identifiable {
    case idle = "IDLE", listening = "LISTENING", thinking = "THINKING", speaking = "SPEAKING"
    case happy = "HAPPY", curious = "CURIOUS", sleep = "SLEEP", offline = "OFFLINE"
    var id: Self { self }
    var title: String {
        switch self {
        case .idle: "待机"
        case .listening: "聆听"
        case .thinking: "思考"
        case .speaking: "说话"
        case .happy: "开心"
        case .curious: "好奇"
        case .sleep: "休息"
        case .offline: "离线"
        }
    }
}

// Both clients ship the same canvas renderer, including timing and reduced-motion poses.
struct AnimatedFace: UIViewRepresentable {
    let face: Expression
    final class Coordinator: NSObject, WKNavigationDelegate {
        var desired: Expression = .idle
        var shown: Expression?
        var loaded = false
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            loaded = true; show(in:webView)
        }
        func show(in webView: WKWebView) {
            guard loaded, desired != shown else { return }
            shown = desired
            webView.callAsyncJavaScript("window.face.setState(state)", arguments:["state":desired.rawValue],
                                        in:nil, in:.page, completionHandler:nil)
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame:.zero,configuration:config)
        view.navigationDelegate = context.coordinator
        view.isOpaque = false; view.backgroundColor = .black; view.scrollView.isScrollEnabled = false
        let script = Bundle.main.url(forResource:"face",withExtension:"js").flatMap { try? String(contentsOf:$0,encoding:.utf8) } ?? ""
        view.loadHTMLString("""
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
        <style>*{margin:0}html,body,main,canvas{width:100%;height:100%;display:block;background:#101010}</style>
        <main><canvas></canvas></main><script type="module">
        \(script)
        window.face=createFace(document.querySelector('main'));
        </script>
        """,baseURL:nil)
        return view
    }
    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.desired = face; context.coordinator.show(in:view)
    }
}

struct Expressions: View {
    @AppStorage(AppLanguage.preferenceKey) private var language = AppLanguage.chinese
    @EnvironmentObject var model: Companion
    @State private var preview: Expression?
    private var actual: Expression {
        guard model.connected, let d = model.robot, d.online else { return .offline }
        return Expression(rawValue:d.applied) ?? .idle
    }
    var body: some View {
        ScrollView {
            VStack(alignment:.leading,spacing:18) {
                AnimatedFace(face:preview ?? actual).aspectRatio(16/9,contentMode:.fit)
                    .clipShape(RoundedRectangle(cornerRadius:18)).accessibilityLabel(language.text("表情")+": "+language.text((preview ?? actual).title))
                HStack {
                    Text(verbatim:language.text(preview == nil ? "实机":"预览")+" · "+language.text((preview ?? actual).title)).font(.headline)
                    Spacer()
                    if preview != nil { Button("跟随实机") { preview = nil } }
                }
                LazyVGrid(columns:Array(repeating:GridItem(.flexible()),count:3),spacing:10) {
                    ForEach(Expression.allCases) { item in
                        Button { preview = item } label: {
                            Text(verbatim:language.text(item.title)).frame(maxWidth:.infinity,minHeight:30)
                        }.buttonStyle(.bordered).tint(item == preview ? .accentColor : .secondary)
                    }
                }
                if let d = model.robot {
                    LabeledContent(d.name,value:language.text(actual.title))
                    Button("发送到机器人") {
                        guard let preview else { return }
                        Task { if await model.change("face",["id":d.id,"face":preview.rawValue]) { self.preview = nil } }
                    }.buttonStyle(.borderedProminent)
                        .disabled(!model.connected || !d.online || d.playing || model.busy || model.changingSettings || preview == nil || preview == .offline)
                }
            }.padding()
        }.navigationTitle("表情预览")
    }
}
