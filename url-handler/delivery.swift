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

extension Route {
  // A frame sent down a forward asks for the click's acts, which come back
  // with the verdict once the click has run.
  var verdictWait: Int32 {
    switch self {
    case .own: return VERDICT_WAIT_MS
    case .forward: return LANDED_WAIT_MS
    }
  }
}

func errnoText(_ what: String) -> String {
  "\(what): \(String(cString: strerror(errno))) (errno \(errno))"
}

// A unix socket connected to a daemon, closed when the last reference to it
// goes. [LAW:types-are-the-program] The descriptor never leaves the connection:
// everything done with it is a method, so the connection is alive for as long
// as any work on it. Swift may end an object's life at its last use, and a
// descriptor read out of it would outlive it.
final class Connection {
  private let fd: Int32
  private init(_ fd: Int32) { self.fd = fd }
  deinit { close(fd) }

  // A connection to the socket at `path`, or what stopped it, naming the path.
  // It carries nothing yet, so trying a socket costs it no part of the link.
  static func open(_ path: String) -> Result<Connection, SocketError> {
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { return .failure(SocketError("\(path): \(errnoText("socket"))")) }
    let made = Connection(fd)
    return made.dial(path).map { made }.mapError { SocketError("\(path): \($0.why)") }
  }

  // Connected to `path`, non-blocking throughout.
  private func dial(_ path: String) -> Result<Void, SocketError> {
    if fcntl(fd, F_SETFL, O_NONBLOCK) < 0 { return .failure(SocketError(errnoText("fcntl"))) }
    // A daemon that ends the socket mid-write (it exited, or refused the frame)
    // must be an EPIPE this app reports, never a SIGPIPE that ends the app
    // with nothing logged. [LAW:no-silent-failure]
    var one: Int32 = 1
    if setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size)) < 0 {
      return .failure(SocketError(errnoText("setsockopt SO_NOSIGPIPE")))
    }
    return unixAddress(path).flatMap { address in
      var addr = address
      let connected = withUnsafePointer(to: &addr) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
          connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
        }
      }
      return connected < 0 ? .failure(SocketError(errnoText("connect"))) : .success(())
    }
  }

  // One frame saying where the click's acts go, then the daemon's verdict on it.
  func send(_ url: String, via route: Route) -> Forward {
    switch writeAll(frame(url, actsOn: route.actsOn)) {
    case .failure(let error): return .failed(error.why)
    case .success: return verdict(waiting: route.verdictWait)
    }
  }

  private func writeAll(_ bytes: Data) -> Result<Void, SocketError> {
    var sent = 0
    while sent < bytes.count {
      let n = bytes[sent...].withUnsafeBytes { write(fd, $0.baseAddress, $0.count) }
      if n >= 0 {
        sent += n
        continue
      }
      if errno != EAGAIN { return .failure(SocketError(errnoText("write"))) }
      // The socket buffer is full: a frame longer than it (a long link) lands
      // only as the daemon reads. Wait for room, bounded, and no longer.
      switch ready(for: POLLOUT, within: WRITE_WAIT_MS) {
      case .failure(let error): return .failure(error)
      case .success(true): continue
      case .success(false):
        return .failure(
          SocketError("the daemon read nothing for \(WRITE_WAIT_MS)ms: \(sent) of \(bytes.count) bytes sent"))
      }
    }
    return .success(())
  }

  // Exactly `count` bytes by `deadline` (a monotonic ms count), or what stopped them.
  private func readExactly(_ count: Int, by deadline: UInt64, waiting: Int32) -> Result<Data, SocketError> {
    var data = Data(count: count)
    var got = 0
    while got < count {
      let n = data.withUnsafeMutableBytes { read(fd, $0.baseAddress! + got, count - got) }
      if n > 0 {
        got += n
        continue
      }
      if n == 0 { return .failure(SocketError("the daemon hung up before its verdict")) }
      if errno != EAGAIN { return .failure(SocketError(errnoText("read"))) }
      let left = Int64(deadline) - Int64(monotonicMs())
      if left <= 0 { return .failure(SocketError("the daemon sent no verdict within \(waiting)ms")) }
      if case .failure(let error) = ready(for: POLLIN, within: Int32(left)) { return .failure(error) }
    }
    return .success(data)
  }

  // Whether the socket became ready for `events` within `ms`.
  private func ready(for events: Int32, within ms: Int32) -> Result<Bool, SocketError> {
    var watched = pollfd(fd: fd, events: Int16(events), revents: 0)
    let polled = poll(&watched, 1, ms)
    return polled < 0 ? .failure(SocketError(errnoText("poll"))) : .success(polled > 0)
  }

  // The daemon's verdict on the link: one frame, read by wire.swift. The longest
  // it reads is the longest frame the daemon sends, because a copy's text is in it.
  private func verdict(waiting: Int32) -> Forward {
    let deadline = monotonicMs() + UInt64(waiting)
    let header: Data
    switch readExactly(FRAME_HEADER_BYTES, by: deadline, waiting: waiting) {
    case .success(let d): header = d
    case .failure(let e): return .unconfirmed(e.why)
    }
    let length = frameLength(header)
    if length > MAX_FRAME_BYTES {
      return .unconfirmed("the daemon's verdict is \(length) bytes, past \(MAX_FRAME_BYTES)")
    }
    let body: Data
    switch readExactly(length, by: deadline, waiting: waiting) {
    case .success(let d): body = d
    case .failure(let e): return .unconfirmed(e.why)
    }
    guard let read = verdictOf(body) else {
      return .unconfirmed("the daemon's verdict is not one this app reads")
    }
    return told(read)
  }
}

// The address of the unix socket at `path`.
func unixAddress(_ path: String) -> Result<sockaddr_un, SocketError> {
  var addr = sockaddr_un()
  addr.sun_family = sa_family_t(AF_UNIX)
  let capacity = MemoryLayout.size(ofValue: addr.sun_path)
  let pathBytes = Array(path.utf8CString)
  if pathBytes.count > capacity {
    return .failure(SocketError("a socket's path is at most \(capacity - 1) bytes"))
  }
  withUnsafeMutablePointer(to: &addr.sun_path) { sunPath in
    sunPath.withMemoryRebound(to: CChar.self, capacity: capacity) { buffer in
      for (i, byte) in pathBytes.enumerated() { buffer[i] = byte }
    }
  }
  return .success(addr)
}

func monotonicMs() -> UInt64 { clock_gettime_nsec_np(CLOCK_MONOTONIC) / 1_000_000 }

// [LAW:no-silent-failure] Only a missing file reads as no directory: a failure
// of any other kind, or from another domain, is a directory that cannot be
// read, and is kept in the click's record.
func isNoSuchFile(_ error: NSError) -> Bool {
  let underlying = error.userInfo[NSUnderlyingErrorKey] as? NSError
  return (error.domain == NSCocoaErrorDomain
    && (error.code == NSFileReadNoSuchFileError || error.code == NSFileNoSuchFileError))
    || (underlying?.domain == NSPOSIXErrorDomain && underlying?.code == Int(ENOENT))
}

// The forwards' directory as the file system lists it; wire.swift decides.
func listing(of dir: String) -> Directory {
  do {
    return .files(try FileManager.default.contentsOfDirectory(atPath: dir))
  } catch let error as NSError {
    return isNoSuchFile(error) ? .absent : .unreadable(error.localizedDescription)
  }
}

// The routes of a link, from the forwards' directory under `home`.
func routes(of link: String, home: String, own: String) -> Routes {
  let dir = home + "/" + REMOTE_SOCKET_DIR_UNDER_HOME
  return routesOf(link, own: own, directory: dir, listing: { listing(of: dir) })
}

// What became of a link: the route that took the connection (or this Mac's own
// daemon, when none did), what was made of the link there, and what stopped
// each forward passed over.
typealias Delivery = Reach<Forward>

// [LAW:single-enforcer] The one place a frame is written: on the connection the
// walk returned, so no socket but the one that took it sees any of the link.
func deliver(_ url: String, via routes: Routes) -> Delivery {
  let reached = reach(routes) { Connection.open($0.socket) }
  return reached.map { opened in
    let sent: Forward
    switch opened {
    case .success(let connection): sent = connection.send(url, via: reached.route)
    case .failure(let error): sent = .failed(error.why)
    }
    return attributed(sent, to: reached.route)
  }
}
