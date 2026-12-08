import SwiftUI

struct SavedMemory: Codable, Identifiable { let id, content: String }
struct ModelChoice: Decodable, Identifiable { let id, name: String }
struct VoiceChoice: Decodable { let value, name: String }
struct SettingOptions: Decodable {
    let models: [ModelChoice]
    let voices: [VoiceChoice]
    let accountLabel: String?
    let sttReady: Bool?
}

struct SettingsPage: View {
    @AppStorage(AppLanguage.preferenceKey) private var language = AppLanguage.chinese
    @EnvironmentObject var model: Companion
    @State private var wakeName = ""
    @State private var greeting = ""
    @State private var edit: SavedMemory?
    @State private var deleting: SavedMemory?
    @State private var showingEditor = false
    @State private var memoryText = ""
    private var locked: Bool { !model.connected || model.changingSettings }
    private var wakeStamp: [String] { [model.selectedID, model.robot?.wakeName ?? "", model.robot?.wakeGreeting ?? ""] }

    private func preference(_ key: String,_ fallback: String) -> Binding<String> {
        Binding(get:{ model.preferences[key] ?? fallback },set:{ value in
            Task { await model.change("preference",["key":key,"value":value]) }
        })
    }
    private func picker(_ title: String,_ key: String,_ fallback: String,_ items: [(String,String)]) -> some View {
        Picker(LocalizedStringKey(title),selection:preference(key,fallback)) {
            ForEach(items,id:\.0) { item in Text(verbatim:(key == "model" && !item.0.isEmpty) || item.0.hasPrefix("system:") ? item.1 : language.text(item.1)).tag(item.0) }
        }
    }
    var body: some View {
        Form {
            Section { LanguagePicker().pickerStyle(.segmented) } header: { Text("界面语言") }
            Section("连接与模型") {
                LabeledContent("Mac",value:language.text(model.connected ? (model.options?.accountLabel ?? "已连接") : "未连接"))
                if let ready = model.options?.sttReady, model.connected {
                    LabeledContent("本地语音识别",value:language.text(ready ? "已就绪" : "尚未就绪"))
                }
                picker("对话模型","model","",[("","账户默认")] + (model.options?.models.map { ($0.id,$0.name) } ?? []))
                picker("回复方式","reasoning","low",[("low","快速对话"),("medium","标准思考")])
                Toggle("允许联网搜索",isOn:Binding(get:{model.preferences["webSearch"] != "off"},set:{ on in
                    Task { await model.change("preference",["key":"webSearch","value":on ? "on":"off"]) }
                }))
            }.disabled(locked)
            Section("声音偏好") {
                picker("播放位置","audioOutput","auto",[("auto","机器人扬声器"),("computer","Mac 扬声器")])
                picker("音色","voice","neural:bm_fable",[("neural:bm_fable","Fable"),("neural:bm_george","George"),("","系统自动")] +
                       (model.options?.voices.map { ($0.value,$0.name) } ?? []))
                picker("语速","voiceRate","1",[("0.9","舒缓"),("0.95","稍慢"),("1","自然"),("1.1","轻快")])
                picker("机器人音量","robotVolume","0.25",[("0.12","12%"),("0.25","25%"),("0.4","40%")])
                Button("试听声音") {
                    Task { await model.change("previewVoice",["id":model.selectedID]) }
                }.disabled(model.robot?.online != true || model.robot?.playing == true || model.busy)
            }.disabled(locked)
            if let d = model.robot {
                Section("机器人与唤醒") {
                    Picker("设备",selection:$model.selectedID) {
                        ForEach(model.robots) { Text(verbatim:language.device($0.name,online:$0.online)).tag($0.id) }
                    }
                    TextField("英文唤醒名",text:$wakeName).textInputAutocapitalization(.words).autocorrectionDisabled()
                    TextField("唤醒应答（留空关闭）",text:$greeting,axis:.vertical)
                    Button("保存唤醒设置") {
                        Task { await model.change("wakeSettings",["id":d.id,"name":wakeName.trimmingCharacters(in:.whitespaces),"greeting":greeting]) }
                    }.disabled(model.busy || d.handsFree == true || wakeName.isEmpty || (wakeName == d.wakeName && greeting == d.wakeGreeting))
                    Toggle("免按键对话",isOn:Binding(get:{ d.handsFree == true },set:{ on in
                        Task { await model.change("handsFree",["id":d.id,"value":on ? "on":"off"]) }
                    })).disabled(d.handsFree != true && (!d.online || d.wifiMic != true || model.busy))
                }.disabled(locked)
            }
            Section("长期记忆") {
                ForEach(model.memories) { entry in
                    Button(entry.content) { edit = entry; memoryText = entry.content; showingEditor = true }
                        .swipeActions { Button("删除",role:.destructive) { deleting = entry } }
                }
                Button("添加记忆") { edit = nil; memoryText = ""; showingEditor = true }
            }.disabled(locked || model.busy)
        }
        .navigationTitle("设置")
        .task(id:model.connected) { if model.connected { await model.loadOptions() } }
        .onChange(of:wakeStamp,initial:true) { _, v in wakeName = v[1]; greeting = v[2] }
        .sheet(isPresented:$showingEditor) {
            NavigationStack {
                Form {
                    TextField("记忆内容",text:$memoryText,axis:.vertical).lineLimit(3...8)
                    if let edit { Button("删除记忆",role:.destructive) { showingEditor = false; deleting = edit } }
                }.navigationTitle(language.text(edit == nil ? "添加记忆":"编辑记忆"))
                .toolbar {
                    ToolbarItem(placement:.cancellationAction) { Button("取消") { showingEditor = false } }
                    ToolbarItem(placement:.confirmationAction) {
                        Button("保存") { Task {
                            var b = ["content":memoryText]
                            if let edit { b["entryId"] = edit.id }
                            if await model.change("memorySave",b) { showingEditor = false }
                        }}.disabled(locked || memoryText.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || memoryText.utf16.count > 600)
                    }
                }
            }
        }
        .alert("删除这条记忆及包含原文的对话？",isPresented:Binding(get:{deleting != nil},set:{ if !$0 { deleting = nil } }),presenting:deleting) { entry in
            Button("取消",role:.cancel) {}
            Button("删除",role:.destructive) { Task { await model.change("memoryDelete",["entryId":entry.id]) } }
        }
    }
}
