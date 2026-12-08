import XCTest

final class LanguageTests: XCTestCase {
    func testSwitchPersistsAndWorksBeforePairing() {
        let app = XCUIApplication()
        app.launch()
        let settings = app.buttons["settingsLink"]
        XCTAssertTrue(settings.waitForExistence(timeout:10))
        settings.tap()
        let picker = app.segmentedControls["interfaceLanguage"]
        let wasEnglish = picker.buttons["English"].isSelected
        defer {
            app.terminate(); app.launch(); app.buttons["settingsLink"].tap()
            app.segmentedControls["interfaceLanguage"].buttons[wasEnglish ? "English" : "中文"].tap()
        }
        picker.buttons["English"].tap()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout:5))
        XCTAssertTrue(app.staticTexts["Play audio on"].exists)
        app.terminate(); app.launch()
        XCTAssertTrue(app.buttons["Expressions"].waitForExistence(timeout:5))
        app.buttons["Expressions"].tap()
        XCTAssertTrue(app.buttons["Happy"].exists)
        app.navigationBars.buttons.element(boundBy:0).tap()
        app.buttons["settingsLink"].tap()
        app.segmentedControls["interfaceLanguage"].buttons["中文"].tap()
        XCTAssertTrue(app.navigationBars["设置"].waitForExistence(timeout:5))
        XCTAssertTrue(app.staticTexts["播放位置"].exists)
    }
}
