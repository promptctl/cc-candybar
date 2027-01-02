// [LAW:one-source-of-truth] Capture and the native fixture compare the same
// rectangle of composited artwork. The marker and window chrome are outside it.
func artworkHash(_ pixels: UnsafeRawPointer, bytesPerRow: Int,
                 x: Int, y: Int, width: Int, height: Int) -> UInt64 {
    let bytes = pixels.assumingMemoryBound(to: UInt8.self)
    var hash: UInt64 = 14695981039346656037
    for row in y..<(y + height) {
        for column in x..<(x + width) {
            let pixel = row * bytesPerRow + column * 4
            let bgr = UInt64(bytes[pixel]) | UInt64(bytes[pixel + 1]) << 8 | UInt64(bytes[pixel + 2]) << 16
            hash = (hash ^ bgr) &* 1099511628211
        }
    }
    return hash
}
