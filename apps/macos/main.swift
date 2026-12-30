import AppKit

// In a file of its own, so that the tests can start the same app with another one.
let app = App()
NSApplication.shared.setActivationPolicy(.regular)
NSApplication.shared.delegate = app
NSApplication.shared.run()
