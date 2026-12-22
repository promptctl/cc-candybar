import Foundation
import JavaScriptCore

// [LAW:single-enforcer] The renderer owns both the statusline and the panels'
// fitted views. Only its run loop touches JavaScriptCore, including callbacks.
// Keep the run loop alive between requests for the VM's deferred work.
final class TerminalRenderer {
    typealias Notify = (String, @escaping () -> Void) -> Void

    private let loop = CFRunLoopGetCurrent()!
    private let socket: FileHandle
    private let writes = DispatchQueue(label: "cc-candybar.renderer-writes")
    private var pendingWriteBytes = 0
    private let fail: (String) -> Void
    private var engine: JSValue!

    private init(socket: FileHandle, failed: @escaping (String) -> Void) {
        self.socket = socket
        fail = { reason in DispatchQueue.main.async { failed(reason) } }
    }

    static func start(folder: URL, socket: FileHandle, notify: @escaping Notify,
                      failed: @escaping (String) -> Void, ready: @escaping (TerminalRenderer) -> Void) {
        Thread.detachNewThread {
            Thread.current.name = "cc-candybar.renderer"
            Thread.current.qualityOfService = .userInitiated
            let renderer = TerminalRenderer(socket: socket, failed: failed)
            do {
                try autoreleasepool { try renderer.load(folder, notify: notify) }
                RunLoop.current.add(NSMachPort(), forMode: .default)
                DispatchQueue.main.async { ready(renderer) }
                RunLoop.current.run()
            } catch { renderer.fail(error.localizedDescription) }
        }
    }

    func submit(_ action: @escaping () -> Void) {
        CFRunLoopPerformBlock(loop, CFRunLoopMode.defaultMode.rawValue) { autoreleasepool { action() } }
        CFRunLoopWakeUp(loop)
    }

    private func load(_ folder: URL, notify: @escaping Notify) throws {
        guard let context = JSContext() else { throw LocationFailure("Cannot create renderer context") }
        let log: @convention(block) (String) -> Void = { fputs("WebKit renderer: " + $0 + "\n", stderr) }
        context.setObject(log, forKeyedSubscript: "terminalLog" as NSString)
        for name in ["terminal-engine.js", "renderer.js"] {
            let url = folder.appendingPathComponent(name)
            context.evaluateScript(try String(contentsOf: url, encoding: .utf8), withSourceURL: url)
            try check(context)
        }
        // Panel samples use performance.timeOrigin + performance.now().
        let origin = Date().timeIntervalSince1970 - ProcessInfo.processInfo.systemUptime
        let now: @convention(block) () -> Double = { (origin + ProcessInfo.processInfo.systemUptime) * 1000 }
        let send: @convention(block) (String) -> Void = { [weak self] line in self?.write(line) }
        let changed: @convention(block) (String, JSValue) -> Void = { [weak self] text, done in
            DispatchQueue.main.async {
                notify(text) {
                    self?.submit { done.call(withArguments: []) }
                }
            }
        }
        let ended: @convention(block) (String) -> Void = { [weak self] reason in self?.fail(reason) }
        engine = context.globalObject.invokeMethod("openTerminal", withArguments: [send, changed, now, ended])
        try check(context)
        guard engine?.isObject == true else { throw LocationFailure("Missing terminal renderer") }
    }

    private func check(_ context: JSContext) throws {
        if let error = context.exception {
            context.exception = nil
            throw LocationFailure(error.toString() ?? "Renderer script failed")
        }
    }

    func receive(_ bytes: Data) throws {
        let line = String(decoding: bytes, as: UTF8.self)
        guard line.utf8.elementsEqual(bytes) else { throw LocationFailure("Invalid UTF-8 renderer line") }
        engine.invokeMethod("receive", withArguments: [line])
        try check(engine.context)
    }

    func query(_ text: String, reply: @escaping (Any?, String?) -> Void) {
        submit {
            do {
                let value = self.engine.invokeMethod("query", withArguments: [text])
                try self.check(self.engine.context)
                let answer = value?.toString()
                DispatchQueue.main.async { reply(answer, nil) }
            } catch { DispatchQueue.main.async { reply(nil, error.localizedDescription) } }
        }
    }

    private func write(_ line: String) {
        let bytes = line.utf8
        guard !bytes.contains(10) else {
            return fail("Outbound renderer line contains a raw LF (\(bytes.count) bytes)")
        }
        guard bytes.count <= windowLineLimit else {
            return fail("Outbound renderer line exceeds 16 MiB (\(bytes.count) bytes)")
        }
        var data = Data(bytes)
        data.append(10)
        // A peer that stops reading cannot retain unlimited output.
        guard pendingWriteBytes + data.count <= 2 * (windowLineLimit + 1) else {
            return fail("Renderer socket output backlog exceeded 32 MiB")
        }
        pendingWriteBytes += data.count
        writes.async { [data] in
            do {
                try self.socket.write(contentsOf: data)
                self.submit { self.pendingWriteBytes -= data.count }
            } catch { self.fail(error.localizedDescription) }
        }
    }
}
