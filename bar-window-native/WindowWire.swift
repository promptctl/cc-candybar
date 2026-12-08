import WebKit

extension WindowWire {
    init(object: Any) throws {
        guard JSONSerialization.isValidJSONObject(object) else { throw LocationFailure("Expected a JSON window message") }
        self = try JSONDecoder().decode(Self.self, from: JSONSerialization.data(withJSONObject: object))
    }

    func object() throws -> Any {
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(self))
    }

    func deliver(to web: WKWebView, then: @escaping (Result<Any, Error>) -> Void) {
        do {
            let argument = try object()
            web.callAsyncJavaScript("return window.receiveWindow(message)", arguments: ["message": argument],
                                    in: nil, in: .page, completionHandler: then)
        } catch { then(.failure(error)) }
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
