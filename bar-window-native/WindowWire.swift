import WebKit

extension WindowWire {
    init(object: Any) throws {
        guard JSONSerialization.isValidJSONObject(object) else { throw LocationFailure("Expected a JSON window message") }
        self = try JSONDecoder().decode(Self.self, from: JSONSerialization.data(withJSONObject: object))
    }

    func deliver(to web: WKWebView, then: @escaping (Result<Any, Error>) -> Void) {
        // Foundation JSONSerialization removes a leading BOM even inside a
        // string field. Pass native values directly through the WebKit API.
        web.callAsyncJavaScript("return window.receiveWindow(message)", arguments: ["message": webObject],
                                in: nil, in: .page, completionHandler: then)
    }
}

func writeWindow(_ event: WindowWire) {
    do {
        var bytes = try JSONEncoder().encode(event)
        bytes.append(10)
        try FileHandle.standardOutput.write(contentsOf: bytes)
    } catch {
        fputs("bar-window: cannot publish window event: \(error.localizedDescription)\n", stderr)
        exit(EXIT_FAILURE)
    }
}

// The renderer socket and its control pipe can drain at different speeds.
// WebKit's main thread only submits events. A blocked stdout cannot stall
// terminal turns or retain an unbounded queue of observations.
final class WindowControlOutput {
    private let queue = DispatchQueue(label: "cc-candybar.window-control")
    private var pending = 0

    func send(_ event: WindowWire, written: @escaping () -> Void = {}) {
        do {
            var encoded = try JSONEncoder().encode(event)
            encoded.append(10)
            let bytes = encoded
            guard pending + bytes.count <= 1024 * 1024 else { throw LocationFailure("Window control output exceeded 1 MiB") }
            pending += bytes.count
            queue.async {
                do {
                    try FileHandle.standardOutput.write(contentsOf: bytes)
                    DispatchQueue.main.async { self.pending -= bytes.count; written() }
                } catch { self.abort(error) }
            }
        } catch { abort(error) }
    }
    private func abort(_ error: Error) -> Never {
        fputs("bar-window: " + error.localizedDescription + "\n", stderr)
        exit(EXIT_FAILURE)
    }
}
