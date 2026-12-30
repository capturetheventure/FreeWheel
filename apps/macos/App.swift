// FreeWheel.app itself: the icon in the Dock, the small window, and the bridge, which it
// starts and which does all the rest. The window says what the bridge tells it to, and tells the
// bridge which button was pressed (bridge/window_mac.py has the lines they exchange).
//
// The bridge is a program of its own, so that nothing here can hold up a ride. macOS counts
// it as a part of this app, and asks for Bluetooth in the name of FreeWheel.

import AppKit

let stoppedTitle = "FreeWheel has stopped because of an error"
let margin: CGFloat = 20

final class Bridge {
    private let process = Process()
    private let toIt = Pipe()
    private let fromIt = Pipe()

    /// Both are called on the main thread, also while a dialog is open.
    func start(heard: @escaping ([String: Any]) -> Void, ended: @escaping (Int32) -> Void) throws {
        let python = Bundle.main.resourceURL!.appendingPathComponent("python/bin/freewheel")
        process.executableURL = python
        // `-I` keeps the user's own Python packages and settings out, `-B` its own notes: a
        // single new file in the app, and macOS would call it damaged.
        process.arguments = ["-I", "-B", "-X", "utf8", "-m", "bridge.app"]
            + CommandLine.arguments.dropFirst().filter { !$0.hasPrefix("-psn_") }
        var environment = ProcessInfo.processInfo.environment
        environment["FREEWHEEL_WINDOW"] = "1"
        process.environment = environment
        process.standardInput = toIt
        process.standardOutput = fromIt
        try process.run()

        // Always read, whatever the window is busy with: the bridge must never wait for it.
        Thread.detachNewThread { [process, fromIt] in
            var rest = Data()
            while case let data = fromIt.fileHandleForReading.availableData, !data.isEmpty {
                rest.append(data)
                while let end = rest.firstIndex(of: UInt8(ascii: "\n")) {
                    let line = rest[rest.startIndex..<end]
                    rest = Data(rest[rest.index(after: end)...])
                    if let told = try? JSONSerialization.jsonObject(with: line) as? [String: Any] {
                        onMain { heard(told) }
                    } else {  // for a terminal, such as `--help`
                        try? FileHandle.standardOutput.write(contentsOf: line + Data("\n".utf8))
                    }
                }
            }
            process.waitUntilExit()
            let crashed = process.terminationReason == .uncaughtSignal
            let status = crashed ? 128 + process.terminationStatus : process.terminationStatus
            onMain { ended(status) }
        }
    }

    func say(_ word: String) {
        try? toIt.fileHandleForWriting.write(contentsOf: Data((word + "\n").utf8))
    }

    /// It saves the ride and lets go of the trainer first.
    func stop() {
        if process.isRunning { process.terminate() }
    }
}

/// Not `DispatchQueue.main`: that waits until an open dialog is closed.
func onMain(_ work: @escaping () -> Void) {
    CFRunLoopPerformBlock(CFRunLoopGetMain(), CFRunLoopMode.commonModes.rawValue, work)
    CFRunLoopWakeUp(CFRunLoopGetMain())
}

final class App: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let bridge = Bridge()
    private var window: NSWindow!
    private let label = NSTextField(wrappingLabelWithString: "")
    private let row = NSStackView()
    private var names: [String] = []
    private var shown = false

    private var alert: NSAlert?
    private var complained = false
    /// macOS waits for an answer before it logs out or shuts down.
    private var macWaits = false
    private var stopping = false
    private var ended: Int32?
    private var signals: [DispatchSourceSignal] = []
    private var activity: NSObjectProtocol?

    func applicationDidFinishLaunching(_: Notification) {
        makeMenu()
        makeWindow()
        // macOS slows down apps that nobody looks at. This one belongs to a ride.
        activity = ProcessInfo.processInfo.beginActivity(
            options: .userInitiatedAllowingIdleSystemSleep, reason: "A trainer may be connected")
        signal(SIGPIPE, SIG_IGN)
        for number in [SIGTERM, SIGHUP, SIGINT] {
            signal(number, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
            source.setEventHandler { [unowned self] in self.stop() }
            source.resume()
            signals.append(source)
        }
        do {
            try bridge.start(heard: hear, ended: bridgeEnded)
        } catch {
            tell("FreeWheel can't start", "\(error.localizedDescription)\n\nDownload it again.")
            exit(1)
        }
    }

    // MARK: What the bridge says

    private func hear(_ told: [String: Any]) {
        if let alert = told["alert"] as? [String], alert.count == 2 {
            tell(alert[0], alert[1])
        } else if let text = told["text"] as? String, let buttons = told["buttons"] as? [[String]] {
            show(text, buttons.filter { $0.count == 2 })
        }
    }

    private func show(_ text: String, _ buttons: [[String]]) {
        label.stringValue = text
        if buttons.map({ $0[0] }) != names {
            names = buttons.map { $0[0] }
            row.arrangedSubviews.forEach { $0.removeFromSuperview() }
            // The first is the one to expect. On a Mac that one is at the right.
            for (n, button) in buttons.enumerated().reversed() {
                let view = NSButton(title: button[1], target: self, action: #selector(pressed))
                view.tag = n
                view.keyEquivalent = n == 0 ? "\r" : ""
                row.addArrangedSubview(view)
            }
        }
        if !shown {
            shown = true
            window.center()
            window.makeKeyAndOrderFront(nil)
            bridge.say("shown")
        }
    }

    private func bridgeEnded(_ status: Int32) {
        ended = status
        // It waits inside the dialog, which can't close before it has its answer.
        if macWaits { return leave() }
        if alert != nil {
            // About something that went wrong: it is there to be read. Any other is over.
            if status == 0 { NSApp.abortModal() }
            return
        }
        // 2 is a wrong option, which only a terminal can give.
        if status != 0, status != 2, !complained, !stopping {
            tell(stoppedTitle, "If a ride was on, it is saved at the next start.\n\n"
                + "The log is in ~/Library/Logs/FreeWheel")
        }
        leave()
    }

    private func leave() {
        guard let ended else { return }
        if macWaits, ended == 0 { return NSApp.reply(toApplicationShouldTerminate: true) }
        exit(ended)
    }

    private func tell(_ title: String, _ text: String) {
        try? FileHandle.standardError.write(contentsOf: Data("\(title)\n\n\(text)\n".utf8))
        complained = true
        if alert != nil { return }
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = text
        self.alert = alert
        // Otherwise an open dialog would keep the Mac from logging out.
        alert.window.preventsApplicationTerminationWhenModal = false
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
        self.alert = nil
        leave()
    }

    // MARK: What the rider does

    @objc private func pressed(_ button: NSButton) {
        if names.indices.contains(button.tag) { bridge.say(names[button.tag]) }
    }

    @objc private func openPage() { bridge.say("open") }

    func windowShouldClose(_: NSWindow) -> Bool {
        bridge.say("close")
        return false  // it stays until the bridge has ended
    }

    /// Opened again, or its icon in the Dock was clicked.
    func applicationShouldHandleReopen(_: NSApplication, hasVisibleWindows _: Bool) -> Bool {
        bridge.say("open")
        return true
    }

    func applicationShouldTerminate(_: NSApplication) -> NSApplication.TerminateReply {
        if ended != nil { return .terminateNow }
        // Logging out, restarting and shutting down give a reason. Nobody is asked then: the
        // ride is saved.
        let event = NSAppleEventManager.shared().currentAppleEvent
        let reason = event?.attributeDescriptor(forKeyword: fourLetters("why?"))
        if let reason, ![0, fourLetters("quia")].contains(reason.enumCodeValue) {
            macWaits = true
            stop()
            return .terminateLater
        }
        // The same as with the button in the window: it may have to ask about a ride.
        bridge.say("quit")
        window.makeKeyAndOrderFront(nil)
        return .terminateCancel
    }

    private func stop() {
        stopping = true
        bridge.stop()
    }

    // MARK: Drawing

    private func makeWindow() {
        window = NSWindow(
            contentRect: .zero, styleMask: [.titled, .closable, .miniaturizable],
            backing: .buffered, defer: true)
        window.title = "FreeWheel"
        window.isReleasedWhenClosed = false
        window.isRestorable = false
        window.delegate = self
        label.isSelectable = false
        row.orientation = .horizontal
        row.spacing = 12
        let content = NSView()
        for view in [label, row] {
            view.translatesAutoresizingMaskIntoConstraints = false
            content.addSubview(view)
        }
        NSLayoutConstraint.activate([
            // Always as large, whatever it says: two lines, and a row of buttons.
            content.widthAnchor.constraint(equalToConstant: 360),
            label.heightAnchor.constraint(greaterThanOrEqualToConstant: 34),
            label.topAnchor.constraint(equalTo: content.topAnchor, constant: margin),
            label.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: margin),
            label.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -margin),
            row.topAnchor.constraint(equalTo: label.bottomAnchor, constant: margin),
            row.heightAnchor.constraint(greaterThanOrEqualToConstant: 24),
            row.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -margin),
            row.bottomAnchor.constraint(equalTo: content.bottomAnchor, constant: -margin),
        ])
        window.contentView = content
    }

    private func makeMenu() {
        let bar = NSMenu()
        func menu(_ title: String, _ items: [NSMenuItem]) {
            let holder = NSMenuItem()
            holder.submenu = NSMenu(title: title)
            items.forEach { holder.submenu!.addItem($0) }
            bar.addItem(holder)
        }
        func item(_ title: String, _ action: Selector, _ key: String = "") -> NSMenuItem {
            NSMenuItem(title: title, action: action, keyEquivalent: key)
        }
        let open = item("Open Page", #selector(openPage), "o")
        open.target = self
        menu("FreeWheel", [
            item("About FreeWheel", #selector(NSApplication.orderFrontStandardAboutPanel(_:))),
            .separator(),
            open,
            .separator(),
            item("Hide FreeWheel", #selector(NSApplication.hide(_:)), "h"),
            .separator(),
            item("Quit FreeWheel", #selector(NSApplication.terminate(_:)), "q"),
        ])
        menu("Window", [
            item("Close", #selector(NSWindow.performClose(_:)), "w"),
            item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"),
        ])
        NSApp.mainMenu = bar
    }
}

func fourLetters(_ text: String) -> OSType {
    text.utf8.reduce(0) { $0 << 8 + OSType($1) }
}
