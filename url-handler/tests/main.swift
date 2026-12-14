// What the URL handler decides, stated as expectations over wire.swift's pure
// reads. Run by `url-handler/check.sh`; any failure ends the run non-zero.
// [LAW:verifiable-goals] The socket and AppKit halves of the app are not here:
// they carry out what these decide.

import Foundation

var failures = 0

func expect<T: Equatable>(_ got: T, _ want: T, _ what: String) {
  if got != want {
    failures += 1
    print("FAIL \(what)\n  got:  \(got)\n  want: \(want)")
  }
}

func json(_ text: String) -> Data { text.data(using: .utf8)! }

let id = "AbCd-_12"
let alias = HostAlias("web.eu-1")!

// Every frame names where its click's acts go, and states its length big-endian.
do {
  let own = frame("cc-candybar://x", actsOn: ACTS_ON_DAEMON)
  let forwarded = frame("cc-candybar://x", actsOn: ACTS_ON_DESKTOP)
  let body = { (d: Data) in
    try! JSONSerialization.jsonObject(with: d.dropFirst(FRAME_HEADER_BYTES)) as! [String: Any]
  }
  expect(Set(body(own).keys), Set(["kind", "urlV", "url", "actsOn"]), "a frame's fields")
  expect(body(own)["actsOn"] as? String, "daemon", "a frame for this Mac's daemon names the daemon")
  expect(body(forwarded)["actsOn"] as? String, "desktop", "a forwarded frame names the desktop")
  expect(frameLength(own.prefix(FRAME_HEADER_BYTES)), own.count - FRAME_HEADER_BYTES, "the header states the body's length")
}

// A link names its signer in the first field of its proof, and no other spelling.
expect(keyId(of: "cc-candybar://copy?t=x#\(id)/abc"), id, "a link's signer")
expect(keyId(of: "cc-candybar://copy?t=x#abc/abc"), nil, "an id too short")
expect(keyId(of: "cc-candybar://copy?t=x#../../etc/x/abc"), nil, "an id that is a path")
expect(keyId(of: "cc-candybar://copy?t=x#\(id)"), nil, "a proof with no separator")
expect(keyId(of: "cc-candybar://copy?t=x"), nil, "a link with no proof")

// A host alias is what ssh's config names, in a spelling a file name carries.
expect(HostAlias("web.eu-1") != nil, true, "an alias with dots and dashes")
expect(HostAlias("_x") != nil, true, "an alias starting with _")
expect(HostAlias(String(repeating: "a", count: HOST_ALIAS_MAX_CHARS)) != nil, true, "an alias as long as a path allows")
expect(HostAlias(String(repeating: "a", count: HOST_ALIAS_MAX_CHARS + 1)) == nil, true, "an alias too long for a socket's path")
for bad in ["", "-oProxyCommand=x", ".hidden", "a b", "a/b", "*", "!dev", "dev#"] {
  expect(HostAlias(bad) == nil, true, "not an alias: \(bad)")
}

// A forward's file name carries the key and, after it, the alias.
expect(ForwardName(file: "\(id).web.eu-1.sock")?.keyId, id, "the key before the alias")
expect(ForwardName(file: "\(id).web.eu-1.sock")?.host, .alias(alias), "the alias after the key")
expect(ForwardName(file: "\(id).sock")?.host, .unnamed, "a name with no alias")
expect(ForwardName(file: "\(id)..sock")?.host, .malformed(""), "an empty alias is malformed")
expect(ForwardName(file: "\(id).-x.sock")?.host, .malformed("-x"), "an alias starting with - is malformed")
expect(ForwardName(file: "\(id)web.sock") == nil, true, "no separator after the key is no forward's name")
expect(ForwardName(file: "\(id).web") == nil, true, "no suffix is no forward's name")
expect(ForwardName(file: "short.sock") == nil, true, "a short key is no forward's name")

// A forward file naming the key, at its path in `dir`.
func entry(_ file: String, in dir: String = "/fwd") -> ForwardEntry {
  ForwardEntry(name: ForwardName(file: file)!, socket: "\(dir)/\(file)")
}

// Where a link may go: each forward file naming its signer, then this Mac's daemon.
do {
  let own = "/tmp/own"
  let dir = "/home/.fwd"
  let link = "cc-candybar://copy?t=x#\(id)/abc"
  let none: () -> Directory = { fatalError("a link that names no signer lists no directory") }
  let routes = { (listing: Directory) in
    routesOf(link, own: own, directory: dir, listing: { listing })
  }
  let ownOnly = Result<Routes, ForwardError>.success(Routes(forwards: [], own: own))

  expect(
    routesOf("cc-candybar://copy?t=x", own: own, directory: dir, listing: none), ownOnly,
    "a link that names no signer goes to this Mac's daemon")
  expect(routes(.absent), ownOnly, "a Mac with no forwards directory")
  expect(routes(.files([])), ownOnly, "a directory with no forwards")
  expect(routes(.files(["Zz9-_abc.web.sock", "notes.txt"])), ownOnly, "forwards that name another key")
  expect(
    routes(.files(["\(id).old.sock", "Zz9-_abc.web.sock", "\(id).new.sock"])),
    .success(Routes(forwards: [entry("\(id).old.sock", in: dir), entry("\(id).new.sock", in: dir)], own: own)),
    "every forward file naming the key, at its path, ahead of this Mac's daemon")
  expect(
    routes(.unreadable("denied")),
    .failure(ForwardError("cannot read the ssh forwards in \(dir): denied")),
    "a directory that cannot be read is told, not read as no forwards")
  expect(Route.own(socket: own).actsOn, "daemon", "a link sent to this Mac's daemon asks for nothing")
  expect(
    Route.forward(entry("\(id).sock")).actsOn, "desktop",
    "a link sent down a forward asks for its acts here")
}

// The walk: the first route whose socket takes the connection takes the link,
// every forward before it is passed over with what connect returned, and no
// socket after it is tried.
do {
  let own = "/tmp/own"
  let dead = entry("\(id).dead.sock")
  let live = entry("\(id).live.sock")
  let refused = { (socket: String) in "connect \(socket): Connection refused (errno 61)" }
  // The walk over `routes` where only `accepting` take a connection, and the
  // sockets it tried, in order.
  func walk(_ routes: Routes, accepting: Set<String>) -> (reach: Reach<String>, tried: [String]) {
    var tried: [String] = []
    let reached = reach(routes) { route -> Result<String, ForwardError> in
      tried.append(route.socket)
      return accepting.contains(route.socket)
        ? .success(route.socket) : .failure(ForwardError(refused(route.socket)))
    }
    return (reached, tried)
  }

  let reported = walk(Routes(forwards: [dead], own: own), accepting: [own])
  expect(
    reported.reach,
    Reach(route: .own(socket: own), connection: .success(own), passed: [refused(dead.socket)]),
    "a forward file nothing listens on, naming this Mac's own key, passes the click to this Mac's daemon")
  expect(reported.tried, [dead.socket, own], "trying the dead file first")

  for forwards in [[dead, live], [live, dead]] {
    let walked = walk(Routes(forwards: forwards, own: own), accepting: [live.socket, own])
    expect(walked.reach.route, .forward(live), "a live forward takes the link whatever the listing's order: \(forwards.map(\.socket))")
    expect(walked.tried.contains(own), false, "and this Mac's daemon is never tried: \(forwards.map(\.socket))")
    expect(walked.tried.last, live.socket, "nor any socket after the one that took it: \(forwards.map(\.socket))")
  }

  let allDead = walk(Routes(forwards: [dead, live], own: own), accepting: [own])
  expect(allDead.reach.route, .own(socket: own), "every forward dead goes to this Mac's daemon")
  expect(allDead.reach.passed, [refused(dead.socket), refused(live.socket)], "with every forward passed over, in order")

  let nothing = walk(Routes(forwards: [dead], own: own), accepting: [])
  expect(
    nothing.reach,
    Reach(route: .own(socket: own), connection: .failure(ForwardError(refused(own))), passed: [refused(dead.socket)]),
    "no socket taking the connection ends at this Mac's daemon's failure, with the forwards passed over")

  expect(walk(Routes(forwards: [], own: own), accepting: [own]).tried, [own], "no forwards tries this Mac's daemon alone")
}

// What a click that did not land says: its reason, then each forward it passed over.
expect(notice("connect /tmp/own: refused", passed: []), "connect /tmp/own: refused", "a click that passed nothing over says its reason alone")
expect(
  notice("connect /tmp/own: refused", passed: ["connect /fwd/a.sock: refused", "connect /fwd/b.sock: not a socket"]),
  "connect /tmp/own: refused; no ssh forward for the link's key took the connection: connect /fwd/a.sock: refused; connect /fwd/b.sock: not a socket",
  "a click that passed forwards over names each with what connect returned")

// A forward that took the connection and not the link says whose it was.
expect(
  attributed(.failed("write: Broken pipe"), to: .forward(entry("\(id).web.sock"))),
  .failed("the ssh forward for key \(id) did not take the link: write: Broken pipe"),
  "a frame a forward did not take names the forward's key")
expect(attributed(.failed("connect /tmp/own: refused"), to: .own(socket: "/tmp/own")), .failed("connect /tmp/own: refused"), "this Mac's daemon's failure is its own")
expect(attributed(.unconfirmed("hung up"), to: .forward(entry("\(id).web.sock"))), .unconfirmed("hung up"), "only a frame that never reached the far end is the forward's")

// An editor reaches a path on the host, percent-encoded as a URL path.
expect(
  remoteEditorURL(host: alias, path: "/home/me/my dir/a#b.ts", file: true),
  "vscode://vscode-remote/ssh-remote+web.eu-1/home/me/my%20dir/a%23b.ts:1",
  "a path with a space and a hash")
expect(remoteEditorURL(host: alias, path: "relative/x", file: false), nil, "a path that is not absolute")

// The verdict: what the daemon said of the link, and the acts the click asked.
expect(
  verdictOf(json(#"{"ok":true,"output":"","desktopActs":[{"kind":"copy","text":"hi"},{"kind":"open","target":"/srv/x","file":false}]}"#)),
  .accepted(acts: [.copy("hi"), .open("/srv/x", file: false)]),
  "a verdict with acts, in order")
expect(
  verdictOf(json(#"{"ok":true,"output":"","desktopActs":[]}"#)),
  .accepted(acts: []),
  "a click that asked for none is not a daemon with no acts key")
expect(
  verdictOf(json(#"{"ok":true,"output":""}"#)),
  .accepted(acts: nil),
  "a verdict with no acts key")
expect(
  verdictOf(json(#"{"ok":true,"output":"","desktopActs":[{"kind":"burn","x":1},{"kind":"copy"},7]}"#)),
  .accepted(acts: [.unknown("burn"), .malformed("a copy with no text"), .malformed("an act with no kind")]),
  "unknown and malformed acts are kept, not dropped")
expect(
  verdictOf(json(#"{"ok":true,"output":"","desktopActs":"copy"}"#)),
  .accepted(acts: [.malformed("desktopActs is not a list")]),
  "acts that are no list")
expect(
  verdictOf(json(#"{"ok":true,"output":"","desktopActs":"copy","desktopError":"boom"}"#)),
  .accepted(acts: [.malformed("desktopActs is not a list"), .failed("boom")]),
  "a failure beside acts that are no list is kept")
expect(
  verdictOf(json(#"{"ok":true,"output":"","desktopActs":[],"desktopError":7}"#)),
  .accepted(acts: [.malformed("desktopError is not a string")]),
  "a failure that is no string is told, not dropped")
expect(
  verdictOf(json(#"{"ok":false,"code":"BAD_REQUEST","error":"no"}"#)),
  .refused("no"),
  "a refused link")
expect(
  verdictOf(json(#"{"ok":false,"code":"CLOSING","error":"closing"}"#)),
  .failed("closing"),
  "a daemon that could not take the click")
expect(verdictOf(json(#"{"ok":false,"code":"BAD_REQUEST"}"#)), nil, "a failure that says no reason is no verdict")
expect(verdictOf(json("[]")), nil, "bytes that are no verdict")
expect(verdictOf(json("not json")), nil, "bytes that are no JSON")

// What the app does with a verdict's acts, by where the click was sent.
func forwardVia(_ file: String) -> Route { .forward(entry(file)) }
let named = forwardVia("\(id).web.eu-1.sock")
let partial = verdictOf(json(#"{"ok":true,"output":"","desktopActs":[{"kind":"copy","text":"hi"}],"desktopError":"cannot open the remote file"}"#))
if case .accepted(let acts) = partial {
  expect(steps(for: acts, via: named), [.copy("hi"), .clickFailed("cannot open the remote file")], "successful acts and a partial failure both reach the writer")
} else { expect(false, true, "expected the partial result") }

// A click that asked no act and then failed is the same verdict as one that
// asked some: the link was taken, so it is neither a refusal nor a dead forward.
let failedAlone = verdictOf(json(#"{"ok":true,"output":"","desktopActs":[],"desktopError":"copy-diagnostic: unknown renderer"}"#))
expect(failedAlone, .accepted(acts: [.failed("copy-diagnostic: unknown renderer")]), "a click that asked nothing and failed is a taken link with its failure")
if case .accepted(let acts) = failedAlone {
  expect(steps(for: acts, via: named), [.clickFailed("copy-diagnostic: unknown renderer")], "and its failure is told as the click's, not taken for the forward's")
}
expect(
  verdictOf(json(#"{"ok":true,"output":"","desktopError":"boom"}"#)),
  .accepted(acts: [.malformed("desktopActs is missing"), .failed("boom")]),
  "a failure with no acts key is not an older daemon's verdict")

// What a verdict comes to for the person: only a frame that never reached the
// daemon is a forward that took nothing.
expect(told(.accepted(acts: [])), .delivered(acts: []), "a taken link")
expect(told(.refused("no")), .refused("no"), "a refused link")
expect(told(.failed("no renderer")), .daemonFailed("no renderer"), "a failure the daemon said is the daemon's, not the forward's")

expect(
  steps(for: [.copy("hi"), .open("/srv/x", file: false)], via: named),
  [.copy("hi"), .open("vscode://vscode-remote/ssh-remote+web.eu-1/srv/x/")],
  "a forwarded copy and open are carried out in order")
expect(
  steps(for: [.copy("hi")], via: .own(socket: "/tmp/own")), [],
  "a click this Mac's own daemon took acted here already")
expect(steps(for: nil, via: .own(socket: "/tmp/own")), [], "and a daemon with no acts key has nothing to be older about")
do {
  let older = steps(for: nil, via: named)
  expect(older.count, 1, "a daemon older than the app is told once")
  if case .tell(let why) = older[0] {
    expect(why.contains("update cc-candybar there and restart its daemon"), true, "and told what to do")
    expect(why.contains("happened there, not here"), true, "and told where its copy or open went")
  } else {
    expect(false, true, "and told, not carried out")
  }
}
for file in ["\(id).sock", "\(id).-x.sock"] {
  let said = steps(for: [.copy("hi"), .open("/srv/x", file: false)], via: forwardVia(file))
  expect(said.count, 2, "an open with no usable host still lets the copy through: \(file)")
  expect(said[0], .copy("hi"), "the copy is carried out: \(file)")
  if case .tell(let why) = said[1] {
    expect(why.contains("/srv/x"), true, "the open names what it could not reach: \(file)")
  } else {
    expect(false, true, "an open with no usable host is told: \(file)")
  }
}
for act in [DesktopAct.unknown("burn"), .malformed("a copy with no text")] {
  let said = steps(for: [act], via: named)
  if case .tell = said.first {
  } else {
    expect(false, true, "an act the app cannot carry out is told: \(act)")
  }
}

// The socket half against real unix sockets, each scene in a directory of its
// own, so what the walk is handed is what the kernel says of a socket file, not
// what a test says it says.

// A daemon whose answer the test reads on a socket that has gone away must be
// an EPIPE, not the end of the run.
signal(SIGPIPE, SIG_IGN)

// A socket listening at `path`.
func listener(at path: String) -> Int32 {
  let fd = socket(AF_UNIX, SOCK_STREAM, 0)
  guard fd >= 0, case .success(var addr) = unixAddress(path) else { fatalError("socket \(path)") }
  let bound = withUnsafePointer(to: &addr) {
    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
      bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
    }
  }
  guard bound == 0, listen(fd, 8) == 0 else { fatalError(errnoText("bind \(path)")) }
  return fd
}

// A forward file whose ssh connection has ended: the socket was bound and
// listened on, and its holder is gone, leaving the file.
func staleSocket(at path: String) { close(listener(at: path)) }

// A daemon at `path` that takes one frame and answers it with an accepted
// verdict. It keeps the frame before it answers, so once a click it answered is
// delivered, the frame is there to read.
final class OneFrameDaemon {
  private var received: [String: Any] = [:]
  private let kept = DispatchSemaphore(value: 0)

  init(at path: String) {
    let fd = listener(at: path)
    DispatchQueue.global().async { [self] in
      let taken = accept(fd, nil, nil)
      let header = readAll(taken, FRAME_HEADER_BYTES)
      let body = readAll(taken, frameLength(header))
      received = (try? JSONSerialization.jsonObject(with: body) as? [String: Any]) ?? [:]
      kept.signal()
      let answer = json(#"{"ok":true,"output":""}"#)
      var length = UInt32(answer.count).bigEndian
      var reply = Data(bytes: &length, count: FRAME_HEADER_BYTES)
      reply.append(answer)
      _ = reply.withUnsafeBytes { write(taken, $0.baseAddress!, reply.count) }
      close(taken)
      close(fd)
    }
  }

  // The frame it took. Read it only once a click it answered was delivered.
  func took() -> [String: Any] {
    kept.wait()
    return received
  }
}

func readAll(_ fd: Int32, _ count: Int) -> Data {
  var data = Data(count: count)
  var got = 0
  while got < count {
    let n = data.withUnsafeMutableBytes { read(fd, $0.baseAddress! + got, count - got) }
    if n <= 0 { break }
    got += n
  }
  return data.prefix(got)
}

// A directory of the scene's own with a forwards directory in it, short enough
// for a socket's path, removed after.
func scene(_ what: String, _ body: (_ dir: String, _ remote: String) -> Void) {
  var template = Array("/tmp/ccb-uh-XXXXXX".utf8CString)
  guard let made = mkdtemp(&template) else { fatalError(errnoText("mkdtemp")) }
  let dir = String(cString: made)
  let remote = dir + "/remote"
  guard mkdir(remote, 0o700) == 0 else { fatalError(errnoText("mkdir \(remote)")) }
  body(dir, remote)
  do {
    try FileManager.default.removeItem(atPath: dir)
  } catch {
    expect(error.localizedDescription, "", "\(what): its directory is removed")
  }
}

let signed = "cc-candybar://copy?t=x#\(id)/abc"

func delivered(_ remote: String, own: String) -> Delivery {
  deliver(signed, via: try! routesOf(signed, own: own, directory: remote, listing: { listing(of: remote) }).get())
}

scene("a stale forward file naming this Mac's own key") { dir, remote in
  staleSocket(at: "\(remote)/\(id).self.sock")
  let own = OneFrameDaemon(at: "\(dir)/own")
  let delivery = delivered(remote, own: "\(dir)/own")
  expect(delivery.sent, .delivered(acts: nil), "a click this Mac's daemon drew lands while a forward file nothing listens on names its key")
  expect(delivery.route, .own(socket: "\(dir)/own"), "on this Mac's daemon")
  expect(delivery.passed.count, 1, "the stale forward file is in the click's record")
  expect(delivery.passed.first?.contains("\(remote)/\(id).self.sock: Connection refused") ?? false, true, "as the file and what connect returned: \(delivery.passed)")
  if case .delivered = delivery.sent {
    let frame = own.took()
    expect(frame["url"] as? String, signed, "this Mac's daemon got the link")
    expect(frame["actsOn"] as? String, ACTS_ON_DAEMON, "as its own, acting here")
  }
}

scene("a live forward beside a dead one") { dir, remote in
  staleSocket(at: "\(remote)/\(id).dead.sock")
  let live = OneFrameDaemon(at: "\(remote)/\(id).live.sock")
  // No daemon on this Mac: a link that reached it would be lost, not landed.
  let delivery = delivered(remote, own: "\(dir)/own")
  expect(delivery.sent, .delivered(acts: nil), "a click on another machine's bar lands down the live forward beside a dead one")
  expect(delivery.route.socket, "\(remote)/\(id).live.sock", "on the live forward")
  if case .delivered = delivery.sent {
    expect(live.took()["actsOn"] as? String, ACTS_ON_DESKTOP, "asking for its acts back here")
  }
}

scene("every forward dead and no daemon here") { dir, remote in
  staleSocket(at: "\(remote)/\(id).web.sock")
  let delivery = delivered(remote, own: "\(dir)/own")
  expect(delivery.route, .own(socket: "\(dir)/own"), "a click no forward takes goes to this Mac's daemon")
  guard case .failed(let why) = delivery.sent else {
    expect("\(delivery.sent)", "failed", "and is lost when no daemon is here")
    return
  }
  let said = notice(why, passed: delivery.passed)
  expect(said.contains("connect \(dir)/own: "), true, "its notice says what connecting to this Mac's daemon returned: \(said)")
  expect(said.contains("no ssh forward for the link's key took the connection: connect \(remote)/\(id).web.sock: Connection refused"), true, "and names the dead forward: \(said)")
}

scene("a forward's path that is no socket") { dir, remote in
  expect(FileManager.default.createFile(atPath: "\(remote)/\(id).file.sock", contents: Data()), true, "a regular file at a forward's path")
  let own = OneFrameDaemon(at: "\(dir)/own")
  let delivery = delivered(remote, own: "\(dir)/own")
  expect(delivery.sent, .delivered(acts: nil), "a file that is no socket does not stop the click")
  expect(delivery.passed.count, 1, "and is in its record")
  expect(delivery.passed.first?.contains("\(remote)/\(id).file.sock") ?? false, true, "as the file and what connect returned: \(delivery.passed)")
  if case .delivered = delivery.sent { _ = own.took() }
}

scene("a forward file gone after the listing") { dir, remote in
  let own = OneFrameDaemon(at: "\(dir)/own")
  let gone = entry("\(id).gone.sock", in: remote)
  let delivery = deliver(signed, via: Routes(forwards: [gone], own: "\(dir)/own"))
  expect(delivery.sent, .delivered(acts: nil), "a forward file gone after the listing does not stop the click")
  expect(delivery.passed.first?.contains("\(gone.socket): No such file or directory") ?? false, true, "and is in its record as what connect returned: \(delivery.passed)")
  if case .delivered = delivery.sent { _ = own.took() }
}

if failures > 0 {
  print("url-handler: \(failures) expectation(s) failed")
  exit(1)
}
print("url-handler: all expectations hold")
