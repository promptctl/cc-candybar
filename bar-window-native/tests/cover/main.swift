import AppKit

// A different executable owns this ordinary foreground window. Closing the
// parent's pipe removes it, including when the parent exits unexpectedly.
guard CommandLine.arguments.count == 2 else {exit(EX_USAGE)}
TestDisplay.requireIsolated()
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let panel = NSPanel(contentRect: NSRectFromString(CommandLine.arguments[1]),
                    styleMask:[.borderless,.nonactivatingPanel], backing:.buffered,defer:false)
panel.hidesOnDeactivate = false
panel.isOpaque = true
panel.backgroundColor = .black
panel.level = .normal
panel.orderFrontRegardless()
DispatchQueue.global().async {
    _ = FileHandle.standardInput.readDataToEndOfFile()
    exit(EXIT_SUCCESS)
}
withExtendedLifetime(panel) { app.run() }
