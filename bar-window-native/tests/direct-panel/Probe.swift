import AppKit

// [LAW:effects-at-boundaries] No terminal observation can reach placement,
// even if a real viewer is supplied in the control stream.
let noTerminal: ObserveTerminal = { _, _, _, _ in
    throw LocationFailure("The test renderer has no terminal window")
}

// A rectangle in AppKit screen coordinates, origin at the bottom left.
struct ProbeFrame: Decodable, Equatable {
    let x, y, width, height: Double
    var rect: NSRect { NSRect(x: x, y: y, width: width, height: height) }
}

// [LAW:types-are-the-program] Only the opener runs scripts. A transition
// targets one session, a session is shown at a frame, and the display and a
// screen point name no session.
struct Probe: Decodable {
    enum Request: Equatable {
        case opener(String, script: String)
        case show(String, frame: ProbeFrame)
        case hide(String), acceptsInput(String), blockPaint(String), failChild(String)
        case children, window
        case hit(x: Double, y: Double)
    }
    let id: String
    let request: Request
    private enum Keys: String, CodingKey { case id, marker, operation, script, frame, x, y }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: Keys.self)
        id = try values.decode(String.self, forKey: .id)
        let operation = try values.decode(String.self, forKey: .operation)
        if operation != "opener", values.contains(.script) {
            throw DecodingError.dataCorruptedError(forKey: .script, in: values, debugDescription: "Only opener takes a script")
        }
        if operation != "show", values.contains(.frame) {
            throw DecodingError.dataCorruptedError(forKey: .frame, in: values, debugDescription: "Only show takes a frame")
        }
        func marker() throws -> String { try values.decode(String.self, forKey: .marker) }
        switch operation {
        case "opener": request = try .opener(marker(), script: values.decode(String.self, forKey: .script))
        case "show": request = try .show(marker(), frame: values.decode(ProbeFrame.self, forKey: .frame))
        case "hide": request = try .hide(marker())
        case "acceptsInput": request = try .acceptsInput(marker())
        case "blockPaint": request = try .blockPaint(marker())
        case "failChild": request = try .failChild(marker())
        case "children": request = .children
        case "window": request = .window
        case "hit": request = try .hit(x: values.decode(Double.self, forKey: .x), y: values.decode(Double.self, forKey: .y))
        default:
            throw DecodingError.dataCorruptedError(forKey: .operation, in: values, debugDescription: "Unknown probe operation")
        }
    }
}
