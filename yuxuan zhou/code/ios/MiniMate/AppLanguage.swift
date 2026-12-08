import SwiftUI

enum AppLanguage: String, CaseIterable {
    case chinese = "zh-Hans", english = "en"
    static let preferenceKey = "minimate.interfaceLanguage"
    var locale: Locale { Locale(identifier:rawValue) }

    func text(_ key: String) -> String {
        guard let url = Bundle.main.url(forResource:rawValue,withExtension:"lproj"),
              let bundle = Bundle(url:url) else { return key }
        return bundle.localizedString(forKey:key,value:key,table:nil)
    }

    func device(_ name: String, online: Bool) -> String {
        name + " · " + text(online ? "在线" : "离线")
    }

    func timestamp(_ value: Date) -> String {
        value.formatted(Date.FormatStyle(date:.abbreviated,time:.shortened).locale(locale))
    }
}

struct LanguagePicker: View {
    @AppStorage(AppLanguage.preferenceKey) private var language = AppLanguage.chinese
    var body: some View {
        Picker("界面语言",selection:$language) {
            Text(verbatim:"中文").tag(AppLanguage.chinese)
            Text(verbatim:"English").tag(AppLanguage.english)
        }
        .accessibilityIdentifier("interfaceLanguage")
    }
}
