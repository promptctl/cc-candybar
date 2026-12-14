// What the URL handler knows of the wire, as pure reads over bytes and names:
// no socket, no AppKit, no clock. delivery.swift does the socket I/O and
// main.swift the rest, carrying out what these functions decide;
// url-handler/tests/main.swift states what they decide, and `check.sh` runs it,
// so the decisions are checked without a click.
//
// [LAW:one-source-of-truth] The constants are mirrored from
// src/daemon/foundations/protocol.ts, src/daemon/paths.ts and
// src/click/link-signer.ts, and pinned by scripts/check-protocol.mjs.
// [LAW:parse-dont-validate] Everything the daemon or the file system hands this
// app is read once, here, into a type that cannot hold what the app would have
// to guard against: a host alias, a forward's name, a route, a verdict and its
// acts.

import Foundation

// Mirrored: protocol.ts FRAME_HEADER_BYTES, MAX_FRAME_BYTES, URL_FRAME_KIND,
// URL_FRAME_VERSION, ACTS_ON_DAEMON and ACTS_ON_DESKTOP.
let FRAME_HEADER_BYTES = 4
let MAX_FRAME_BYTES = 16 * 1024 * 1024
let URL_FRAME_KIND = "url"
let URL_FRAME_VERSION = 2
let ACTS_ON_DAEMON = "daemon"
let ACTS_ON_DESKTOP = "desktop"

// Mirrored: protocol.ts ClickVerdict and DesktopAct, the verdict's key for the
// acts a click asked of this machine and the shape of each, and the code the
// daemon refuses a link with.
let DESKTOP_ACTS_KEY = "desktopActs"
let DESKTOP_ERROR_KEY = "desktopError"
let ACT_KIND_KEY = "kind"
let ACT_KIND_COPY = "copy"
let ACT_KIND_OPEN = "open"
let ACT_COPY_TEXT_KEY = "text"
let ACT_OPEN_TARGET_KEY = "target"
let ACT_OPEN_FILE_KEY = "file"
let ERROR_CODE_BAD_REQUEST = "BAD_REQUEST"

// Mirrored: paths.ts REMOTE_SOCKET_DIR_UNDER_HOME, REMOTE_SOCKET_SUFFIX,
// REMOTE_SOCKET_HOST_SEPARATOR, HOST_ALIAS_FIRST, HOST_ALIAS_REST and
// HOST_ALIAS_MAX_CHARS, and link-signer.ts LINK_KEY_ID_CHARS,
// LINK_KEY_ID_ALPHABET, LINK_MAC_MARK and LINK_PROOF_SEPARATOR.
let REMOTE_SOCKET_DIR_UNDER_HOME = ".cc-candybar/remote"
let REMOTE_SOCKET_SUFFIX = ".sock"
let REMOTE_SOCKET_HOST_SEPARATOR = "."
let HOST_ALIAS_FIRST = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_"
let HOST_ALIAS_REST = HOST_ALIAS_FIRST + ".-"
let HOST_ALIAS_MAX_CHARS = 32
let LINK_KEY_ID_CHARS = 8
let LINK_KEY_ID_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
let LINK_MAC_MARK: Character = "#"
let LINK_PROOF_SEPARATOR: Character = "/"

// The editor's link to a path on a machine ssh reaches: VS Code's remote
// authority names the host by the alias the user's ssh config knows it by. The
// daemon opens a path on its own machine with `open -a "Visual Studio Code"`
// (src/daemon/acts.ts), which cannot name another machine, so the two spell the
// editor apart on purpose.
let REMOTE_EDITOR_PREFIX = "vscode://vscode-remote/ssh-remote+"

// One frame: the header, then the body. `actsOn` says where the click's copy
// and open acts go, which is the desktop for a frame sent down an ssh forward
// (the daemon's machine is not the one the person sits at) and the daemon for a
// link drawn on this Mac, which acts on this Mac already.
func frame(_ url: String, actsOn: String) -> Data {
  let said: [String: Any] = [
    "kind": URL_FRAME_KIND, "urlV": URL_FRAME_VERSION, "url": url, "actsOn": actsOn,
  ]
  return framed(try! JSONSerialization.data(withJSONObject: said, options: []))
}

// A body as one frame: its length big-endian, then the body.
func framed(_ body: Data) -> Data {
  var header = UInt32(body.count).bigEndian
  var data = Data(bytes: &header, count: FRAME_HEADER_BYTES)
  data.append(body)
  return data
}

// The length a frame header states.
func frameLength(_ header: Data) -> Int { header.reduce(0) { ($0 << 8) | Int($1) } }

// [LAW:one-source-of-truth] The one spelling of a key id: the signer's, which a
// link names it by and a forward's file name carries.
func isKeyId(_ word: some StringProtocol) -> Bool {
  word.count == LINK_KEY_ID_CHARS && word.allSatisfy { LINK_KEY_ID_ALPHABET.contains($0) }
}

// The key id a link names its signer by, or nil for a link that names none (a
// proof that does not begin with one, as links drawn before they named a
// signer do not). The link comes from any web page and the id becomes part of
// a path, so it is the spelling the signer writes and nothing else.
func keyId(of link: String) -> String? {
  guard let mark = link.lastIndex(of: LINK_MAC_MARK) else { return nil }
  let proof = link[link.index(after: mark)...]
  guard let slash = proof.firstIndex(of: LINK_PROOF_SEPARATOR) else { return nil }
  let id = proof[..<slash]
  return isKeyId(id) ? String(id) : nil
}

// A host alias: one word of ssh's config naming one host, in a spelling a file
// name and an editor's link carry as they are, short enough to sit in a socket's
// path. The first character is no `-` or `.`, so it is no option and no hidden
// file.
struct HostAlias: Equatable {
  let word: String

  init?(_ word: String) {
    guard let first = word.first, word.count <= HOST_ALIAS_MAX_CHARS,
      HOST_ALIAS_FIRST.contains(first),
      word.dropFirst().allSatisfy({ HOST_ALIAS_REST.contains($0) })
    else { return nil }
    self.word = word
  }
}

// What a forward's file name says of the machine behind it.
enum ForwardHost: Equatable {
  case alias(HostAlias)
  // The name carries no alias: a forward set up before names carried one.
  case unnamed
  // The name carries a word that is no alias; it is held to be told.
  case malformed(String)
}

// A forward's file name: `<key id>.sock` or `<key id>.<alias>.sock`.
struct ForwardName: Equatable {
  let keyId: String
  let host: ForwardHost

  init?(file: String) {
    guard file.hasSuffix(REMOTE_SOCKET_SUFFIX) else { return nil }
    let stem = String(file.dropLast(REMOTE_SOCKET_SUFFIX.count))
    let id = String(stem.prefix(LINK_KEY_ID_CHARS))
    guard isKeyId(id) else { return nil }
    let rest = stem.dropFirst(LINK_KEY_ID_CHARS)
    if rest.isEmpty {
      host = .unnamed
    } else if rest.hasPrefix(REMOTE_SOCKET_HOST_SEPARATOR) {
      let word = String(rest.dropFirst(REMOTE_SOCKET_HOST_SEPARATOR.count))
      host = HostAlias(word).map(ForwardHost.alias) ?? .malformed(word)
    } else {
      return nil
    }
    keyId = id
  }
}

// A forward file naming a link's signer: what its name says of the machine
// behind it, and the socket at its path.
struct ForwardEntry: Equatable {
  let name: ForwardName
  let socket: String
}

// What stopped an operation on a socket, in words that name the socket.
struct SocketError: Error, Equatable {
  let why: String
  init(_ why: String) { self.why = why }
}

// Where a link goes. A bar drawn by a daemon on another machine (the terminal
// is an ssh session) is signed by that daemon, and the click opens here. Only
// the daemon that signed a link opens it, and a link names its signer: the
// first field of its proof, `#<key id>/…`. The user's ssh forwards that
// daemon's socket to `<key id>.<alias>.sock` in REMOTE_SOCKET_DIR_UNDER_HOME
// (`cc-candybar ssh-config` on that machine prints the lines), so the link goes
// to a forward that names its signer: no route and no key is learned, and no
// other machine sees a link it did not sign. A link that no forward on this Mac
// takes goes to this Mac's daemon, which signs this Mac's own bars and says
// which daemon signed any other link. A frame sent down a forward asks for its
// copy and open acts to come back, because the daemon's machine is not the
// person's.
// [LAW:single-enforcer] One route decides the socket, where the acts go, how
// long the verdict is waited for and what is done with the acts, so none is
// derived twice.
enum Route: Equatable {
  case own(socket: String)
  case forward(ForwardEntry)

  var socket: String {
    switch self {
    case .own(let socket): return socket
    case .forward(let entry): return entry.socket
    }
  }

  var actsOn: String {
    switch self {
    case .own: return ACTS_ON_DAEMON
    case .forward: return ACTS_ON_DESKTOP
    }
  }
}

// What a click waits behind: the clicks made before it for the same daemon, as
// far as this Mac can name that daemon before a socket takes the connection.
enum Lane: Hashable {
  // The signer a forward file on this Mac names.
  case signer(String)
  // This Mac's own daemon, for a link no forward file names.
  case own
}

// The routes a link may take, in the order they are tried: each forward file
// naming its signer, then this Mac's own daemon. A forward that names its host
// is tried before one that does not, because the forward that takes a click is
// the one its open acts reach the files through, and only an alias reaches
// them; among those alike, the order of their names.
// [LAW:one-source-of-truth] A forward is live when its socket takes a
// connection, and nothing else says so. ssh leaves a forward's file behind when
// the connection that bound it ends, and one left by an ssh session into this
// Mac itself names this Mac's own key, so a file read as a forward would take
// every click on this Mac's own bars to a socket nothing listens on. Connecting
// carries no part of the link, so trying the files in turn writes it to no
// socket but the one that takes it. The app does not know this Mac's key: only
// this Mac's daemon holds the key it signs with, and a click on another
// machine's bar must reach a live forward while that daemon is down. So this
// Mac's daemon is the last route, and the one that says whose link it is.
struct Routes: Equatable {
  let forwards: [ForwardEntry]
  // What kept forwards from being tried at all: a directory that cannot be read.
  let passed: [String]
  let own: String

  // [LAW:carrying-cost] A lane is named by a file on this Mac, never by a link
  // alone, so a link from any web page adds no lane.
  var lane: Lane { forwards.first.map { .signer($0.name.keyId) } ?? .own }
}

// What listing the forwards' directory said.
enum Directory {
  case absent
  case unreadable(String)
  case files([String])
}

// [LAW:no-silent-failure] A directory that does not exist is a Mac with no
// forwards. One that cannot be read is passed over like a forward that cannot
// be connected to, and kept in the click's record, so it blocks no click on
// this Mac's own bars and is named in the notice of a click that did not land.
// The directory is listed only for a link that names a signer.
func routesOf(
  _ link: String, own: String, directory dir: String, listing: () -> Directory
) -> Routes {
  guard let id = keyId(of: link) else { return Routes(forwards: [], passed: [], own: own) }
  switch listing() {
  case .absent: return Routes(forwards: [], passed: [], own: own)
  case .unreadable(let why):
    return Routes(forwards: [], passed: ["cannot read the ssh forwards in \(dir): \(why)"], own: own)
  case .files(let files):
    let forwards = files.compactMap { file -> ForwardEntry? in
      guard let name = ForwardName(file: file), name.keyId == id else { return nil }
      return ForwardEntry(name: name, socket: dir + "/" + file)
    }
    return Routes(forwards: forwards.sorted { tryOrder($0) < tryOrder($1) }, passed: [], own: own)
  }
}

// Where a forward comes in the order a click tries them.
private func tryOrder(_ entry: ForwardEntry) -> (Int, String) {
  switch entry.name.host {
  case .alias: return (0, entry.socket)
  case .unnamed, .malformed: return (1, entry.socket)
  }
}

// Where a link's routes led: the first whose socket took the connection, else
// this Mac's own daemon, with what came of the click there.
struct Reach<Outcome> {
  let route: Route
  let outcome: Outcome
  // What stopped each forward before `route`, in the order tried.
  // [LAW:no-silent-failure] A forward is passed over for whatever stopped the
  // connection, and that is kept as what connect returned, never as a reading
  // of it: a refused connect is a file no ssh connection holds, and also a live
  // listener with a full backlog.
  let passed: [String]

  func map<Next>(_ next: (Outcome) -> Next) -> Reach<Next> {
    Reach<Next>(route: route, outcome: next(outcome), passed: passed)
  }
}

extension Reach: Equatable where Outcome: Equatable {}

// Every forward is tried the same way and no failure ends the walk, so whether
// a click lands depends only on whether some forward naming its signer takes
// the connection. The walk ends at the first that does, because a connection
// opened down a live forward and left unused reaches that daemon for nothing.
func reach<Opened>(
  _ routes: Routes, connect: (Route) -> Result<Opened, SocketError>
) -> Reach<Result<Opened, SocketError>> {
  var passed = routes.passed
  for entry in routes.forwards {
    let route = Route.forward(entry)
    switch connect(route) {
    case .success(let made): return Reach(route: route, outcome: .success(made), passed: passed)
    case .failure(let error): passed.append(error.why)
    }
  }
  let own = Route.own(socket: routes.own)
  return Reach(route: own, outcome: connect(own), passed: passed)
}

// A notice's body for a click that did not land. A click that went to this
// Mac's daemon because no forward took it names each forward it passed over, so
// a click lost with every forward dead says so whatever this Mac's daemon
// answered. A click a forward took is that forward's to explain: the forwards
// passed over before it are in the click's record, not its notice.
func notice(_ why: String, via route: Route, passed: [String]) -> String {
  switch route {
  case .forward: return why
  case .own:
    return passed.isEmpty
      ? why : "\(why); no ssh forward for the link's key took it: \(passed.joined(separator: "; "))"
  }
}

// [LAW:no-silent-failure] A click a forward took the connection for and did
// not land says whose forward it went down, before the cause, because ssh takes
// the connection on this Mac while the daemon behind it can be gone: ssh closes
// the connection when the far end will not take it, which the app reads as a
// frame it could not write or a verdict that never came. Only a frame that could
// not be written is told as the forward's failure; a missing verdict is told as
// unconfirmed wherever it went, since the click may still land.
func attributed(_ sent: Forward, to route: Route) -> Forward {
  switch (route, sent) {
  case (.forward(let entry), .failed(let why)):
    return .failed("the ssh forward for key \(entry.name.keyId) did not take the link: \(why)")
  case (.forward(let entry), .unconfirmed(let why)):
    return .unconfirmed("no verdict came back down the ssh forward for key \(entry.name.keyId): \(why)")
  default:
    return sent
  }
}

// The editor's link to `path` on the machine `host` names, or nil for a path
// that is no absolute path (the daemon's target is one, so another is the
// daemon's mistake to be told, not a link to guess at).
func remoteEditorURL(host: HostAlias, path: String, file: Bool) -> String? {
  guard path.hasPrefix("/"),
    let encoded = path.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed)
  else { return nil }
  // VS Code interprets a remote URI with a line number as a file.
  // A trailing slash keeps a directory ending in ":1" unambiguous.
  let suffix = file ? ":1" : (encoded.hasSuffix("/") ? "" : "/")
  return REMOTE_EDITOR_PREFIX + host.word + encoded + suffix
}

// One act a click asked of this machine, read from the verdict.
enum DesktopAct: Equatable {
  case copy(String)
  case open(String, file: Bool)
  // A kind this app does not do: told, not dropped, because the click asked.
  case unknown(String)
  case failed(String)
  // An act that is not one the wire spells: what is wrong with it.
  case malformed(String)
}

func desktopAct(of raw: Any) -> DesktopAct {
  guard let act = raw as? [String: Any], let kind = act[ACT_KIND_KEY] as? String else {
    return .malformed("an act with no kind")
  }
  switch kind {
  case ACT_KIND_COPY:
    guard let text = act[ACT_COPY_TEXT_KEY] as? String else {
      return .malformed("a copy with no \(ACT_COPY_TEXT_KEY)")
    }
    return .copy(text)
  case ACT_KIND_OPEN:
    guard let target = act[ACT_OPEN_TARGET_KEY] as? String else {
      return .malformed("an open with no \(ACT_OPEN_TARGET_KEY)")
    }
    guard let file = act[ACT_OPEN_FILE_KEY] as? Bool else {
      return .malformed("an open with no file or directory indication")
    }
    return .open(target, file: file)
  default:
    return .unknown(kind)
  }
}

// What the daemon said of the link.
enum Verdict: Equatable {
  // The link was taken. `acts` is what its click asked of this Mac, in order;
  // nil when the verdict has no acts key, which is what a daemon older than this
  // app says to a frame that asked for them. [] is a click that asked for none.
  case accepted(acts: [DesktopAct]?)
  // The link was refused: one the bar never drew, or one changed since.
  case refused(String)
  // The daemon answered that it could not take or answer the click, and why.
  // A click that ran and failed is `accepted` with its failure in `acts`.
  case failed(String)
}

// What the app made of a click it sent.
enum Forward: Equatable {
  // The daemon took the link, and said what the click asked of this Mac.
  case delivered(acts: [DesktopAct]?)
  // The daemon refused the link, for the reason it gave.
  case refused(String)
  // The frame was written, and no verdict on it could be read.
  case unconfirmed(String)
  // The daemon answered that it could not take or answer the click, for the
  // reason it gave: the forward carried the frame and the verdict back.
  case daemonFailed(String)
  // The frame never reached the daemon.
  case failed(String)
}

// What a verdict the app read comes to. A refusal of the link is a bad request;
// any other failure is the daemon's own, said by the daemon, so it is never
// worded as a forward that took nothing.
func told(_ verdict: Verdict) -> Forward {
  switch verdict {
  case .accepted(let acts): return .delivered(acts: acts)
  case .refused(let why): return .refused(why)
  case .failed(let why): return .daemonFailed(why)
  }
}

// The verdict, or nil when the bytes are not one this app reads. The failure's
// kind comes from the daemon's code: a bad request is the link's, any other is
// the daemon's own.
func verdictOf(_ body: Data) -> Verdict? {
  guard let said = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
    let ok = said["ok"] as? Bool
  else { return nil }
  if !ok {
    guard let why = said["error"] as? String else { return nil }
    return said["code"] as? String == ERROR_CODE_BAD_REQUEST ? .refused(why) : .failed(why)
  }
  // The click's own failure follows the acts it asked, whatever shape they came in.
  var failure: [DesktopAct] = []
  switch said[DESKTOP_ERROR_KEY] {
  case nil: break
  case let reason as String: failure = [.failed(reason)]
  default: failure = [.malformed("\(DESKTOP_ERROR_KEY) is not a string")]
  }
  // No acts key is a daemon older than this app, which never says a failure
  // either: a failure with no acts is a shape this daemon does not send.
  guard let raw = said[DESKTOP_ACTS_KEY] else {
    return .accepted(
      acts: failure.isEmpty ? nil : [.malformed("\(DESKTOP_ACTS_KEY) is missing")] + failure)
  }
  guard let list = raw as? [Any] else {
    return .accepted(acts: [.malformed("\(DESKTOP_ACTS_KEY) is not a list")] + failure)
  }
  return .accepted(acts: list.map(desktopAct) + failure)
}

// What this app does once the daemon has accepted the click: each act in the
// order the click asked, or the notice the user is owed in its place.
enum Step: Equatable {
  case copy(String)
  case open(String)
  case tell(String)
  // The click itself failed, after the acts it asked: not an act left undone.
  case clickFailed(String)
}

// [LAW:no-silent-failure] A click that asked for acts and got none it can carry
// out says so: a verdict with no acts key is a daemon older than this app (it
// did the click on its own machine), an open whose forward names no host cannot
// reach the files, and an act this app does not know or cannot read is told,
// never dropped. A click sent to this Mac's own daemon asked for nothing: that
// daemon acted here already.
func steps(for acts: [DesktopAct]?, via route: Route) -> [Step] {
  let entry: ForwardEntry
  switch route {
  case .own: return []
  case .forward(let sent): entry = sent
  }
  guard let acts = acts else {
    return [
      .tell(
        "cc-candybar on the machine that drew this bar is older than this app, so a copy or open this click asked for happened there, not here: update cc-candybar there and restart its daemon"
      )
    ]
  }
  return acts.map { act in
    switch act {
    case .copy(let text):
      return .copy(text)
    case .open(let target, let file):
      switch entry.name.host {
      case .alias(let alias):
        return remoteEditorURL(host: alias, path: target, file: file).map(Step.open)
          ?? .tell("the daemon asked to open \(target), which is not an absolute path")
      case .unnamed:
        return .tell(
          "cannot open \(target): this ssh forward names no host, so no editor can reach it; set the forward up again with `cc-candybar ssh-config ALIAS` on the machine that drew this bar"
        )
      case .malformed(let word):
        return .tell(
          "cannot open \(target): this ssh forward names its host \"\(word)\", which is no host alias this app can hand an editor"
        )
      }
    case .failed(let why): return .clickFailed(why)
    case .unknown(let kind):
      return .tell("the daemon asked for \"\(kind)\", which this app does not do")
    case .malformed(let why):
      return .tell("the daemon sent \(why)")
    }
  }
}
