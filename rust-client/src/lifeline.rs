// A launch's lifeline: the daemon connection that holds the sessions a
// launched agent runs for as long as it runs. The daemon ends them the moment
// the connection closes and the agent's process is gone, so this process
// holds it open and lets it close only by exiting. It mirrors the Node
// launcher's (src/agent-launch/index.ts): every connection opens with one
// `hold`, a connection that ends is opened again on the stream's backoff, and
// the hold stands once the daemon's ack is read; any other frame the daemon
// sends on it is its refusal, kept for the agent's exit.

use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use crate::follow::{
    after_stream_end, next_message, next_retry_ms, open_stream, AfterEnd, RetryEvent, StreamEnd,
    RECONNECT_FIRST_MS, RECONNECT_MAX_MS,
};
use crate::{socket_path, PROTOCOL_VERSION};

// [LAW:one-source-of-truth] Mirror LaunchRequest in
// src/daemon/foundations/protocol.ts.
const LAUNCH_KIND: &str = "launch";
const HOLD_KIND: &str = "hold";
// [LAW:one-source-of-truth] Mirror LAUNCH_HELD in
// src/daemon/foundations/protocol.ts: the one frame the daemon writes on a
// launch's connection once it holds the launch.
const HELD_KEY: &str = "launch";
const HELD: &str = "held";
// [LAW:one-source-of-truth] Mirror TELL_END_MS in src/agent-launch/index.ts:
// how long the agent's end is tried on a daemon that holds no connection of
// this launch when the agent exits. A restarting daemon binds again within
// one longest reconnect wait, so two let a restart finish without holding the
// person's shell long when no daemon comes.
const TELL_END_MS: u64 = RECONNECT_MAX_MS * 2;

// The frame every connection opens with: the agent, the launch's id (which
// the agent's environment names, so its reports say which launch they
// belong to), the process this one started, and the sessions it runs.
fn hold_frame(agent: &str, launch_id: &str, pid: u32, sessions: &[String]) -> Vec<u8> {
    serde_json::to_vec(&serde_json::json!({
        "v": PROTOCOL_VERSION,
        "kind": LAUNCH_KIND,
        "agent": agent,
        "launchId": launch_id,
        "pid": pid,
        "launched": { "kind": HOLD_KIND, "sessions": sessions },
    }))
    .expect("a hold of strings and a number serializes")
}

// [LAW:types-are-the-program] Where the hold stands: being opened (until the
// daemon's ack), standing on a connection the daemon acknowledged, or broken
// with the latest reason, waiting out the backoff.
#[derive(Debug, Clone, PartialEq)]
enum Standing {
    Opening,
    Stands,
    Broken(String),
}

const SWITCHED_OFF: &str = "the daemon switched the launch off";

// [LAW:one-source-of-truth] What an ended connection says, in words, as the
// stream's own reading of its end has it.
fn said_of(end: &StreamEnd) -> String {
    match after_stream_end(end) {
        AfterEnd::Reconnect(why) | AfterEnd::Exit(why) => why,
        AfterEnd::Off => SWITCHED_OFF.into(),
    }
}

// [LAW:one-source-of-truth] The backoff after a connection ends, by the
// follower's own rule: one the daemon acknowledged stood, as a frame does a
// follower's stream, so the next try is the first; one that ended before the
// ack is a fault and backs off.
fn retry_after(retry_ms: u64, acknowledged: bool) -> u64 {
    next_retry_ms(
        retry_ms,
        match acknowledged {
            true => RetryEvent::FrameOk,
            false => RetryEvent::Fault,
        },
    )
}

// [LAW:no-shared-mutable-globals] The one owner of the hold: its frame, where
// it stands, and the thread holding it, whose result is the daemon's refusal.
pub struct Lifeline {
    socket: PathBuf,
    frame: Vec<u8>,
    standing: Arc<Mutex<Standing>>,
    holder: JoinHandle<String>,
}

// [LAW:no-ambient-temporal-coupling] Held on its own thread, which ends only
// with a refusal: the process's exit, after its agent's, is what lets the last
// connection close.
pub fn hold(agent: &str, launch_id: &str, pid: u32, sessions: &[String]) -> Lifeline {
    hold_at(socket_path(), hold_frame(agent, launch_id, pid, sessions))
}

fn hold_at(socket: PathBuf, frame: Vec<u8>) -> Lifeline {
    let standing = Arc::new(Mutex::new(Standing::Opening));
    let holder = {
        let (socket, frame, standing) = (socket.clone(), frame.clone(), standing.clone());
        thread::spawn(move || {
            let mut retry_ms = RECONNECT_FIRST_MS;
            loop {
                let (end, acked) = match acknowledged(&socket, &frame, None) {
                    Ok(mut sock) => {
                        *standing.lock().unwrap() = Standing::Stands;
                        let end = match next_message(&mut sock) {
                            Ok((head, body)) => StreamEnd::Refused(head, body),
                            Err(end) => end,
                        };
                        (end, true)
                    }
                    Err(end) => (end, false),
                };
                match after_stream_end(&end) {
                    AfterEnd::Reconnect(why) => {
                        *standing.lock().unwrap() = Standing::Broken(why);
                        retry_ms = retry_after(retry_ms, acked);
                        thread::sleep(Duration::from_millis(retry_ms));
                    }
                    AfterEnd::Exit(reason) => return reason,
                    AfterEnd::Off => return SWITCHED_OFF.into(),
                }
            }
        })
    };
    Lifeline {
        socket,
        frame,
        standing,
        holder,
    }
}

// The daemon's word on a hold, read off its first frame.
#[derive(serde::Deserialize)]
struct Answer {
    #[serde(default)]
    ok: bool,
    #[serde(default, rename = "launch")]
    held: String,
}

// [LAW:parse-dont-validate] A connection the daemon holds the launch on: the
// hold sent and the daemon's ack read. A refusal, or a close before the ack,
// is how the attempt ended.
fn acknowledged(
    socket: &Path,
    frame: &[u8],
    wait: Option<Duration>,
) -> Result<UnixStream, StreamEnd> {
    let mut sock = open_stream(socket, frame)?;
    sock.set_read_timeout(wait)
        .map_err(|e| StreamEnd::Failed(e.to_string()))?;
    let (head, body) = next_message(&mut sock)?;
    match serde_json::from_slice::<Answer>(&body) {
        Ok(Answer { ok: true, held }) if held == HELD => Ok(sock),
        Ok(Answer { ok: true, .. }) => Err(StreamEnd::Failed(format!(
            "the daemon answered the hold with neither its {HELD_KEY:?} ack nor a refusal: {}",
            String::from_utf8_lossy(&body)
        ))),
        _ => Err(StreamEnd::Refused(head, body)),
    }
}

// One last hold, for an agent that exited while no hold stood: sent, its ack
// read, and then closed, so the daemon, holding the launch, sees its close,
// finds the agent gone and ends its sessions now. A connection that ends as
// the stream would reopen is tried again on the follower's backoff until
// TELL_END_MS has passed; a refusal is said at once.
// [LAW:dataflow-not-control-flow] exception: whether another try runs
// depends on how the last one ended and the time left.
fn final_hold(socket: &Path, frame: &[u8]) -> Result<(), String> {
    let deadline = Instant::now() + Duration::from_millis(TELL_END_MS);
    let mut retry_ms = RECONNECT_FIRST_MS;
    let mut left = Duration::from_millis(TELL_END_MS);
    loop {
        let end = match acknowledged(socket, frame, Some(left)) {
            Ok(_) => return Ok(()),
            Err(end) => end,
        };
        // The time left once this try is over, which a try waiting on a
        // daemon that never acknowledged may have spent.
        left = deadline
            .saturating_duration_since(Instant::now())
            .saturating_sub(Duration::from_millis(retry_ms));
        if !matches!(after_stream_end(&end), AfterEnd::Reconnect(_)) || left.is_zero() {
            return Err(said_of(&end));
        }
        thread::sleep(Duration::from_millis(retry_ms));
        retry_ms = retry_after(retry_ms, false);
    }
}

impl Lifeline {
    // [LAW:no-silent-failure] What the person hears of the hold once the
    // agent has exited, never while it owns the terminal: the daemon's
    // refusal, or a daemon this process could not tell of the exit.
    pub fn close(self) -> Vec<String> {
        if self.holder.is_finished() {
            let refusal = self
                .holder
                .join()
                .unwrap_or_else(|_| "the launch's hold failed".into());
            return vec![refusal];
        }
        let standing = self.standing.lock().unwrap().clone();
        match standing {
            Standing::Stands => vec![],
            Standing::Opening | Standing::Broken(_) => match final_hold(&self.socket, &self.frame) {
                Ok(()) => vec![],
                Err(why) => vec![format!(
                    "the daemon was not told the agent exited ({why}; before that: {}), so the bar keeps its session until it goes silent",
                    match standing {
                        Standing::Broken(last) => last,
                        _ => "the hold was still opening".into(),
                    }
                )],
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::os::unix::net::UnixListener;

    #[test]
    fn a_hold_names_the_agent_its_launch_its_process_and_its_sessions() {
        let frame: serde_json::Value =
            serde_json::from_slice(&hold_frame("claude-code", "L1", 42, &["sid".into()])).unwrap();
        assert_eq!(
            frame,
            serde_json::json!({
                "v": PROTOCOL_VERSION,
                "kind": "launch",
                "agent": "claude-code",
                "launchId": "L1",
                "pid": 42,
                "launched": { "kind": "hold", "sessions": ["sid"] },
            })
        );
    }

    #[test]
    fn a_connection_that_stood_retries_from_the_first_wait() {
        let grown = retry_after(RECONNECT_FIRST_MS, false);
        assert!(grown > RECONNECT_FIRST_MS);
        assert_eq!(retry_after(grown, true), RECONNECT_FIRST_MS);
    }

    fn socket_in_private_dir(name: &str) -> PathBuf {
        let dir = PathBuf::from(format!("/tmp/ccb-life-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir(&dir).unwrap();
        dir.join("s")
    }

    // A lifeline whose holder never finishes, standing where the test says.
    fn lifeline(socket: PathBuf, standing: Standing) -> Lifeline {
        Lifeline {
            socket,
            frame: hold_frame("claude-code", "L1", 7, &["sid".into()]),
            standing: Arc::new(Mutex::new(standing)),
            holder: thread::spawn(|| -> String {
                loop {
                    thread::park();
                }
            }),
        }
    }

    // The daemon's side: the frame a connection opens with.
    fn read_hold(sock: &mut UnixStream) -> serde_json::Value {
        let mut header = [0u8; 4];
        sock.read_exact(&mut header).unwrap();
        let mut body = vec![0u8; u32::from_be_bytes(header) as usize];
        sock.read_exact(&mut body).unwrap();
        serde_json::from_slice(&body).unwrap()
    }

    fn ack(sock: &mut UnixStream) {
        crate::write_frame(sock, br#"{"ok":true,"launch":"held"}"#).unwrap();
    }

    fn standing_of(line: &Lifeline) -> Standing {
        line.standing.lock().unwrap().clone()
    }

    #[test]
    fn a_hold_stands_once_the_daemon_acknowledges_it() {
        let socket = socket_in_private_dir("ack");
        let daemon = UnixListener::bind(&socket).unwrap();
        let line = hold_at(
            socket.clone(),
            hold_frame("claude-code", "L1", 7, &["sid".into()]),
        );
        let (mut sock, _) = daemon.accept().unwrap();
        assert_eq!(read_hold(&mut sock)["launched"]["kind"], "hold");
        // Sent and read, but not acknowledged: not yet standing.
        assert_eq!(standing_of(&line), Standing::Opening);
        ack(&mut sock);
        while standing_of(&line) != Standing::Stands {
            thread::yield_now();
        }
        let _ = std::fs::remove_dir_all(socket.parent().unwrap());
    }

    #[test]
    fn a_connection_closed_before_the_ack_is_retried_with_its_reason_kept() {
        let socket = socket_in_private_dir("retry");
        let daemon = UnixListener::bind(&socket).unwrap();
        let line = hold_at(
            socket.clone(),
            hold_frame("claude-code", "L1", 7, &["sid".into()]),
        );
        let (mut first, _) = daemon.accept().unwrap();
        read_hold(&mut first);
        drop(first);
        // The retry comes after the backoff, by which time the failure is
        // kept as the hold's latest.
        let (mut second, _) = daemon.accept().unwrap();
        assert_eq!(read_hold(&mut second)["launched"]["kind"], "hold");
        assert_eq!(
            standing_of(&line),
            Standing::Broken("daemon closed the stream".into())
        );
        ack(&mut second);
        while standing_of(&line) != Standing::Stands {
            thread::yield_now();
        }
        let _ = std::fs::remove_dir_all(socket.parent().unwrap());
    }

    #[test]
    fn an_agent_that_exits_while_the_hold_is_broken_is_held_once_more_until_acknowledged() {
        let socket = socket_in_private_dir("final");
        let daemon = UnixListener::bind(&socket).unwrap();
        let closing = {
            let line = lifeline(
                socket.clone(),
                Standing::Broken("daemon closed the stream".into()),
            );
            thread::spawn(move || line.close())
        };
        let (mut sock, _) = daemon.accept().unwrap();
        let hold = read_hold(&mut sock);
        assert_eq!(hold["launched"]["kind"], "hold");
        assert_eq!(hold["pid"], 7);
        // The last hold waits for the daemon's ack before it closes.
        assert!(!closing.is_finished());
        ack(&mut sock);
        let said = closing.join().unwrap();
        assert!(said.is_empty(), "{said:?}");
        let mut rest = [0u8; 1];
        assert_eq!(sock.read(&mut rest).unwrap(), 0, "closed after the ack");
        let _ = std::fs::remove_dir_all(socket.parent().unwrap());
    }

    // A daemon restarting as the agent exits: the last hold is tried again
    // on the backoff, as the Node launcher's is, and the restarted daemon is
    // told.
    #[test]
    fn a_last_hold_a_restarting_daemon_closed_is_tried_again_until_acknowledged() {
        let socket = socket_in_private_dir("restart");
        let daemon = UnixListener::bind(&socket).unwrap();
        // The daemon's side runs apart, so a close that gives up after the
        // first try fails the assertion instead of leaving an accept waiting.
        thread::spawn(move || {
            let (mut first, _) = daemon.accept().unwrap();
            read_hold(&mut first);
            drop(first);
            let (mut second, _) = daemon.accept().unwrap();
            assert_eq!(read_hold(&mut second)["launched"]["kind"], "hold");
            ack(&mut second);
        });
        let said = lifeline(
            socket.clone(),
            Standing::Broken("daemon closed the stream".into()),
        )
        .close();
        assert!(said.is_empty(), "{said:?}");
        let _ = std::fs::remove_dir_all(socket.parent().unwrap());
    }

    // A daemon that takes the last hold and never answers it: the hold gives
    // up within the bound, saying the daemon's silence.
    #[test]
    fn a_last_hold_no_daemon_answers_gives_up_within_the_bound() {
        let socket = socket_in_private_dir("silent");
        let daemon = UnixListener::bind(&socket).unwrap();
        let taken = thread::spawn(move || {
            let mut held = Vec::new();
            for sock in daemon.incoming().take(8) {
                held.push(sock.unwrap());
            }
            held
        });
        // Closed apart, so a hold that never gives up fails here.
        let (done, closed) = std::sync::mpsc::channel();
        let line = lifeline(
            socket.clone(),
            Standing::Broken("daemon closed the stream".into()),
        );
        thread::spawn(move || done.send(line.close()));
        let said = closed
            .recv_timeout(Duration::from_millis(TELL_END_MS + 500))
            .expect("the last hold gives up within TELL_END_MS");
        assert_eq!(said.len(), 1);
        assert!(!said[0].contains("nvalid argument"), "{said:?}");
        drop(taken);
        let _ = std::fs::remove_dir_all(socket.parent().unwrap());
    }

    #[test]
    fn an_agent_that_exits_with_no_daemon_to_tell_is_said_with_the_last_failure() {
        let socket = socket_in_private_dir("none");
        let said = lifeline(
            socket.clone(),
            Standing::Broken("daemon closed the stream".into()),
        )
        .close();
        assert_eq!(said.len(), 1);
        assert!(said[0].contains("not told the agent exited"), "{said:?}");
        assert!(said[0].contains("daemon closed the stream"), "{said:?}");
        let _ = std::fs::remove_dir_all(socket.parent().unwrap());
    }

    #[test]
    fn a_hold_that_stands_closes_with_the_process_and_says_nothing() {
        let socket = socket_in_private_dir("stands");
        assert!(lifeline(socket.clone(), Standing::Stands)
            .close()
            .is_empty());
        let _ = std::fs::remove_dir_all(socket.parent().unwrap());
    }

    #[test]
    fn a_refusal_is_the_holders_result() {
        let socket = socket_in_private_dir("refused");
        let daemon = UnixListener::bind(&socket).unwrap();
        let line = hold_at(
            socket.clone(),
            hold_frame("claude-code", "L1", 7, &["sid".into()]),
        );
        let (mut sock, _) = daemon.accept().unwrap();
        let refusal = br#"{"ok":false,"code":"BAD_REQUEST","error":"launch refused: no"}"#;
        crate::write_frame(&mut sock, refusal).unwrap();
        while !line.holder.is_finished() {
            thread::yield_now();
        }
        let said = line.close();
        assert_eq!(said.len(), 1);
        assert!(said[0].contains("launch refused: no"), "{said:?}");
        let _ = std::fs::remove_dir_all(socket.parent().unwrap());
    }
}
