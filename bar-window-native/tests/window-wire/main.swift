import Foundation

func read(_ text: String) throws -> WindowWire {
    try JSONDecoder().decode(WindowWire.self, from: Data(text.utf8))
}
for invalid in [
    #"{"kind":"hover","revision":1}"#,
    #"{"kind":"layout","placement":"hidden","pid":null}"#,
    #"{"kind":"presented","revision":9007199254740992}"#,
    #"{"kind":"frame","revision":1,"rows":[{"runs":[{"text":"hi","clickable":true,"fg":null}]}]}"#
] {
    if (try? read(invalid)) != nil { fatalError("Accepted an invalid window record: " + invalid) }
}
let hover = try read(#"{"kind":"hover","revision":1,"at":null}"#)
precondition(hover.webObject["at"] is NSNull)
let hidden = try read(#"{"kind":"layout","placement":"hidden"}"#)
precondition(hidden.webObject["pid"] == nil)
print("Checked native window shape, nullable hover, optional fields and safe revisions")
