import Foundation
import JavaScriptCore

struct RendererOutputBuffer {
    private(set) var bytes = Data()

    mutating func append(_ line: Data) throws {
        guard bytes.count + line.count <= 2 * (windowLineLimit + 1) else {
            throw LocationFailure("Renderer socket output backlog exceeded 32 MiB")
        }
        if bytes.isEmpty { bytes = line }
        else { bytes.append(line) }
    }

    mutating func discardWritten(_ count: Int) {
        if count == bytes.count {
            bytes = Data()
            return
        }
        bytes.removeFirst(count)
        // [LAW:locality-or-seam] Data slices retain the written prefix.
        // Copy only the unsent bytes once the written prefix can pay for it.
        if bytes.startIndex >= bytes.count {
            bytes = bytes.withUnsafeBytes { Data($0) }
        }
    }
}

// [LAW:single-enforcer] The renderer owns both the statusline and the panels'
// fitted views. Only its run loop touches JavaScriptCore, including callbacks.
// Keep the run loop alive between requests for the VM's deferred work.
final class TerminalRenderer {
    typealias Notify = (String, @escaping () -> Void) -> Void

    private let loop = CFRunLoopGetCurrent()!
    private let socket: FileHandle
    private let reader = WindowLineReader()
    private var descriptor: CFFileDescriptor!
    private var pending = RendererOutputBuffer()
    private let fail: (String) -> Void
    private var engine: JSValue!

    private init(socket: FileHandle, failed: @escaping (String) -> Void) {
        self.socket = socket
        fail = { reason in DispatchQueue.main.async { failed(reason) } }
    }

    static func start(folder: URL, socket: FileHandle, generation: String, notify: @escaping Notify,
                      failed: @escaping (String) -> Void, ready: @escaping (TerminalRenderer) -> Void) {
        Thread.detachNewThread {
            Thread.current.name = "cc-candybar.renderer"
            Thread.current.qualityOfService = .userInitiated
            let renderer = TerminalRenderer(socket: socket, failed: failed)
            do {
                try autoreleasepool { try renderer.load(folder, generation: generation, notify: notify) }
                try renderer.serve(ready)
            } catch { renderer.fail(error.localizedDescription) }
        }
    }

    // [LAW:single-enforcer] This run loop owns the socket in both directions.
    // A completed answer can go straight to the host without scheduling a
    // reader or writer on another thread. FileHandle still owns the fd.
    private func serve(_ ready: @escaping (TerminalRenderer) -> Void) throws {
        let fd = socket.fileDescriptor
        let flags = fcntl(fd, F_GETFL)
        guard flags >= 0, fcntl(fd, F_SETFL, flags | O_NONBLOCK) == 0 else {
            throw LocationFailure("Cannot configure renderer socket: " + String(cString: strerror(errno)))
        }
        var context = CFFileDescriptorContext(version: 0, info: Unmanaged.passUnretained(self).toOpaque(),
                                              retain: nil, release: nil, copyDescription: nil)
        descriptor = CFFileDescriptorCreate(nil, fd, false, { _, events, info in
            let renderer = Unmanaged<TerminalRenderer>.fromOpaque(info!).takeUnretainedValue()
            autoreleasepool { renderer.service(events) }
        }, &context)
        guard let descriptor else { throw LocationFailure("Cannot watch renderer socket") }
        defer { CFFileDescriptorInvalidate(descriptor) }
        guard let source = CFFileDescriptorCreateRunLoopSource(nil, descriptor, 0) else {
            throw LocationFailure("Cannot create renderer socket source")
        }
        CFRunLoopAddSource(loop, source, .defaultMode)
        CFFileDescriptorEnableCallBacks(descriptor, kCFFileDescriptorReadCallBack)
        DispatchQueue.main.async { ready(self) }
        withExtendedLifetime(self) { CFRunLoopRun() }
    }

    private func service(_ events: CFOptionFlags) {
        do {
            if events & kCFFileDescriptorWriteCallBack != 0 { try flush() }
            if events & kCFFileDescriptorReadCallBack != 0 {
                guard try reader.readChunk(socket.fileDescriptor, receive: receive) else {
                    throw LocationFailure("Renderer socket closed")
                }
                CFFileDescriptorEnableCallBacks(descriptor, kCFFileDescriptorReadCallBack)
            }
        } catch {
            CFRunLoopStop(loop)
            fail(error.localizedDescription)
        }
    }

    private func submit(_ action: @escaping () -> Void) {
        CFRunLoopPerformBlock(loop, CFRunLoopMode.defaultMode.rawValue) { autoreleasepool { action() } }
        CFRunLoopWakeUp(loop)
    }

    private func load(_ folder: URL, generation: String, notify: @escaping Notify) throws {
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
        // Older hosts reject extra output fields. Only this peer's launcher
        // can opt into the calling thread's CPU clock for its answers.
        var arguments: [Any] = [send, changed, now, ended]
        if ProcessInfo.processInfo.environment["CC_CANDYBAR_RENDERER_CPU"] == generation {
            let cpu: @convention(block) () -> NSNumber? = {
                var time = timespec()
                guard clock_gettime(CLOCK_THREAD_CPUTIME_ID, &time) == 0 else { return nil }
                return NSNumber(value: Double(time.tv_sec) * 1000 + Double(time.tv_nsec) / 1_000_000)
            }
            arguments.append(cpu)
        }
        engine = context.globalObject.invokeMethod("openTerminal", withArguments: arguments)
        try check(context)
        guard engine?.isObject == true else { throw LocationFailure("Missing terminal renderer") }
    }

    private func check(_ context: JSContext) throws {
        if let error = context.exception {
            context.exception = nil
            throw LocationFailure(error.toString() ?? "Renderer script failed")
        }
    }

    private func receive(_ bytes: Data) throws {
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
        let needsFlush = pending.bytes.isEmpty
        do {
            try pending.append(data)
            if needsFlush { try flush() }
        } catch { fail(error.localizedDescription) }
    }

    private func flush() throws {
        let fd = socket.fileDescriptor
        let count = pending.bytes.withUnsafeBytes { Darwin.write(fd, $0.baseAddress, $0.count) }
        if count > 0 {
            pending.discardWritten(count)
        } else if count < 0 && errno != EAGAIN && errno != EINTR {
            throw LocationFailure("Cannot write renderer socket: " + String(cString: strerror(errno)))
        }
        // A slow host must not stall the VM or let a later line overtake
        // this one. Writable callbacks are one-shot, just like reads.
        if !pending.bytes.isEmpty {
            CFFileDescriptorEnableCallBacks(descriptor, kCFFileDescriptorWriteCallBack)
        }
    }
}
