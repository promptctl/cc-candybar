// `cc-candybar follow --lane <lane> --session <id>`: a named session's frames,
// relayed for whatever draws them faster than Claude Code reruns a statusline
// — the native stream client, so a whole Node
// process before this. Each message the daemon sends the lane's subscriber is
// one line on stdout, as it was sent: the daemon encodes each lane's frames
// (src/daemon/frame-feed.ts), so this relays bytes and decides only what a
// stream's end calls for.
//
// It mirrors the Node follower (src/daemon/frame-follow.ts,
// src/daemon/client-frames.ts, and what src/frames-cli.ts says). Its four
// decisions — frame or refusal, what a stream's end calls for, what is worth
// saying, the backoff — are the cases in test/fixtures/frame-follow-cases.json,
// which both runtimes' tests assert; its constants are rows of
// scripts/check-protocol.mjs.

use std::io::{self, Write};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::thread;
use std::time::Duration;

use serde::Deserialize;

use crate::{protocol_version, read_frame, socket_path, write_frame, PROTOCOL_VERSION};

// [LAW:one-source-of-truth] Mirrors LANES in src/config/lanes.ts.
const LANE_NAMES: [&str; 3] = ["statusline", "pane", "window"];
// [LAW:one-source-of-truth] Mirror src/daemon/frame-follow.ts.
pub(crate) const RECONNECT_FIRST_MS: u64 = 250;
pub(crate) const RECONNECT_MAX_MS: u64 = 2000;
const SWITCHED_OFF_RETRY_MS: u64 = 5000;

const USAGE_HEAD: &str = "usage: cc-candybar follow --lane";

fn usage() -> String {
    format!(
        "{USAGE_HEAD} <{}> --session <id>

A named session's frames, as the daemon pushes them: each message the daemon
sends the lane's subscriber, one JSON line on stdout, until stdout closes or the
process that started it exits. The frames are drawn from the data the session's
own statusline client sends.

If the daemon stops, the follower retries until a statusline client starts it
again. While the lane is off, the follower prints the refusal once and checks
again every {}s. Errors go to stderr.

Exit 2: bad arguments. Exit 1: a daemon that refuses for good (it speaks a newer
protocol than this client). Exit 0: stdout closed, or the process that started
it exited.
",
        LANE_NAMES.join("|"),
        SWITCHED_OFF_RETRY_MS / 1000
    )
}

struct Args {
    lane: String,
    session: String,
}

// [LAW:parse-dont-validate] The one crossing from argv to a subscription this
// client sends well formed — so a daemon answering BAD_REQUEST refused this
// subscription, and the follower stops on its reason rather than retrying
// the same malformed request forever.
fn parse_args(args: &[String]) -> Result<Args, String> {
    let mut lane: Option<String> = None;
    let mut session: Option<String> = None;
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        let (name, inline) = match arg.split_once('=') {
            Some((n, v)) if n.starts_with("--") => (n, Some(v.to_string())),
            _ => (arg.as_str(), None),
        };
        let slot = match name {
            "--lane" => &mut lane,
            "--session" => &mut session,
            _ => return Err(format!("unknown option {}", serde_json::json!(arg))),
        };
        *slot = inline.or_else(|| rest.next().cloned());
    }
    let lane = lane
        .filter(|l| LANE_NAMES.contains(&l.as_str()))
        .ok_or_else(|| format!("--lane needs one of {}", LANE_NAMES.join(", ")))?;
    let session = session
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "--session needs a session id".to_string())?;
    Ok(Args { lane, session })
}

// --- the four decisions ---------------------------------------------------

// [LAW:parse-dont-validate] The fields of a message the follower decides by,
// read off it whole; the rest it relays unread. A refusal is this head, its
// sentence, and the protocol the daemon speaks (a mismatch without it is a
// malformed reply). A message that says no `ok` is not ok, as isRefusal reads
// it.
#[derive(Debug, Deserialize)]
pub(crate) struct Head {
    #[serde(default)]
    ok: bool,
    #[serde(default)]
    code: String,
    #[serde(default)]
    error: String,
    // Raw, not a version: protocol_version is the one reading, and a typed
    // field would refuse a bad version before it could reach it.
    #[serde(rename = "daemonV")]
    daemon_v: Option<serde_json::Value>,
}

// [LAW:types-are-the-program] One message on a stream: a frame (`ok`: the bar
// drawn, or not — RENDER_FAILED), or a refusal, which ends the stream.
#[derive(Debug)]
enum Message {
    Frame { ok: bool },
    Refusal(Head),
}

// Mirrors isRefusal in src/daemon/client-frames.ts.
fn classify(head: Head) -> Message {
    match (head.ok, head.code.as_str()) {
        (true, _) => Message::Frame { ok: true },
        (false, "RENDER_FAILED") => Message::Frame { ok: false },
        (false, _) => Message::Refusal(head),
    }
}

// Why a stream ended. Mirrors StreamEnd in src/daemon/client-frames.ts, less
// the end this process never asks for (closing it here: stdout closing exits).
// A refusal keeps its bytes, which the lane switched off writes as its line.
#[derive(Debug)]
pub(crate) enum StreamEnd {
    Failed(String),
    ClosedThere,
    Refused(Head, Vec<u8>),
}

#[derive(Debug, PartialEq)]
pub(crate) enum AfterEnd {
    Reconnect(String),
    Off,
    Exit(String),
}

// [LAW:one-source-of-truth] A stream the daemon holds open, opened with its
// one request: every stream this client holds, a lane's subscription and a
// launch's hold, opens and ends here.
pub(crate) fn open_stream(socket: &Path, request: &[u8]) -> Result<UnixStream, StreamEnd> {
    let mut sock = UnixStream::connect(socket).map_err(|e| StreamEnd::Failed(e.to_string()))?;
    write_frame(&mut sock, request).map_err(|e| StreamEnd::Failed(e.to_string()))?;
    Ok(sock)
}

// The next message the daemon sends on a stream, or how the stream ended
// before one came.
pub(crate) fn next_message(sock: &mut UnixStream) -> Result<(Head, Vec<u8>), StreamEnd> {
    let body = read_frame(sock).map_err(|e| match e.kind() {
        io::ErrorKind::UnexpectedEof => StreamEnd::ClosedThere,
        _ => StreamEnd::Failed(e.to_string()),
    })?;
    let head = serde_json::from_slice(&body)
        .map_err(|e| StreamEnd::Failed(format!("a frame would not parse: {e}")))?;
    Ok((head, body))
}

// Mirrors afterStreamEnd in src/daemon/frame-follow.ts.
pub(crate) fn after_stream_end(end: &StreamEnd) -> AfterEnd {
    match end {
        StreamEnd::Failed(why) => AfterEnd::Reconnect(format!("stream failed ({why})")),
        StreamEnd::ClosedThere => AfterEnd::Reconnect("daemon closed the stream".into()),
        StreamEnd::Refused(r, _) => match r.code.as_str() {
            "SWITCHED_OFF" => AfterEnd::Off,
            "TIMEOUT" => AfterEnd::Reconnect(format!(
                "the daemon was too busy to open the stream ({})",
                r.error
            )),
            // [LAW:no-silent-failure] Every daemon says its version on a
            // mismatch; one that does not is a malformed reply, as the
            // statusline reads it (interpret_response).
            "VERSION_MISMATCH" => match protocol_version(r.daemon_v.as_ref()) {
                None => AfterEnd::Exit(format!(
                    "malformed daemon response: version mismatch without the daemon's version: {}",
                    r.error
                )),
                Some(v) if v < PROTOCOL_VERSION => AfterEnd::Reconnect(format!(
                    "the daemon is older than this client ({})",
                    r.error
                )),
                Some(_) => AfterEnd::Exit(format!(
                    "the daemon refused the stream: {}: {}",
                    r.code, r.error
                )),
            },
            _ => AfterEnd::Exit(format!(
                "the daemon refused the stream: {}: {}",
                r.code, r.error
            )),
        },
    }
}

// What the stream last said. Mirrors Said in src/frames-cli.ts.
#[derive(Debug, Clone, PartialEq)]
enum Said {
    None,
    Frame,
    Off,
    Fault(String),
}

// [LAW:types-are-the-program] Mirrors worthSaying in src/frames-cli.ts: every
// frame, and any other event that differs from the last thing said. So a state
// that persists across retries is said once, and every change is said — a
// refusal after a fault is written again, so a consumer clearing stderr
// on the next stdout line sees the changed state.
fn worth_saying(last: &Said, next: &Said) -> bool {
    match (last, next) {
        (_, Said::Frame) => true,
        (Said::Fault(a), Said::Fault(b)) => a != b,
        _ => std::mem::discriminant(last) != std::mem::discriminant(next),
    }
}

#[derive(Debug, Clone, Copy)]
pub(crate) enum RetryEvent {
    FrameOk,
    FrameFailed,
    Fault,
}

// Mirrors nextRetryMs in src/daemon/frame-follow.ts.
pub(crate) fn next_retry_ms(retry_ms: u64, event: RetryEvent) -> u64 {
    match event {
        RetryEvent::FrameOk => RECONNECT_FIRST_MS,
        RetryEvent::FrameFailed => retry_ms,
        RetryEvent::Fault => (retry_ms * 2).min(RECONNECT_MAX_MS),
    }
}

// --- the follower ---------------------------------------------------------

// [LAW:no-silent-failure] A reader that went away is the end of the stream,
// not an error to keep writing into: stdout or stderr closing exits 0.
fn say(line: &str) {
    if writeln!(io::stderr(), "cc-candybar follow: {line}").is_err() {
        std::process::exit(0);
    }
}

fn emit(body: &[u8]) {
    let mut out = io::stdout().lock();
    if out
        .write_all(body)
        .and_then(|()| out.write_all(b"\n"))
        .and_then(|()| out.flush())
        .is_err()
    {
        std::process::exit(0);
    }
}

struct Follower {
    args: Args,
    retry_ms: u64,
    said: Said,
}

impl Follower {
    fn tell(&mut self, next: Said, write: impl FnOnce()) {
        if worth_saying(&self.said, &next) {
            write();
        }
        self.said = next;
    }

    // One stream, one connection: its frames to stdout until it ends.
    fn stream(&mut self) -> StreamEnd {
        let subscribe = serde_json::json!({
            "v": PROTOCOL_VERSION,
            "kind": "subscribe",
            "sessionId": self.args.session,
            "lane": self.args.lane,
        });
        let request = serde_json::to_vec(&subscribe).expect("a subscribe of strings serializes");
        let mut sock = match open_stream(&socket_path(), &request) {
            Ok(s) => s,
            Err(end) => return end,
        };
        loop {
            let (head, body) = match next_message(&mut sock) {
                Ok(message) => message,
                Err(end) => return end,
            };
            match classify(head) {
                Message::Refusal(r) => return StreamEnd::Refused(r, body),
                Message::Frame { ok } => {
                    let event = if ok {
                        RetryEvent::FrameOk
                    } else {
                        RetryEvent::FrameFailed
                    };
                    self.retry_ms = next_retry_ms(self.retry_ms, event);
                    // The bytes read are the line, as the daemon sent them.
                    self.tell(Said::Frame, || emit(&body));
                }
            }
        }
    }

    // [LAW:no-ambient-temporal-coupling] One stream or one wait at a time: a
    // stream's end decides the wait before the next.
    fn run(mut self) -> ! {
        loop {
            let end = self.stream();
            match after_stream_end(&end) {
                AfterEnd::Exit(reason) => {
                    say(&reason);
                    std::process::exit(1);
                }
                AfterEnd::Off => {
                    let StreamEnd::Refused(_, body) = end else {
                        unreachable!("only a refusal switches the lane off")
                    };
                    self.tell(Said::Off, || emit(&body));
                    thread::sleep(Duration::from_millis(SWITCHED_OFF_RETRY_MS));
                }
                AfterEnd::Reconnect(reason) => {
                    let wait = self.retry_ms;
                    self.tell(Said::Fault(reason.clone()), || {
                        say(&format!("{reason}; reconnecting in {wait}ms"))
                    });
                    self.retry_ms = next_retry_ms(wait, RetryEvent::Fault);
                    thread::sleep(Duration::from_millis(wait));
                }
            }
        }
    }
}

// [LAW:no-silent-failure] The reader of stdout is the process that started
// this one. A still bar, or a lane switched off, writes nothing for as long as
// it lasts, so a reader that died would go unnoticed by the next write; the
// parent's exit, which reparents this process, is asked after instead. The
// parent is read as this process starts: pid 1 is a parent too, when Claude
// Code is a container's init.
fn exit_with_parent() {
    let parent = unsafe { libc::getppid() };
    thread::spawn(move || {
        while unsafe { libc::getppid() } == parent {
            thread::sleep(Duration::from_secs(1));
        }
        std::process::exit(0);
    });
}

pub fn run(args: &[String]) -> ! {
    if args.iter().any(|a| a == "--help" || a == "-h") {
        print!("{}", usage());
        std::process::exit(0);
    }
    match parse_args(args) {
        Ok(args) => {
            exit_with_parent();
            Follower {
                args,
                retry_ms: RECONNECT_FIRST_MS,
                said: Said::None,
            }
            .run()
        }
        Err(why) => {
            // Exit 2 is the answer; the line goes where it can.
            let _ = writeln!(io::stderr(), "cc-candybar follow: {why}");
            std::process::exit(2);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    // [LAW:one-source-of-truth] The same cases test/contract/unit/frame-follow-cases.test.ts
    // asserts against the Node follower.
    const CASES: &str = include_str!("../../test/fixtures/frame-follow-cases.json");

    fn cases(section: &str) -> Vec<Value> {
        let all: Value = serde_json::from_str(CASES).expect("the fixture is JSON");
        all[section]
            .as_array()
            .expect("a section is a list")
            .clone()
    }

    fn version_of(v: &Value) -> Option<Value> {
        let ours = u64::from(PROTOCOL_VERSION);
        match v.as_str() {
            Some("older") => Some(Value::from(ours - 1)),
            Some("newer") => Some(Value::from(ours + 1)),
            _ => None,
        }
    }

    fn head_of(raw: &Value) -> Head {
        let mut resp = raw.clone();
        if let Some(v) = version_of(&raw["daemonV"]) {
            resp["daemonV"] = v;
        }
        serde_json::from_value(resp).expect("a case is a message")
    }

    fn said_of(raw: &Value) -> Said {
        match raw["kind"].as_str() {
            Some("none") => Said::None,
            Some("frame") => Said::Frame,
            Some("off") => Said::Off,
            Some("fault") => Said::Fault(raw["reason"].as_str().unwrap().to_string()),
            other => panic!("no Said {other:?}"),
        }
    }

    #[test]
    fn message_cases() {
        for case in cases("message") {
            let refusal = matches!(classify(head_of(&case["resp"])), Message::Refusal(_));
            assert_eq!(refusal, case["refusal"].as_bool().unwrap(), "{case}");
        }
    }

    #[test]
    fn stream_end_cases() {
        for case in cases("streamEnd") {
            let end = match case["end"]["kind"].as_str().unwrap() {
                "failed" => StreamEnd::Failed("ECONNREFUSED".into()),
                "closed-there" => StreamEnd::ClosedThere,
                "refused" => StreamEnd::Refused(
                    Head {
                        ok: false,
                        code: case["end"]["code"].as_str().unwrap().to_string(),
                        error: "said".into(),
                        daemon_v: version_of(&case["end"]["daemonV"]),
                    },
                    Vec::new(),
                ),
                other => panic!("no StreamEnd {other}"),
            };
            let then = &case["then"];
            let why = then["why"].as_str().unwrap_or("");
            let reason = match (after_stream_end(&end), then["kind"].as_str().unwrap()) {
                (AfterEnd::Reconnect(reason), "reconnect") | (AfterEnd::Exit(reason), "exit") => {
                    reason
                }
                (AfterEnd::Off, "off") => String::new(),
                (got, _) => panic!("{case}: got {got:?}"),
            };
            assert!(reason.starts_with(why), "{case}: said {reason:?}");
        }
    }

    // The mismatch verdict must survive the parse of the refusal itself:
    // a version that is no positive integer is malformed, never a stream
    // failure to reconnect over. Mirrors the statusline's vector in main.rs.
    #[test]
    fn a_mismatch_with_no_real_version_is_malformed() {
        use serde_json::json;
        let refusal = |daemon_v: Option<serde_json::Value>| {
            let mut resp = json!({
                "ok": false,
                "code": "VERSION_MISMATCH",
                "error": "protocol v5 not supported",
            });
            if let Some(v) = daemon_v {
                resp["daemonV"] = v;
            }
            let head: Head =
                serde_json::from_value(resp).expect("a refusal parses with any daemonV");
            after_stream_end(&StreamEnd::Refused(head, Vec::new()))
        };
        for daemon_v in [
            None,
            Some(json!(0)),
            Some(json!(-1)),
            Some(json!(1.5)),
            Some(json!("5")),
        ] {
            match refusal(daemon_v.clone()) {
                AfterEnd::Exit(reason) => assert!(
                    reason.starts_with("malformed daemon response"),
                    "daemonV {daemon_v:?}: said {reason:?}"
                ),
                other => panic!("daemonV {daemon_v:?}: expected Exit, got {other:?}"),
            }
        }
        assert!(matches!(refusal(Some(json!(4))), AfterEnd::Reconnect(_)));
    }

    #[test]
    fn worth_saying_cases() {
        for case in cases("worthSaying") {
            let says = worth_saying(&said_of(&case["last"]), &said_of(&case["next"]));
            assert_eq!(says, case["says"].as_bool().unwrap(), "{case}");
        }
    }

    #[test]
    fn backoff_cases() {
        for case in cases("backoff") {
            let event = match case["event"].as_str().unwrap() {
                "frame-ok" => RetryEvent::FrameOk,
                "frame-failed" => RetryEvent::FrameFailed,
                "fault" => RetryEvent::Fault,
                other => panic!("no RetryEvent {other}"),
            };
            let next = next_retry_ms(case["retryMs"].as_u64().unwrap(), event);
            assert_eq!(next, case["next"].as_u64().unwrap(), "{case}");
        }
    }

    fn argv(args: &[&str]) -> Vec<String> {
        args.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn a_well_formed_subscription_parses_in_either_spelling() {
        for lane in LANE_NAMES {
            for args in [
                argv(&["--lane", lane, "--session", "s-1"]),
                argv(&[&format!("--lane={lane}"), "--session=s-1"]),
            ] {
                let parsed = parse_args(&args).unwrap();
                assert_eq!(
                    (parsed.lane.as_str(), parsed.session.as_str()),
                    (lane, "s-1")
                );
            }
        }
    }

    #[test]
    fn a_subscription_this_client_could_not_send_well_formed_is_refused() {
        let lanes = "--lane needs one of statusline, pane, window";
        for (args, why) in [
            (argv(&["--session", "s"]), lanes),
            (argv(&["--lane", "everywhere", "--session", "s"]), lanes),
            (
                argv(&["--lane", "statusline"]),
                "--session needs a session id",
            ),
            (
                argv(&["--lane", "statusline", "--session", ""]),
                "--session needs a session id",
            ),
            (
                argv(&["--lane", "statusline", "--session", "s", "--format", "ansi"]),
                "unknown option \"--format\"",
            ),
        ] {
            assert_eq!(parse_args(&args).err().as_deref(), Some(why), "{args:?}");
        }
    }

    #[test]
    fn usage_names_every_lane() {
        assert!(usage().starts_with(&format!(
            "{USAGE_HEAD} <statusline|pane|window> --session <id>"
        )));
    }
}
