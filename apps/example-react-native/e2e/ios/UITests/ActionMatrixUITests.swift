import XCTest

/// The iOS driver of `scripts/action-matrix.mjs`. It launches the installed Release app, then pulls
/// one UI command at a time from the host (`GET /next`) and answers each on `POST /result`, until the
/// host sends `done`. The host owns the bridge and every assertion; this test only taps, types and reads.
final class ActionMatrixUITests: XCTestCase {
    private struct Command: Decodable {
        let seq: Int
        let op: String
        let target: String?
        let text: String?
    }

    private let bundleIdentifier = "com.oddrealities.example"
    private let maxSwipesPerDirection = 8
    private var activeTask: String?

    override func setUpWithError() throws {
        continueAfterFailure = true
    }

    func testRouteGallery() throws {
        let app = XCUIApplication(bundleIdentifier: bundleIdentifier)
        app.launch()
        func capture(_ name: String, after id: String) throws {
            let view = element(app, id)
            guard view.exists || view.waitForExistence(timeout: 8) else {
                throw DriverError(description: "Missing \(id) on \(name)")
            }
            waitForRest(view)
            let attachment = XCTAttachment(screenshot: app.screenshot())
            attachment.name = "route-\(name)"
            attachment.lifetime = .keepAlways
            add(attachment)
        }
        try capture("home", after: "screen-home")
        try reveal(app, "connection-bar").tap()
        try capture("connection", after: "screen-connection")
        try reveal(app, "connection-close").tap()
        try ExampleNavigation.tap(app, id: "ai")
        try capture("talk", after: "screen-ai")
        try ExampleNavigation.tap(app, id: "apps")
        try capture("library", after: "screen-title-apps")
        for section in ["note", "transcribe", "conversate", "translate", "teleprompt", "navigation",
                        "quicklist", "dashboard", "image-hub", "terminal", "health-device", "firmware"] {
            try reveal(app, "apps-section-tab-\(section)").tap()
            try capture("library-\(section)", after: "apps-section-\(section)")
            app.navigationBars.firstMatch.buttons.firstMatch.tap()
        }
        try ExampleNavigation.tap(app, id: "more")
        try capture("gear", after: "screen-more")
        for id in ["devices", "status", "console", "info", "settings", "tools"] {
            try ExampleNavigation.tap(app, id: id)
            try capture(id, after: "screen-\(id)")
            let tasks: [String]
            switch id {
            case "settings":
                tasks = ["brightness", "display", "head", "wear", "button", "units", "advanced"]
            case "tools":
                tasks = ["notifications", "recent-notifications", "notification-settings", "whitelist",
                         "send-text", "storage", "translate", "notes", "quicklist", "briefing", "pairing", "bridge"]
            default:
                continue
            }
            for task in tasks {
                let prefix = id == "tools" ? "tools-\(task)-card" : "settings-\(task)"
                try reveal(app, "\(prefix)-toggle").tap()
                try capture("\(id)-\(task)", after: "task-back")
                try ExampleNavigation.leaveTask(app)
            }
        }
    }

    func testActionMatrix() throws {
        guard let base = ProcessInfo.processInfo.environment["MATRIX_DRIVER_URL"], let url = URL(string: base) else {
            throw XCTSkip("MATRIX_DRIVER_URL is not set; the action matrix host starts this test")
        }
        let app = XCUIApplication(bundleIdentifier: bundleIdentifier)
        app.launch()
        try ExampleNavigation.tap(app, id: "devices", timeout: 30)

        while true {
            let command = try next(url)
            if command.op == "done" {
                try post(url, ["seq": command.seq, "ok": true])
                return
            }
            var answer: [String: Any] = ["seq": command.seq]
            do {
                answer.merge(try execute(app, command)) { _, new in new }
                answer["ok"] = true
            } catch {
                answer["ok"] = false
                answer["error"] = "\(error)"
            }
            try post(url, answer)
        }
    }

    private struct DriverError: Error, CustomStringConvertible {
        let description: String
    }

    private let detailSections = [
        "action-dashboard-disconnect-g2": "g2-status-details",
        "action-dashboard-g2-retry-auth": "g2-status-details",
        "action-dashboard-g2-send-time-sync": "g2-status-details",
        "state-g2-auth": "g2-status-details",
        "state-g2-time": "g2-status-details",
        "action-dashboard-disconnect-ring": "r1-status-details",
        "action-devices-cancel-offline-pairing": "offline-pairing-card",
        "action-devices-start-offline-pairing": "offline-pairing-card",
        "offline-pairing-status": "offline-pairing-card",
        "action-settings-g2-set-auto-brightness": "settings-brightness",
        "action-settings-g2-set-brightness": "settings-brightness",
        "settings-brightness-input": "settings-brightness",
        "action-settings-g2-set-silent-mode": "settings-wear",
        "action-settings-g2-set-wear-detection": "settings-wear",
        "action-settings-g2-set-head-up": "settings-head",
        "action-settings-g2-set-head-up-calibration": "settings-head",
        "action-settings-g2-set-app-page": "settings-display",
        "action-settings-g2-set-x-coordinate": "settings-display",
        "action-settings-g2-set-y-coordinate": "settings-display",
        "settings-app-page-input": "settings-display",
        "settings-x-input": "settings-display",
        "settings-y-input": "settings-display",
        "action-settings-g2-set-dominant-hand": "settings-button",
        "action-settings-g2-set-shortcut-glasses": "settings-button",
        "action-settings-g2-set-shortcut-ring": "settings-button",
        "settings-unit-field": "settings-units",
        "settings-distance-field": "settings-units",
        "settings-time-field": "settings-units",
        "settings-date-field": "settings-units",
        "settings-temperature-field": "settings-units",
        "action-settings-g2-set-universe": "settings-units",
        "action-settings-g2-quick-restart": "settings-advanced",
        "action-settings-g2-restore-factory": "settings-advanced",
        "action-settings-g2-send-ring-info": "settings-advanced",
        "action-settings-g2-unpair-glasses": "settings-advanced",
        "action-settings-ring-unpair": "settings-advanced",
        "action-tools-send-sample-notification": "tools-notifications-card",
        "tools-notif-app": "tools-notifications-card",
        "tools-notif-title": "tools-notifications-card",
        "tools-notif-message": "tools-notifications-card",
        "tools-quick-notif-delivery": "tools-notifications-card",
        "tools-quick-notif-kakao": "tools-notifications-card",
        "tools-quick-notif-calendar": "tools-notifications-card",
        "tools-quick-notif-weather": "tools-notifications-card",
        "action-tools-is-notification-listener-enabled": "tools-notification-settings-card",
        "action-tools-update-notification-prefs": "tools-notification-settings-card",
        "action-tools-g2-reset-whitelist-apps": "tools-whitelist-card",
        "action-tools-g2-whitelist-apps": "tools-whitelist-card",
        "action-tools-clear-recent-notifications": "tools-recent-notifications-card",
        "action-tools-dismiss-notification": "tools-recent-notifications-card",
        "tools-recent-notifications-card": "tools-recent-notifications-card",
        "action-tools-mock-translate": "tools-translate-card",
        "tools-translation-result": "tools-translate-card",
        "action-tools-mock-add-note": "tools-notes-card",
        "action-tools-mock-delete-note": "tools-notes-card",
        "action-tools-mock-show-note": "tools-notes-card",
        "tools-note-body": "tools-notes-card",
        "action-tools-mock-add-quick-item": "tools-quicklist-card",
        "action-tools-mock-show-quicklist": "tools-quicklist-card",
        "action-tools-mock-toggle-quick-item": "tools-quicklist-card",
        "tools-quick-input": "tools-quicklist-card",
        "action-tools-mock-refresh-briefing": "tools-briefing-card",
        "action-tools-mock-show-briefing": "tools-briefing-card",
        "tools-weather-summary": "tools-briefing-card",
        "action-tools-send-text-to-glasses": "tools-send-text-card",
        "tools-bridge-unavailable": "tools-bridge-card",
        "tools-bridge-state": "tools-bridge-card",
        "action-tools-start-ble-bridge": "tools-bridge-card",
        "action-tools-stop-ble-bridge": "tools-bridge-card",
        "action-tools-g2-unpair-ring": "tools-pairing-card",
        "ai-session-card": "ai-session-settings",
        "action-ai-g2-even-ai-send-event": "ai-session-settings",
        "action-ai-g2-even-ai-set-voice-wake": "ai-session-settings",
        "action-ai-g2-even-ai-home": "ai-agents-card",
        "action-ai-g2-even-ai-select-agent": "ai-agents-card",
        "action-ai-g2-even-ai-send-agent-menu": "ai-agents-card",
        "ai-current-agent": "ai-agents-card",
        "action-ai-g2-even-ai-send-demo-skill": "ai-skill-card",
        "action-ai-g2-even-ai-confirm-skill": "ai-skill-card",
        "action-ai-g2-even-ai-cancel-skill": "ai-skill-card",
        "action-ai-g2-even-ai-skill-timeout": "ai-skill-card",
        "action-ai-g2-even-ai-suggestion-confirm": "ai-skill-card",
        "ai-skill-card": "ai-skill-card",
        "ai-skill-selected": "ai-skill-card",
        "action-ai-g2-even-ai-request-history": "ai-history-card",
        "action-ai-g2-even-ai-serve-local-history": "ai-history-card",
        "ai-history-status": "ai-history-card",
        "action-ai-g2-audio-start": "ai-mic-card",
        "action-ai-g2-audio-stop": "ai-mic-card",
        "action-ai-g2-reset-mic-pcm": "ai-mic-card",
        "ai-mic-card": "ai-mic-card",
        "ai-mic-disabled-reason": "ai-mic-card",
    ]

    private func execute(_ app: XCUIApplication, _ command: Command) throws -> [String: Any] {
        let target = command.target ?? ""
        if command.op == "tap", target.hasPrefix("apps-section-tab-") {
            let section = String(target.dropFirst("apps-section-tab-".count))
            if element(app, "apps-section-\(section)").exists { return [:] }
            try ExampleNavigation.tap(app, id: "apps")
            activeTask = nil
            try reveal(app, target).tap()
            guard element(app, "apps-section-\(section)").waitForExistence(timeout: 5) else {
                throw DriverError(description: "Library did not open \(section)")
            }
            return [:]
        }
        if ["tap", "type", "read"].contains(command.op), let section = detailSections[target] {
            if section.hasPrefix("tools-") || section.hasPrefix("settings-") {
                let back = element(app, "task-back")
                if activeTask != section {
                    try ExampleNavigation.leaveTask(app)
                    activeTask = nil
                    try reveal(app, "\(section)-toggle").tap()
                    guard back.waitForExistence(timeout: 10) else {
                        throw DriverError(description: "Task page did not open for \(section)")
                    }
                    activeTask = section
                }
            } else {
                let toggle = try reveal(app, "\(section)-toggle")
                if ExampleNavigation.isCollapsed(toggle) {
                    toggle.tap()
                    _ = element(app, target).waitForExistence(timeout: 1)
                }
            }
        }
        switch command.op {
        case "tap":
            if ExampleNavigation.matches(target) {
                try dismissKeyboard(app)
                let tab = String(target.dropFirst(4))
                if tab == "apps" && element(app, "screen-apps").exists { return [:] }
                if activeTask?.hasPrefix("\(tab)-") == true, element(app, "task-back").exists {
                    return [:]
                }
                try ExampleNavigation.tap(app, id: tab)
                activeTask = nil
                return [:]
            }
            if target.hasPrefix("picker-option:") {
                let label = String(target.dropFirst("picker-option:".count))
                let option = app.buttons.matching(NSPredicate(format: "label == %@", label)).firstMatch
                guard option.waitForExistence(timeout: 5) else {
                    throw DriverError(description: "Missing picker option \(label)")
                }
                option.tap()
                return [:]
            }
            let picker = target.hasSuffix("-field") ? String(target.dropLast("-field".count)) : target
            let el = try reveal(app, picker)
            guard el.isEnabled else { throw DriverError(description: "\(target) is disabled") }
            el.tap()
            return [:]
        case "type":
            let el = try reveal(app, target)
            // A tap on the far corner puts the caret after the last character, so the deletes clear
            // the whole field. It goes first: once the keyboard is up it may cover that corner.
            el.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.9)).tap()
            if !hasFocus(el) { el.tap() }
            // A field showing only its placeholder reports the placeholder as its value; deleting
            // that many characters from an empty field is harmless.
            if let current = el.value as? String, !current.isEmpty {
                el.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count))
            }
            let input = command.text ?? ""
            var remaining = input[...]
            while !remaining.isEmpty {
                let chunk = remaining.prefix(16)
                el.typeText(String(chunk))
                remaining = remaining.dropFirst(chunk.count)
            }
            if let typed = el.value as? String, typed != command.text ?? "" {
                throw DriverError(description: "\(target) input length \(typed.count), expected \(input.count)")
            }
            try dismissKeyboard(app)
            return [:]
        case "read":
            return try read(app, target)
        case "pickPhoto":
            // The system photo picker lists the newest photo first; its grid names are not localized.
            let grid = app.descendants(matching: .any)
                .matching(NSPredicate(format: "identifier == %@ OR label == %@", "PXGGridLayout-Group", "PXGGridLayout-Group"))
                .firstMatch
            let photo = grid.images.firstMatch
            guard photo.waitForExistence(timeout: 20) else { throw DriverError(description: "no photo in the picker grid") }
            photo.tap()
            guard grid.waitForNonExistence(timeout: 20) else { throw DriverError(description: "the photo picker stayed open") }
            return [:]
        case "screenshot":
            let screenshot = app.screenshot()
            let attachment = XCTAttachment(screenshot: screenshot)
            attachment.name = target
            attachment.lifetime = .keepAlways
            add(attachment)
            return ["png": screenshot.pngRepresentation.base64EncodedString()]
        default:
            throw DriverError(description: "unknown op \(command.op)")
        }
    }

    /// Return blurs a single-line field; a multiline field needs a tap on plain text, which the
    /// app's `keyboardShouldPersistTaps="handled"` scroll views pass to no control.
    private func dismissKeyboard(_ app: XCUIApplication) throws {
        guard app.keyboards.count > 0 else { return }
        let done = app.buttons["dismiss-field-keyboard"].firstMatch
        if done.isHittable {
            done.tap()
        } else {
            drag(app, by: -80)
        }
        guard app.keyboards.firstMatch.waitForNonExistence(timeout: 3) else {
            throw DriverError(description: "Keyboard still covers the screen after scrolling")
        }
    }

    private func hasFocus(_ el: XCUIElement) -> Bool {
        (el.value(forKey: "hasKeyboardFocus") as? Bool) ?? false
    }

    private func element(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    /// Reads one element from a single accessibility snapshot. A card (apps-section-*) is a leaf in
    /// the snapshot with its rows elsewhere in the tree, so an element without a label reads as the
    /// labels of the elements inside its frame, in tree order.
    private func read(_ app: XCUIApplication, _ identifier: String) throws -> [String: Any] {
        var nodes: [XCUIElementSnapshot] = []
        func collect(_ node: XCUIElementSnapshot) {
            nodes.append(node)
            node.children.forEach(collect)
        }
        collect(try app.snapshot())
        guard let node = nodes.first(where: { $0.identifier == identifier }) else { return [:] }
        if !node.label.isEmpty { return ["text": node.label, "enabled": node.isEnabled] }
        let frame = node.frame.insetBy(dx: -1, dy: -1)
        var labels: [String] = []
        for other in nodes where other !== node && !other.label.isEmpty && frame.contains(other.frame) {
            if labels.last != other.label { labels.append(other.label) }
        }
        return ["text": labels.joined(separator: " "), "enabled": node.isEnabled]
    }

    /// Scrolls the current screen until the element is hittable: down first, then back up.
    private func reveal(_ app: XCUIApplication, _ identifier: String) throws -> XCUIElement {
        let el = element(app, identifier)
        // waitForExistence takes about a second even when the element is already there.
        guard el.exists || el.waitForExistence(timeout: 10) else { throw DriverError(description: "missing element \(identifier)") }
        for swipe in 0..<(maxSwipesPerDirection * 3) {
            if el.isHittable {
                if swipe > 0 {
                    waitForRest(el)
                    // The fling can carry the element past the top while it settles.
                    guard el.isHittable else { continue }
                }
                // A hittable center can still leave the element's lower part under the tab bar,
                // where a tap on the far corner of a field would switch tabs.
                let hidden = el.frame.maxY - tabBarTop(app)
                if hidden <= 0 || el.frame.height >= tabBarTop(app) / 2 { return el }
                drag(app, by: -(hidden + 40))
                continue
            }
            if swipe < maxSwipesPerDirection { app.swipeUp() } else { app.swipeDown() }
        }
        guard el.isHittable else { throw DriverError(description: "\(identifier) is not hittable") }
        return el
    }

    /// A swipe flings the content, which keeps moving after `swipeUp` returns, and a tap on moving
    /// content only stops it. Waits until the element holds its place.
    private func waitForRest(_ el: XCUIElement) {
        var last = el.frame
        for _ in 0..<30 {
            Thread.sleep(forTimeInterval: 0.1)
            let now = el.frame
            if now == last { return }
            last = now
        }
    }

    private func tabBarTop(_ app: XCUIApplication) -> CGFloat {
        let tab = ExampleNavigation.nativeTab(app, id: "more")
        return tab.exists ? tab.frame.minY : app.frame.maxY
    }

    /// Scrolls the content by `points` (negative moves it up) without a fling.
    private func drag(_ app: XCUIApplication, by points: CGFloat) {
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: points)))
    }

    private func next(_ base: URL) throws -> Command {
        let data = try request(URLRequest(url: base.appendingPathComponent("next"), timeoutInterval: 600))
        return try JSONDecoder().decode(Command.self, from: data)
    }

    private func post(_ base: URL, _ body: [String: Any]) throws {
        var request = URLRequest(url: base.appendingPathComponent("result"), timeoutInterval: 30)
        request.httpMethod = "POST"
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        _ = try self.request(request)
    }

    private func request(_ request: URLRequest) throws -> Data {
        let done = DispatchSemaphore(value: 0)
        var result: Result<Data, Error> = .failure(DriverError(description: "no response"))
        URLSession.shared.dataTask(with: request) { data, _, error in
            result = error.map { .failure($0) } ?? .success(data ?? Data())
            done.signal()
        }.resume()
        done.wait()
        return try result.get()
    }
}
