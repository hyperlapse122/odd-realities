import XCTest

enum ExampleNavigation {
    private struct NavigationError: LocalizedError {
        let errorDescription: String?
    }

    private static let primaryLabels = [
        "ai": "Talk tab", "apps": "Library tab", "more": "Gear tab",
    ]
    private static let detailTitles = [
        "devices": "Devices", "tools": "Tools", "status": "Status", "settings": "Settings", "console": "Console", "info": "Info",
    ]

    static func matches(_ identifier: String) -> Bool {
        guard identifier.hasPrefix("tab-") else { return false }
        let id = String(identifier.dropFirst(4))
        return primaryLabels[id] != nil || detailTitles[id] != nil
    }

    static func nativeTab(_ app: XCUIApplication, id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(
            format: "identifier == %@ OR label == %@",
            "tab-\(id)", primaryLabels[id] ?? ""
        )).firstMatch
    }

    static func backButton(_ app: XCUIApplication) -> XCUIElement {
        let navigationButton = app.navigationBars.firstMatch.buttons.firstMatch
        return navigationButton.exists ? navigationButton : app.buttons["Back"].firstMatch
    }

    static func tap(_ app: XCUIApplication, id: String, timeout: TimeInterval = 10) throws {
        try leaveTask(app, timeout: timeout)
        let menu = app.descendants(matching: .any).matching(identifier: "screen-more").firstMatch
        let more = nativeTab(app, id: "more")
        let detailTitle = detailTitles[id]
        if detailTitle != nil, app.descendants(matching: .any)["screen-\(id)"].exists { return }

        for key in detailTitles.keys {
            if app.descendants(matching: .any)["screen-\(key)"].exists {
                let back = backButton(app)
                if back.exists {
                    try press(back, label: nil, timeout: timeout)
                } else {
                    let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5))
                    edge.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.5)))
                }
                try wait(menu, description: "Gear overview after Back", timeout: timeout)
                break
            }
        }

        if let detailTitle {
            if !menu.exists {
                try press(more, label: primaryLabels["more"], timeout: timeout)
                try wait(menu, description: "Gear overview", timeout: timeout)
            }
            let row = app.buttons.matching(identifier: "tab-\(id)").firstMatch
            let gear = app.scrollViews.firstMatch
            for _ in 0..<4 {
                if row.isHittable { break }
                gear.swipeUp()
            }
            if !row.isHittable {
                for _ in 0..<4 {
                    if row.isHittable { break }
                    gear.swipeDown()
                }
            }
            try press(row, label: "\(detailTitle) tab", timeout: timeout)
            try wait(app.descendants(matching: .any)["screen-\(id)"], description: detailTitle, timeout: timeout)
        } else if id == "more" {
            if !menu.exists {
                try press(more, label: primaryLabels["more"], timeout: timeout)
            }
            try wait(menu, description: "Gear overview", timeout: timeout)
        } else {
            let item = nativeTab(app, id: id)
            try wait(item, description: "tab \(id)", timeout: timeout)
            if !item.isSelected {
                try press(item, label: primaryLabels[id], timeout: timeout)
            }
            if id == "apps" {
                let index = app.descendants(matching: .any)["screen-title-apps"]
                if !index.exists && backButton(app).exists {
                    try press(backButton(app), label: nil, timeout: timeout)
                }
                try wait(index, description: "Apps index", timeout: timeout)
            }
        }
    }

    static func leaveTask(_ app: XCUIApplication, timeout: TimeInterval = 10) throws {
        let back = app.descendants(matching: .any).matching(identifier: "task-back").firstMatch
        guard back.exists else { return }
        try press(back, label: nil, timeout: timeout)
        guard back.waitForNonExistence(timeout: timeout) else {
            throw NavigationError(errorDescription: "Task page stayed open after Back")
        }
    }

    static func isCollapsed(_ toggle: XCUIElement) -> Bool {
        toggle.label.hasPrefix("Expand ") || toggle.label.components(separatedBy: CharacterSet.alphanumerics.inverted).contains("Show")
            || toggle.staticTexts["Show"].exists
    }

    private static func wait(_ element: XCUIElement, description: String, timeout: TimeInterval) throws {
        guard element.exists || element.waitForExistence(timeout: timeout) else {
            throw NavigationError(errorDescription: "Missing \(description)")
        }
    }

    private static func press(_ element: XCUIElement, label: String?, timeout: TimeInterval) throws {
        try wait(element, description: label ?? "Back button", timeout: timeout)
        if let label, element.label != label {
            throw NavigationError(errorDescription: "Expected \(label), found \(element.label)")
        }
        guard element.isHittable, element.isEnabled else {
            throw NavigationError(errorDescription: "Cannot tap \(label ?? "Back button")")
        }
        element.tap()
    }
}

final class ExampleShellUITests: XCTestCase {
    private struct TabExpectation {
        let id: String
        let title: String
    }

    private let bundleIdentifier = "com.oddrealities.example"

    private let tabs: [TabExpectation] = [
        TabExpectation(id: "devices", title: "Devices"),
        TabExpectation(id: "status", title: "Status"),
        TabExpectation(id: "ai", title: "Even AI"),
        TabExpectation(id: "apps", title: "Library"),
        TabExpectation(id: "tools", title: "Tools"),
        TabExpectation(id: "settings", title: "Settings"),
        TabExpectation(id: "console", title: "Console"),
        TabExpectation(id: "info", title: "Info"),
    ]

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    private func element(_ app: XCUIApplication, identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    private func attachScreenshot(_ app: XCUIApplication, name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func attachTree(_ app: XCUIApplication, name: String) {
        let attachment = XCTAttachment(string: app.debugDescription)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func attachStep(_ app: XCUIApplication, id: String) {
        attachTree(app, name: "ios-step-\(id)-tree")
        attachScreenshot(app, name: "ios-step-\(id)-screenshot")
        print("[flow] step-\(id)")
    }

    private func waitForLabel(
        _ app: XCUIApplication,
        identifier: String,
        containing expected: String,
        timeout: TimeInterval = 30,
        scrollAttempts: Int = 0,
        file: StaticString = #filePath,
        line: UInt = #line
    ) -> XCUIElement {
        let start = Date()
        let deadline = start.addingTimeInterval(timeout)
        var scrolls = 0
        while Date() < deadline {
            let el = element(app, identifier: identifier)
            if el.exists && el.label.contains(expected) {
                return el
            }
            if scrollAttempts > 0 && scrolls < scrollAttempts {
                let elapsed = Date().timeIntervalSince(start)
                if elapsed > Double(scrolls + 1) * 2.0 {
                    app.swipeUp()
                    scrolls += 1
                    usleep(250_000)
                }
            }
            usleep(200_000)
        }
        let el = element(app, identifier: identifier)
        XCTAssertTrue(el.exists, "Missing element \(identifier)", file: file, line: line)
        XCTAssertTrue(
            el.label.contains(expected),
            "Element \(identifier) label '\(el.label)' does not contain '\(expected)'",
            file: file,
            line: line
        )
        return el
    }

    /// Waits for any element whose label contains `expected`, such as one Raw log entry.
    private func waitForAnyLabel(
        _ app: XCUIApplication,
        containing expected: String,
        timeout: TimeInterval = 30,
        file: StaticString = #filePath,
        line: UInt = #line
    ) {
        let match = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", expected))
            .firstMatch
        XCTAssertTrue(match.waitForExistence(timeout: timeout), "No element label contains '\(expected)'", file: file, line: line)
    }

    private func tapButton(
        _ app: XCUIApplication,
        identifier: String,
        timeout: TimeInterval = 20,
        file: StaticString = #filePath,
        line: UInt = #line
    ) {
        let el = element(app, identifier: identifier)
        XCTAssertTrue(el.waitForExistence(timeout: timeout), "Missing button \(identifier)", file: file, line: line)
        var attempts = 0
        while !el.isHittable && attempts < 5 {
            app.swipeUp()
            attempts += 1
            usleep(250_000)
        }
        var downAttempts = 0
        while !el.isHittable && downAttempts < 5 {
            app.swipeDown()
            downAttempts += 1
            usleep(250_000)
        }
        XCTAssertTrue(el.isHittable, "Button \(identifier) is not hittable", file: file, line: line)
        el.tap()
    }

    private func tapTab(_ app: XCUIApplication, id: String) {
        XCTAssertNoThrow(try ExampleNavigation.tap(app, id: id, timeout: 25))
    }

    private func runVerticalFlow(_ app: XCUIApplication) {
        tapTab(app, id: "devices")
        XCTAssertTrue(element(app, identifier: "screen-title-devices").waitForExistence(timeout: 25), "Missing Devices screen")
        tapButton(app, identifier: "backend-card-toggle")
        _ = waitForLabel(app, identifier: "backend-value", containing: "Backend: renode")
        _ = waitForLabel(app, identifier: "executes-firmware-value", containing: "Executes firmware: true")

        tapButton(app, identifier: "action-devices-start-scan")
        _ = waitForLabel(app, identifier: "scan-status", containing: "Scan: scanning")
        let connectG2Right = element(app, identifier: "action-devices-connect-g2")
        XCTAssertTrue(connectG2Right.waitForExistence(timeout: 25), "Scan did not list G2 right")
        XCTAssertTrue(element(app, identifier: "device-card-g2_r").exists, "Missing G2 right device card")
        attachStep(app, id: "scan")

        connectG2Right.tap()
        _ = waitForLabel(app, identifier: "link-state-g2_r", containing: "G2 right: ready")
        tapTab(app, id: "status")
        tapButton(app, identifier: "g2-status-details-toggle")
        _ = waitForLabel(app, identifier: "state-g2-auth", containing: "G2 auth: authenticated")
        _ = waitForLabel(app, identifier: "state-g2-time", containing: "G2 time sync: synced")
        _ = waitForLabel(app, identifier: "state-g2-settings", containing: "Brightness: 50")
        attachStep(app, id: "g2-auth")

        tapTab(app, id: "devices")
        let connectG2Left = element(app, identifier: "action-devices-connect-g2-left")
        XCTAssertTrue(connectG2Left.waitForExistence(timeout: 15), "Missing G2 left connect button")
        connectG2Left.tap()
        _ = waitForLabel(app, identifier: "link-state-g2_l", containing: "G2 left: ready")
        tapTab(app, id: "status")
        _ = waitForLabel(app, identifier: "state-g2-l", containing: "G2 left: ready")
        attachStep(app, id: "g2-left")

        tapTab(app, id: "devices")
        let connectRing = element(app, identifier: "action-devices-connect-ring")
        XCTAssertTrue(connectRing.waitForExistence(timeout: 15), "Missing Ring R1 connect button")
        connectRing.tap()
        _ = waitForLabel(app, identifier: "link-state-r1", containing: "Ring R1: ready")
        tapTab(app, id: "status")
        tapButton(app, identifier: "g2-status-details-toggle")
        tapButton(app, identifier: "r1-status-details-toggle")
        tapButton(app, identifier: "log-card-toggle")
        _ = waitForLabel(app, identifier: "state-r1-pair", containing: "R1 pair: paired")
        _ = waitForLabel(app, identifier: "state-r1-time", containing: "R1 time sync: synced")
        _ = waitForLabel(app, identifier: "state-g2-binding", containing: "R1 to G2 binding: available")
        _ = waitForLabel(app, identifier: "state-r1-bond", containing: "R1 OS bond:")
        attachStep(app, id: "r1-paired")

        tapButton(app, identifier: "action-dashboard-g2-send-time-sync")
        _ = waitForLabel(app, identifier: "state-g2-time", containing: "G2 time sync: synced")
        waitForAnyLabel(app, containing: "G2_TIME_SYNC_RX")
        attachStep(app, id: "g2-time")

        tapButton(app, identifier: "g2-brightness")
        _ = waitForLabel(app, identifier: "state-g2-settings", containing: "Brightness: 80")
        tapButton(app, identifier: "g2-silent")
        _ = waitForLabel(app, identifier: "state-g2-settings", containing: "Silent: on")
        // A freshly booted lens reports no wear switch, so the first tap turns it on.
        tapButton(app, identifier: "g2-wear")
        _ = waitForLabel(app, identifier: "state-g2-settings", containing: "Wear: on")
        tapButton(app, identifier: "g2-wear")
        _ = waitForLabel(app, identifier: "state-g2-settings", containing: "Wear: off")
        waitForAnyLabel(app, containing: "G2_SETTING_INFO_RX")
        attachStep(app, id: "g2-settings")

        tapButton(app, identifier: "r1-time-sync")
        _ = waitForLabel(app, identifier: "state-r1-time", containing: "R1 time sync: synced")
        waitForAnyLabel(app, containing: "R1_TIME_SYNC_RX")
        attachStep(app, id: "r1-sync")

        _ = waitForLabel(app, identifier: "error-state", containing: "Error state: none", scrollAttempts: 4)
    }

    func testVisitsAllEightTabs() throws {
        let app = XCUIApplication(bundleIdentifier: bundleIdentifier)
        app.launch()

        runVerticalFlow(app)

        tapTab(app, id: "more")
        attachTree(app, name: "ios-more-tree")
        attachScreenshot(app, name: "ios-more-screenshot")

        for tab in tabs {
            tapTab(app, id: tab.id)

            let heading = element(app, identifier: "screen-title-\(tab.id)")
            XCTAssertTrue(heading.waitForExistence(timeout: 10), "Missing screen \(tab.id)")
            XCTAssertEqual(heading.label, tab.title, "Unexpected title for screen \(tab.id)")

            let task = [
                "tools": "tools-notifications-card",
                "settings": "settings-brightness",
            ][tab.id]
            if let task {
                tapButton(app, identifier: "\(task)-toggle")
                XCTAssertTrue(element(app, identifier: task).waitForExistence(timeout: 10), "Missing task \(task)")
                try ExampleNavigation.leaveTask(app)
                XCTAssertTrue(heading.waitForExistence(timeout: 10), "Missing \(tab.title) menu after Back")
            }

            attachTree(app, name: "ios-\(tab.id)-tree")
            attachScreenshot(app, name: "ios-\(tab.id)-screenshot")
        }

        let firmwareNote = element(app, identifier: "info-firmware-note")
        XCTAssertTrue(firmwareNote.waitForExistence(timeout: 5), "Missing firmware note on Info")
        XCTAssertTrue(
            firmwareNote.label.contains("Firmware is not bundled in this app."),
            "Firmware note must say firmware is not bundled: \(firmwareNote.label)"
        )
        XCTAssertTrue(
            firmwareNote.label.contains("official pinned URLs"),
            "Firmware note must mention official pinned URLs: \(firmwareNote.label)"
        )

        #if PLANT_FAILURE
        XCTAssertTrue(
            app.staticTexts["planted-failure-sentinel"].waitForExistence(timeout: 1),
            "PLANT_FAILURE control: planted sentinel must be absent"
        )
        #endif
    }
}
