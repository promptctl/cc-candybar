import Foundation

let windowLineLimit = 16 * 1024 * 1024

// One bounded byte framer for both the renderer socket and follower commands.
// Finish a line before decoding UTF-8; a scalar may straddle two reads.
func readWindowLines(_ fd: Int32, receive: (Data) throws -> Void) throws {
    var buffer = Data()
    var chunk = [UInt8](repeating: 0, count: 65536)
    while true {
        let count = chunk.withUnsafeMutableBytes { Darwin.read(fd, $0.baseAddress, $0.count) }
        if count == 0 { break }
        if count < 0 && errno == EINTR { continue }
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
    }
    guard buffer.isEmpty else { throw LocationFailure("Incomplete window line") }
}
