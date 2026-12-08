import Foundation

func writeMessage(_ output: [String: Any]) {
    do {
        var bytes = try JSONSerialization.data(withJSONObject: output, options: [.sortedKeys])
        bytes.append(0x0a)
        try FileHandle.standardOutput.write(contentsOf: bytes)
    } catch {
        fputs("bar-window: cannot publish geometry: \(error.localizedDescription)\n", stderr)
        exit(EXIT_FAILURE)
    }
}
