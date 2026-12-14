// The URL handler's socket half: the connection a click is sent on, the frame
// written to it and the verdict read back, and the listing of the forwards'
// directory. It holds no AppKit, so `check.sh` runs it against real sockets in a
// directory of its own; wire.swift decides, and main.swift tells the person.
//
// [LAW:carrying-cost] No retry. The socket is non-blocking: a connect either
// completes at once (a unix socket with room in its backlog needs no round
// trip) or fails. The waits are bounded, so a daemon that reads nothing cannot
// hold a click for long: one for a frame longer than the socket buffer, which
// lands only as the daemon reads it (WRITE_WAIT_MS), and one for the verdict,
// which the daemon writes as soon as it has read the frame (VERDICT_WAIT_MS),
// or, for a frame that asks for the click's acts, once the click has run
// (LANDED_WAIT_MS: a click that takes longer is told as unconfirmed, and its
// copy is not made).

import Foundation

// How long a write waits for the daemon to make room in the socket buffer.
// A daemon that is up reads a frame as soon as its loop turns; a bound this
// long is only ever reached by one that is wedged.
let WRITE_WAIT_MS: Int32 = 1000

// How long the app waits for the daemon's verdict on a link it wrote.
let VERDICT_WAIT_MS: Int32 = 1000

// How long it waits when the frame asks for the click's acts: the verdict
// comes after the click has run, and a daemon older than this app answers at
// once, so only a busy or wedged one reaches this bound.
let LANDED_WAIT_MS: Int32 = 5000

func errnoText(_ what: String) -> String {
  "\(what): \(String(cString: strerror(errno))) (errno \(errno))"
}

// A socket, closed when the last reference to it goes. Swift may end an object's
// life at its last use, so whatever works on `fd` holds the connection alive
// for as long as it does.
final class Connection {
  let fd: Int32
  init(_ fd: Int32) { self.fd = fd }
  deinit { close(fd) }
}

// A connection to the socket at `path`. It carries nothing yet, so trying a
// socket costs it no part of the link.
func connection(to path: String) -> Result<Connection, ForwardError> {
  let fd = socket(AF_UNIX, SOCK_STREAM, 0)
  if fd < 0 { return .failure(ForwardError(errnoText("socket"))) }
  let made = Connection(fd)
  return withExtendedLifetime(made) { dial(fd, path).map { made } }
}

// `fd` connected to `path`, non-blocking throughout.
private func dial(_ fd: Int32, _ path: String) -> Result<Void, ForwardError> {
  if fcntl(fd, F_SETFL, O_NONBLOCK) < 0 { return .failure(ForwardError(errnoText("fcntl"))) }
  // A daemon that ends the socket mid-write (it exited, or refused the frame)
  // must be an EPIPE this app reports, never a SIGPIPE that ends the app
  // with nothing logged. [LAW:no-silent-failure]
  var one: Int32 = 1
  if setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size)) < 0 {
    return .failure(ForwardError(errnoText("setsockopt SO_NOSIGPIPE")))
  }

  return unixAddress(path).flatMap { address in
    var addr = address
    let connected = withUnsafePointer(to: &addr) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
      }
    }
    return connected < 0 ? .failure(ForwardError(errnoText("connect \(path)"))) : .success(())
  }
}

// The address of the unix socket at `path`.
func unixAddress(_ path: String) -> Result<sockaddr_un, ForwardError> {
  var addr = sockaddr_un()
  addr.sun_family = sa_family_t(AF_UNIX)
  let capacity = MemoryLayout.size(ofValue: addr.sun_path)
  let pathBytes = Array(path.utf8CString)
  if pathBytes.count > capacity {
    return .failure(ForwardError("socket path longer than sun_path: \(path)"))
  }
  withUnsafeMutablePointer(to: &addr.sun_path) { sunPath in
    sunPath.withMemoryRebound(to: CChar.self, capacity: capacity) { buffer in
      for (i, byte) in pathBytes.enumerated() { buffer[i] = byte }
    }
  }
  return .success(addr)
}

// One frame on the connection, saying where the click's acts go: a frame that
// says the desktop gets them back with the verdict.
func sendFrame(_ url: String, on connection: Connection, actsOn: String) -> Forward {
  withExtendedLifetime(connection) {
    let fd = connection.fd
    let bytes = frame(url, actsOn: actsOn)
    let written: String? = bytes.withUnsafeBytes { buffer in
      var sent = 0
      while sent < bytes.count {
        let n = write(fd, buffer.baseAddress! + sent, bytes.count - sent)
        if n >= 0 {
          sent += n
          continue
        }
        if errno != EAGAIN { return errnoText("write") }
        // The socket buffer is full: a frame longer than it (a long link) lands
        // only as the daemon reads. Wait for room, bounded, and no longer.
        var ready = pollfd(fd: fd, events: Int16(POLLOUT), revents: 0)
        let polled = poll(&ready, 1, WRITE_WAIT_MS)
        if polled < 0 { return errnoText("poll") }
        if polled == 0 {
          return "the daemon read nothing for \(WRITE_WAIT_MS)ms: \(sent) of \(bytes.count) bytes sent"
        }
      }
      return nil
    }
    if let why = written { return .failed(why) }
    return verdict(fd, waiting: actsOn == ACTS_ON_DESKTOP ? LANDED_WAIT_MS : VERDICT_WAIT_MS)
  }
}

// Exactly `count` bytes from the socket by `deadline` (a monotonic ms count),
// or what stopped them.
func readExactly(
  _ fd: Int32, _ count: Int, by deadline: UInt64, waiting: Int32
) -> Result<Data, ForwardError> {
  var data = Data(count: count)
  var got = 0
  while got < count {
    let n = data.withUnsafeMutableBytes { read(fd, $0.baseAddress! + got, count - got) }
    if n > 0 {
      got += n
      continue
    }
    if n == 0 { return .failure(ForwardError("the daemon hung up before its verdict")) }
    if errno != EAGAIN { return .failure(ForwardError(errnoText("read"))) }
    let left = Int64(deadline) - Int64(monotonicMs())
    if left <= 0 {
      return .failure(ForwardError("the daemon sent no verdict within \(waiting)ms"))
    }
    var ready = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
    if poll(&ready, 1, Int32(left)) < 0 { return .failure(ForwardError(errnoText("poll"))) }
  }
  return .success(data)
}

func monotonicMs() -> UInt64 { clock_gettime_nsec_np(CLOCK_MONOTONIC) / 1_000_000 }

// The daemon's verdict on the link: one frame, read by wire.swift. The longest
// it reads is the longest frame the daemon sends, because a copy's text is in it.
func verdict(_ fd: Int32, waiting: Int32) -> Forward {
  let deadline = monotonicMs() + UInt64(waiting)
  let header: Data
  switch readExactly(fd, FRAME_HEADER_BYTES, by: deadline, waiting: waiting) {
  case .success(let d): header = d
  case .failure(let e): return .unconfirmed(e.why)
  }
  let length = frameLength(header)
  if length > MAX_FRAME_BYTES {
    return .unconfirmed("the daemon's verdict is \(length) bytes, past \(MAX_FRAME_BYTES)")
  }
  let body: Data
  switch readExactly(fd, length, by: deadline, waiting: waiting) {
  case .success(let d): body = d
  case .failure(let e): return .unconfirmed(e.why)
  }
  guard let read = verdictOf(body) else {
    return .unconfirmed("the daemon's verdict is not one this app reads")
  }
  return told(read)
}

func isNoSuchFile(_ error: NSError) -> Bool {
  error.code == NSFileReadNoSuchFileError || error.code == NSFileNoSuchFileError
    || (error.userInfo[NSUnderlyingErrorKey] as? NSError)?.code == Int(ENOENT)
}

// The forwards' directory as the file system lists it; wire.swift decides.
func listing(of dir: String) -> Directory {
  do {
    return .files(try FileManager.default.contentsOfDirectory(atPath: dir))
  } catch let error as NSError {
    return isNoSuchFile(error) ? .absent : .unreadable(error.localizedDescription)
  }
}

// What became of a link: the route that took the connection (or this Mac's own
// daemon, when none did), what was made of the link there, and what connecting
// to each forward passed over returned.
struct Delivery: Equatable {
  let route: Route
  let sent: Forward
  let passed: [String]
}

// [LAW:single-enforcer] The one place a frame is written: on the connection the
// walk returned, so no socket but the one that took it sees any of the link.
func deliver(_ url: String, via routes: Routes) -> Delivery {
  let reached = reach(routes, connect: { connection(to: $0.socket) })
  let sent: Forward
  switch reached.connection {
  case .success(let made): sent = sendFrame(url, on: made, actsOn: reached.route.actsOn)
  case .failure(let error): sent = .failed(error.why)
  }
  return Delivery(
    route: reached.route, sent: attributed(sent, to: reached.route), passed: reached.passed)
}
