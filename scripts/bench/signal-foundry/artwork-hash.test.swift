import Foundation

@main
struct ArtworkHashFixture {
    static func main() {
        // [LAW:behavior-not-structure] The crop has two rows, nonzero origin,
        // and row padding. Each control changes only the named part of the image.
        let stride = 24
        var original = [UInt8](repeating: 0, count: stride * 4)
        for row in 0..<4 {
            for column in 0..<5 {
                let pixel = row * stride + column * 4
                original[pixel] = 64
                original[pixel + 1] = 80
                original[pixel + 2] = 120
                original[pixel + 3] = 255
            }
        }
        func hash(_ bytes: [UInt8]) -> UInt64 {
            bytes.withUnsafeBytes {
                artworkHash($0.baseAddress!, bytesPerRow: stride,
                            x: 1, y: 1, width: 2, height: 2)
            }
        }
        let pixel = stride + 4
        var red = original, green = original, blue = original, alpha = original, laterRow = original
        red[pixel + 2] = 240
        green[pixel + 1] = 200
        blue[pixel] = 180
        alpha[pixel + 3] = 0
        laterRow[2 * stride + 2 * 4 + 2] = 240
        var outside = original
        outside[0] = 200
        outside[stride + 12] = 200
        outside[stride + 20] = 200
        let results = ["original": hash(original), "same": hash(original),
                       "red": hash(red), "green": hash(green), "blue": hash(blue),
                       "alpha": hash(alpha), "outside": hash(outside), "laterRow": hash(laterRow)]
        for (name, value) in results { print("\(name) \(value)") }
    }
}
