import Foundation

let windowLineLimit = 16 * 1024 * 1024

// One bounded byte framer for both the renderer socket and follower commands.
// Finish a line before decoding UTF-8; a scalar may straddle two reads.
final class WindowLineReader {
    private var buffer = Data()
    private var chunk = [UInt8](repeating: 0, count: 65536)

    // Read one chunk per readiness notification so the VM can service other
    // work between chunks. A blocking caller can continue until EOF.
    func readChunk(_ fd: Int32, receive: (Data) throws -> Void) throws -> Bool {
        let count = chunk.withUnsafeMutableBytes { Darwin.read(fd, $0.baseAddress, $0.count) }
        if count == 0 {
            guard buffer.isEmpty else { throw LocationFailure("Incomplete window line") }
            return false
        }
        if count < 0 && (errno == EINTR || errno == EAGAIN) { return true }
        guard count > 0 else { throw LocationFailure("Cannot read window stream: " + String(cString: strerror(errno))) }
        var start = 0
        for end in 0..<count where chunk[end] == 10 {
            guard buffer.count + end - start <= windowLineLimit else { throw LocationFailure("Window line exceeded 16 MiB") }
            buffer.append(contentsOf: chunk[start..<end])
            try receive(buffer)
            buffer.removeAll(keepingCapacity: true)
            start = end + 1
        }
        guard buffer.count + count - start <= windowLineLimit else { throw LocationFailure("Window line exceeded 16 MiB") }
        buffer.append(contentsOf: chunk[start..<count])
        return true
    }
}

func readWindowLines(_ fd: Int32, receive: (Data) throws -> Void) throws {
    let reader = WindowLineReader()
    while try reader.readChunk(fd, receive: receive) {}
}
