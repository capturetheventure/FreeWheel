// Takes the place of FreeWheel's own main.swift in a copy of the app, and does what a
// rider or macOS would: it reads what from its input, a line each. That way the tests need
// no permission to control the computer, which a stranger's Mac wouldn't give them.
import AppKit

/// Each one once: on macOS 15 a row of buttons lists the same ones twice.
func buttons(in view: NSView?) -> [NSButton] {
    guard let view else { return [] }
    var seen = Set<ObjectIdentifier>()
    return view.subviews.flatMap { ($0 as? NSButton).map { [$0] } ?? buttons(in: $0) }
        .filter { seen.insert(ObjectIdentifier($0)).inserted }
}

func texts(in view: NSView?) -> [String] {
    guard let view else { return [] }
    return view.subviews.flatMap { ($0 as? NSTextField).map { [$0.stringValue] } ?? texts(in: $0) }
}

/// The dialog if there is one, otherwise the small window.
var window: NSWindow? { NSApp.modalWindow ?? NSApp.windows.first { $0.title == "FreeWheel" } }

/// A dialog looks whether it was closed after each event, and a real click is one.
func wake() {
    NSApp.postEvent(NSEvent.otherEvent(
        with: .applicationDefined, location: .zero, modifierFlags: [], timestamp: 0,
        windowNumber: 0, context: nil, subtype: 0, data1: 0, data2: 0)!, atStart: false)
}

func does(_ line: String) -> String {
    let words = line.split(separator: " ", maxSplits: 1).map(String.init)
    let rest = words.count > 1 ? words[1] : ""
    switch words.first {
    case "look":
        guard let window, window.isVisible else { return "nothing" }
        let names = buttons(in: window.contentView).filter { !$0.isHidden }.map(\.title)
        return (texts(in: window.contentView) + names).joined(separator: " | ")
    case "press":
        guard let button = buttons(in: window?.contentView).first(where: { $0.title == rest })
        else { return "no button" }
        button.performClick(nil)
        wake()
    case "return":  // what the Return key does
        let first = buttons(in: window?.contentView).first { $0.keyEquivalent == "\r" }
        guard let first else { return "no button" }
        first.performClick(nil)
        wake()
    case "close":
        window?.performClose(nil)
    case "quit":  // Cmd+Q, or in the Dock
        NSApp.terminate(nil)
    case "log-out":  // as macOS asks at the end of a session
        let quit = NSAppleEventDescriptor(
            eventClass: fourLetters("aevt"), eventID: fourLetters("quit"),
            targetDescriptor: .currentProcess(), returnID: -1, transactionID: 0)
        quit.setAttribute(
            NSAppleEventDescriptor(enumCode: fourLetters("rlgo")), forKeyword: fourLetters("why?"))
        do { try quit.sendEvent(options: .noReply, timeout: 1) } catch { return "\(error)" }
    case "picture":
        guard let view = window?.contentView?.superview,
            let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds)
        else { return "no window" }
        view.cacheDisplay(in: view.bounds, to: bitmap)
        try! bitmap.representation(using: .png, properties: [:])!
            .write(to: URL(fileURLWithPath: rest))
    default:
        return "what?"
    }
    return "done"
}

Thread.detachNewThread {
    while let line = readLine() {
        onMain {
            let said = does(line).replacingOccurrences(of: "\n", with: " ")
            FileHandle.standardOutput.write(Data("DRIVER \(said)\n".utf8))
        }
    }
}

let app = App()
NSApplication.shared.setActivationPolicy(.regular)
NSApplication.shared.delegate = app
NSApplication.shared.run()
