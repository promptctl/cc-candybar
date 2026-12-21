import Foundation

// [LAW:effects-at-boundaries] No terminal observation can reach placement,
// even if a real viewer is supplied in the control stream.
let noTerminal: ObserveTerminal = { _, _, _ in
    throw LocationFailure("The test renderer has no terminal window")
}

// [LAW:types-are-the-program] Only the opener runs scripts. A transition
// targets one session, and listing attached documents needs no target.
struct Probe: Decodable {
    enum Request: Equatable {
        case opener(String, script: String)
        case show(String), hide(String), acceptsInput(String), blockPaint(String), failChild(String)
        case children
    }
    let id: String
    let request: Request
    private enum Keys: String, CodingKey { case id, marker, operation, script }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: Keys.self)
        id = try values.decode(String.self, forKey: .id)
        let operation = try values.decode(String.self, forKey: .operation)
        if operation != "opener", values.contains(.script) {
            throw DecodingError.dataCorruptedError(forKey: .script, in: values, debugDescription: "Only opener takes a script")
        }
        func marker() throws -> String { try values.decode(String.self, forKey: .marker) }
        switch operation {
        case "opener": request = try .opener(marker(), script: values.decode(String.self, forKey: .script))
        case "show": request = try .show(marker())
        case "hide": request = try .hide(marker())
        case "acceptsInput": request = try .acceptsInput(marker())
        case "blockPaint": request = try .blockPaint(marker())
        case "failChild": request = try .failChild(marker())
        case "children": request = .children
        default:
            throw DecodingError.dataCorruptedError(forKey: .operation, in: values, debugDescription: "Unknown probe operation")
        }
    }
}
