import SwiftUI

@main
struct MiniMateApp: App {
    @AppStorage(AppLanguage.preferenceKey) private var language = AppLanguage.chinese
    @StateObject private var model = Companion()
    @Environment(\.scenePhase) private var phase
    var body: some Scene {
        WindowGroup {
            Home().environmentObject(model)
                .environment(\.locale,language.locale)
                .onAppear { model.start() }
                .onChange(of:phase) { _, value in
                    if value == .active { model.start() }
                    if value == .background { model.pause() }
                }
        }
    }
}

struct Home: View {
    @AppStorage(AppLanguage.preferenceKey) private var language = AppLanguage.chinese
    @EnvironmentObject private var model: Companion
    @State private var scan = false
    @State private var disconnect = false
    @FocusState private var editing: Bool
    private let accent = Color(red:0.02, green:0.40, blue:0.34)

    var body: some View {
        NavigationStack {
            Group {
                if model.paired { conversation } else {
                    VStack(spacing:22) {
                        Image(systemName:"iphone.and.arrow.forward").font(.system(size:48)).foregroundStyle(accent)
                        Text("连接你的 MiniMate").font(.title2.bold())
                        Text("让 iPhone 和 Mac 连接同一 Wi-Fi，在电脑网页点「连接手机」。")
                            .multilineTextAlignment(.center).foregroundStyle(.secondary)
                        Button { scan = true } label: { Label("扫码配对",systemImage:"qrcode.viewfinder") }
                            .buttonStyle(.borderedProminent).disabled(model.pairingNow)
                        if model.pairingNow { ProgressView("正在连接 Mac") }
                    }.padding(32)
                }
            }
            .navigationTitle("MiniMate")
            .toolbar {
                ToolbarItem(placement:.topBarLeading) {
                    Menu {
                        LanguagePicker()
                    } label: { Label(language == .chinese ? "中文" : "EN",systemImage:"globe").labelStyle(.titleAndIcon) }
                    .accessibilityIdentifier("languageMenu")
                }
                ToolbarItemGroup(placement:.topBarTrailing) {
                NavigationLink {
                    Expressions()
                } label: { Label("表情预览", systemImage:"face.smiling") }
                NavigationLink {
                    SettingsPage()
                } label: { Label("设置", systemImage:"slider.horizontal.3") }.accessibilityIdentifier("settingsLink")
                if model.paired {
                    Menu {
                        if model.robots.count > 1 {
                            Picker("设备",selection:$model.selectedID) {
                                ForEach(model.robots) { Text($0.name).tag($0.id) }
                            }
                        }
                        Button("移除本机配对",role:.destructive) { disconnect = true }
                    } label: { Label("连接设置",systemImage:"ellipsis.circle") }
                }
                }
            }
            .safeAreaInset(edge:.bottom) {
                if !model.note.isEmpty {
                    HStack { Text(verbatim:language.text(model.note)).font(.footnote); Spacer()
                        Button("关闭") { model.note = "" }
                    }.padding().background(.regularMaterial)
                }
            }
        }
        .tint(accent)
        .confirmationDialog("移除配对并删除此 iPhone 上的对话副本？",isPresented:$disconnect) {
            Button("移除配对",role:.destructive) { model.forget() }
        }
        .sheet(isPresented:$scan) {
            NavigationStack {
                Scanner { value in
                    scan = false; Task { await model.pair(value) }
                } onError: { message in scan = false; model.note = message }
                .navigationTitle("扫描 Mac 上的配对码").navigationBarTitleDisplayMode(.inline)
                .toolbar { Button("关闭") { scan = false } }
            }
        }
    }

    private var conversation: some View {
        VStack(alignment:.leading,spacing:0) {
            HStack {
                Circle().fill(model.connected ? accent : Color.gray).frame(width:8,height:8)
                Text(verbatim:language.text(model.connected ? "Mac 已连接" : "Mac 未连接")).font(.subheadline.weight(.medium))
                Spacer()
                if model.connected {
                    Text(verbatim:model.robot.map { language.device($0.name,online:$0.online) } ?? language.text("尚未关联机器人"))
                        .font(.caption).foregroundStyle(.secondary)
                }
            }.padding(.horizontal).padding(.vertical,8)
            if !model.connected, let synced = model.lastSync {
                Text(verbatim:language.text("上次同步")+" "+language.timestamp(synced))
                    .font(.caption).foregroundStyle(.secondary).padding(.horizontal).padding(.bottom,8)
            }
            Divider()
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing:14) {
                        if model.messages.isEmpty {
                            Text("还没有对话记录").font(.callout).foregroundStyle(.secondary).padding(.vertical,48)
                        }
                        ForEach(model.messages) { m in
                            let mine = m.role == "user"
                            VStack(alignment:.leading,spacing:5) {
                                HStack {
                                    Text(verbatim:language.text(mine ? (m.source == "iPhone" ? "你 · iPhone" : "你") : "MiniMate")).bold()
                                    if let date = try? Date(m.createdAt,strategy:.iso8601.year().month().day().time(includingFractionalSeconds:true).timeZone(separator:.omitted)) {
                                        Text(verbatim:language.timestamp(date))
                                    }
                                }.font(.caption2).foregroundStyle(.secondary)
                                Text(m.content).textSelection(.enabled)
                            }
                            .padding(12).background(mine ? accent.opacity(0.10) : Color(uiColor:.secondarySystemBackground),
                                                     in:RoundedRectangle(cornerRadius:15))
                            .frame(maxWidth:.infinity,alignment:mine ? .trailing : .leading).id(m.id)
                        }
                    }.padding()
                }.defaultScrollAnchor(.bottom)
                .onChange(of:model.messages.last?.id) { _, id in if let id { proxy.scrollTo(id,anchor:.bottom) } }
            }
            Divider()
            if let robot = model.robot, model.connected, robot.online, robot.playing || robot.stopPending || model.busy || model.sending {
                HStack {
                    Text(verbatim:language.text(robot.stopPending ? "等待机器人确认停止" : robot.audio == "playing" ? "正在播报" : "正在处理"))
                    Spacer()
                    Button("停止",role:.destructive) { Task { await model.command(stop:true) } }.disabled(robot.stopPending)
                }.font(.subheadline).padding(.horizontal).padding(.top,8)
            }
            HStack(alignment:.bottom) {
                TextField("给 MiniMate 发消息",text:$model.draft,axis:.vertical)
                    .lineLimit(1...5).focused($editing).padding(10).background(Color(uiColor:.secondarySystemBackground),in:RoundedRectangle(cornerRadius:12))
                Button { editing = false; Task { await model.command() } } label: {
                    Image(systemName:"arrow.up.circle.fill").font(.system(size:34))
                }.accessibilityLabel("发送").disabled(!model.canSend)
            }.padding()
        }
    }
}

#if DEBUG
#Preview("在线对话") {
    Home().environmentObject(Companion(preview: .conversation))
}

#Preview("离线历史") {
    Home().environmentObject(Companion(preview: .offline))
}

#Preview("扫码配对") {
    Home().environmentObject(Companion(preview: .pairing))
}
#endif
