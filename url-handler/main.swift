// The cc-candybar URL handler: a resident macOS background-only app that
// forwards every `cc-candybar://` link Launch Services hands it to the daemon,
// as one frame, and reads back the daemon's verdict on it. The daemon parses
// the link and opens its signature; this app reads only which daemon signed it.
// Background-only (the Info.plist install writes) is what
// keeps a click from taking the terminal's keyboard focus: Launch Services
// never activates such an app.
//
// [LAW:one-source-of-truth] The app knows a few wire facts, spelled in
// wire.swift with the reads that decide by them, mirrored from
// src/daemon/foundations/protocol.ts, src/daemon/paths.ts and
// src/click/link-signer.ts and pinned by scripts/check-protocol.mjs. The one
// fact spelled here is the socket path, derived from the uid because Launch
// Services starts the app with no shell's environment. A handler goes stale
// through what it knows, and this one knows no bundle path, no node binary and
// no verb; the one thing it knows of the user's tools is the scheme of the
// editor's link to a file on a machine ssh reaches.
//
// Launch Services delivers the next click on the main thread, so a click
// waits on its lane's serial queue, in the order it arrived, and only carrying
// out what it asked (the pasteboard, the editor) runs on the main thread.
// delivery.swift holds the socket half.
//
// [LAW:no-silent-failure] The app sees four failures: a frame that could not
// be written, a frame written that got no verdict it could read (the click may
// still land, so it is told as unconfirmed, never as lost), a link the
// daemon refused (one the bar never drew, or one changed since), and a click
// the daemon answered it could not take, in the reason it gave: the forward
// worked, so that is told as the daemon's, never as a dead forward. Each is
// written to the unified log with the app's bundle id as its subsystem (`log
// stream --predicate 'subsystem == "<bundle id>"'`) and told to the
// user as a macOS user notification carrying what was observed or the
// daemon's reason, never a diagnosis. A click whose verb fails is not one of
// them: the bar holds that failure, except for a click forwarded over ssh,
// whose bar this Mac never sees, so the daemon says it in the verdict and the
// app tells it. A click that asked the daemon to copy or
// open on this Mac is told when it cannot be carried out here too (an editor
// with no host name, a daemon older than this app, a pasteboard that refused),
// so it never looks to have worked when it did not. A lost click is lost by
// design: the app never starts a
// daemon, because that would need the paths that age, and a launcher the
// daemon left beside its socket would make this app a second enforcer
// [LAW:single-enforcer] of that directory's trust check and of the daemon's
// spawn-storm protections.
//
// The binary runs only inside its .app bundle: the notification center aborts
// the process at launch outside one, and no click can reach a bare binary
// anyway, because Launch Services delivers URLs to bundles.

import AppKit
import UserNotifications
import os

// Mirrored: src/daemon/paths.ts defaultSocketPath.
func socketPath() -> String {
  let uid = getuid()
  return "/tmp/cc-candybar-\(uid)/socket"
}

// [LAW:one-source-of-truth] The app's bundle id, read from the Info.plist the
// install writes, names its log subsystem and its queues. Launch Services only
// ever starts the app from its bundle, so the id is always there.
let bundleId = Bundle.main.bundleIdentifier!
let log = Logger(subsystem: bundleId, category: "forward")

// Tells the user a click was lost or refused, in a form that needs no bar to
// land on. The body is the observed failure as the forward reported it, or the
// daemon's reason; the user reads it as the fact it is. Authorization is asked for on every lost click: the request
// completes without a prompt once the user has answered, so the app keeps no
// state about it, and a user who never loses a click never sees the prompt.
// The banner shows only because this app is never frontmost: macOS hides a
// frontmost app's notifications unless its delegate asks for them, and a
// background-only app is never activated, so no delegate is needed. An app
// that Launch Services can activate again loses its banner silently.
// One fixed identifier per condition: a run of lost clicks is one notice
// carrying the latest observation, not a stack of copies.
// [LAW:no-silent-failure] A post the center refuses (notifications denied for
// the app, or an OS error) is logged under the subsystem; the user who denied
// them chose not to be told this way, and there is no second channel.
let lostClickNotice = "lost-click"
let refusedClickNotice = "refused-click"
let failedClickNotice = "failed-click"

func notify(_ title: String, _ why: String, _ identifier: String) {
  let center = UNUserNotificationCenter.current()
  center.requestAuthorization(options: [.alert]) { granted, error in
    if let error = error {
      log.error("notification authorization failed: \(error.localizedDescription, privacy: .public)")
      return
    }
    if !granted {
      // A user's choice, not this app's failure: notice, not error.
      log.notice("notification not shown: the user has not allowed notifications for this app")
      return
    }
    let content = UNMutableNotificationContent()
    // The product's name is the banner's header, from the bundle's display name.
    content.title = title
    content.body = why
    let request = UNNotificationRequest(
      identifier: identifier, content: content, trigger: nil)
    center.add(request) { error in
      if let error = error {
        log.error("notification not shown: \(error.localizedDescription, privacy: .public)")
      }
    }
  }
}

// Carries out what the click asked of this Mac, on the main thread, which is
// the one AppKit's pasteboard and workspace are used from. One notice per act
// that could not be carried out, each under its own identifier, the click's
// among them, so neither a click that asked for two things that failed nor a
// click that follows it replaces a notice not yet seen. [LAW:no-silent-failure]
func carryOut(_ steps: [Step], click: UUID) {
  for (index, step) in steps.enumerated() {
    let notice = "act-\(click.uuidString)-\(index)"
    switch step {
    case .copy(let text):
      let pasteboard = NSPasteboard.general
      pasteboard.clearContents()
      if pasteboard.setString(text, forType: .string) {
        log.notice("copied \(text.utf8.count, privacy: .public) bytes to the pasteboard")
      } else {
        log.error("the pasteboard refused \(text.utf8.count, privacy: .public) bytes")
        notify("Copy failed", "the pasteboard refused the text", notice)
      }
    case .open(let link):
      guard let url = URL(string: link) else {
        log.error("not a link: \(link, privacy: .private)")
        notify("Open failed", "the editor's link is not a URL: \(link)", notice)
        continue
      }
      guard NSWorkspace.shared.open(url) else {
        log.error("nothing opened \(link, privacy: .private)")
        notify("Open failed", "no application opened \(link): is VS Code installed?", notice)
        continue
      }
      log.notice("opened \(link, privacy: .private)")
    case .tell(let why):
      log.error("act not carried out: \(why, privacy: .public)")
      notify("Click did nothing here", why, notice)
    case .clickFailed(let why):
      log.error("click failed: \(why, privacy: .public)")
      notify("Click failed", why, notice)
    }
  }
}

// Notice, not info: the unified log persists notice and above, so `log show`
// can answer "did the click reach the socket" after the fact. The link itself
// is private: a copy link carries the text being copied, and the unified log is
// readable by every admin on the machine. The daemon's own click event records
// the link, in the user's own log. [LAW:nothing-unseen] A click's one record
// names the socket that took or failed it, what came of it there, every
// forward it passed over, and the lane it waited in and for how long, so a
// click held behind an earlier one is told apart from a slow daemon.
func conclude(_ link: String, _ delivery: Delivery, lane: Lane, waitedMs: UInt64) {
  let socket = delivery.route.socket
  let passed = delivery.passed
  func lost(_ title: String, _ why: String, _ identifier: String) {
    log.error(
      "\(title, privacy: .public): \(link, privacy: .private) at \(socket, privacy: .public): \(why, privacy: .public), passing over \(passed, privacy: .public), after \(waitedMs, privacy: .public)ms in lane \(String(describing: lane), privacy: .public)"
    )
    notify(title, notice(why, via: delivery.route, passed: passed), identifier)
  }
  switch delivery.outcome {
  case .delivered(let acts):
    log.notice(
      "forwarded \(link, privacy: .private) to \(socket, privacy: .public), passing over \(passed, privacy: .public), after \(waitedMs, privacy: .public)ms in lane \(String(describing: lane), privacy: .public)"
    )
    carryOut(steps(for: acts, via: delivery.route), click: UUID())
  case .refused(let why): lost("Click refused", why, refusedClickNotice)
  case .unconfirmed(let why): lost("Click unconfirmed", why, lostClickNotice)
  case .daemonFailed(let why): lost("Click failed", why, failedClickNotice)
  case .failed(let why): lost("Click not delivered", why, lostClickNotice)
  }
}

final class Handler: NSObject, NSApplicationDelegate {
  // One serial queue per lane, made on the main thread Launch Services
  // delivers on: clicks in one lane are sent in the order they were made, and
  // a lane slow to answer holds no other's. A lane names a daemon only as far
  // as the forward files on this Mac do, so two lanes can reach one daemon.
  private var queues: [Lane: DispatchQueue] = [:]

  private func queue(for lane: Lane) -> DispatchQueue {
    if let made = queues[lane] { return made }
    let made = DispatchQueue(label: "\(bundleId).\(lane)")
    queues[lane] = made
    return made
  }

  // NSHomeDirectory, not $HOME: it is the account's home, which is what ssh's
  // `%d` spells in the stanza.
  func application(_ application: NSApplication, open urls: [URL]) {
    for url in urls {
      let link = url.absoluteString
      let routed = routes(of: link, home: NSHomeDirectory(), own: socketPath())
      let queued = monotonicMs()
      queue(for: routed.lane).async {
        let waitedMs = monotonicMs() - queued
        let delivery = deliver(link, via: routed)
        DispatchQueue.main.async { conclude(link, delivery, lane: routed.lane, waitedMs: waitedMs) }
      }
    }
  }
}

let app = NSApplication.shared
let handler = Handler()
app.delegate = handler
app.run()
