// Exercise the actual terminal invocation via the private per-click link.
// The selected process is already gone. Only this daemon can supply the plan.
use serde_json::{json, Value};
use std::fs;
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const SLEEP: &str = "/bin/sleep";

struct Scene {
    root: PathBuf,
    daemon: UnixListener,
    helper: Child,
}

impl Drop for Scene {
    fn drop(&mut self) {
        let _ = self.helper.kill();
        let _ = fs::remove_dir_all(&self.root);
    }
}

// A short private directory: the handoff refuses one others can read, and a
// long socket path fails the bind.
fn private_dir() -> PathBuf {
    let mut slot = 0;
    loop {
        let root = PathBuf::from(format!("/tmp/ccb-attach-{}-{slot}", std::process::id()));
        match fs::create_dir(&root) {
            Ok(()) => {
                fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
                return root;
            }
            Err(error) if error.kind() == ErrorKind::AlreadyExists => slot += 1,
            Err(error) => panic!("cannot create {}: {error}", root.display()),
        }
    }
}

fn until<T>(what: &str, mut ready: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        if let Some(value) = ready() {
            return value;
        }
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn scene(terminal: &[(&str, &str)]) -> Scene {
    let root = private_dir();
    let daemon = UnixListener::bind(root.join("d")).unwrap();
    daemon.set_nonblocking(true).unwrap();
    let handoff = root.join("h");
    fs::create_dir(&handoff).unwrap();
    fs::set_permissions(&handoff, fs::Permissions::from_mode(0o700)).unwrap();
    let link = handoff.join("juiced");
    std::os::unix::fs::symlink(env!("CARGO_BIN_EXE_cc-candybar"), &link).unwrap();
    let helper = Command::new(&link)
        .args(["attach-session", &std::process::id().to_string()])
        .env("TERM", "xterm-256color")
        .env("TERM_PROGRAM", "iTerm.app")
        .env("BUN_OPTIONS", "--smol")
        .env("CLAUDE_CONFIG_DIR", "/other-account")
        .env_remove("TMUX")
        .env_remove("TMUX_PANE")
        .envs(terminal.iter().copied())
        .env("CC_CANDYBAR_SOCKET", root.join("d"))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    Scene {
        root,
        daemon,
        helper,
    }
}

fn say(socket: &mut UnixStream, line: &str) {
    socket.write_all(format!("{line}\n").as_bytes()).unwrap();
}

fn hear(reader: &mut impl BufRead) -> String {
    let mut line = String::new();
    reader.read_line(&mut line).unwrap();
    line.trim_end().to_string()
}

fn prepare(scene: &Scene, transcript: &Path, program: &Path) -> BufReader<UnixStream> {
    let address = scene.root.join("h/launch");
    let mut socket = until("the handoff socket", || UnixStream::connect(&address).ok());
    let mut reader = BufReader::new(socket.try_clone().unwrap());
    let hello: Value = serde_json::from_str(&hear(&mut reader)).unwrap();
    assert_eq!(hello["protocol"], "candybar-attach-session-v6");
    let plan = json!({
        "agent": "claude-code",
        "program": program,
        "session": "sid-1",
        "cwd": scene.root,
        "env": [["CLAUDE_CONFIG_DIR", null], ["CC_CANDYBAR_LAUNCH_ID", "launch-1"]],
        "preload": ["BUN_OPTIONS", "--preload /test/attach.cjs"],
        "transcript": transcript,
        "had_transcript": false,
        "resume": ["not-a-duration"],
        "start": ["60"],
        "launch_id": "launch-1",
    });
    say(&mut socket, &plan.to_string());
    reader
}

#[test]
fn disconnecting_before_the_plan_exits_without_a_launch() {
    let mut scene = scene(&[]);
    let address = scene.root.join("h/launch");
    let mut socket = BufReader::new(until("the handoff socket", || {
        UnixStream::connect(&address).ok()
    }));
    assert!(hear(&mut socket).contains("candybar-attach-session-v6"));
    drop(socket);
    assert_eq!(exit_status(&mut scene), 1);
    assert!(scene.daemon.accept().is_err());
}

fn exit_status(scene: &mut Scene) -> i32 {
    let status = until("the helper to exit", || scene.helper.try_wait().unwrap());
    let mut stderr = String::new();
    scene
        .helper
        .stderr
        .take()
        .unwrap()
        .read_to_string(&mut stderr)
        .unwrap();
    status
        .code()
        .unwrap_or_else(|| panic!("the helper died by a signal: {status:?}; said {stderr}"))
}

#[test]
fn an_unsaved_session_starts_again_under_its_id_held_until_it_exits() {
    let mut scene = scene(&[]);
    let transcript = scene.root.join("none.jsonl");
    let mut reader = prepare(&scene, &transcript, Path::new(SLEEP));
    assert_eq!(hear(&mut reader), "spawned");
    let (mut held, _) = until("the helper's hold", || scene.daemon.accept().ok());
    held.set_nonblocking(false).unwrap();
    let mut header = [0u8; 4];
    held.read_exact(&mut header).unwrap();
    let mut body = vec![0u8; u32::from_be_bytes(header) as usize];
    held.read_exact(&mut body).unwrap();
    let hold: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(hold["kind"], "launch");
    assert_eq!(hold["agent"], "claude-code");
    assert_eq!(hold["launchId"], "launch-1");
    assert_eq!(
        hold["launched"],
        json!({ "kind": "hold", "sessions": ["sid-1"] })
    );
    // The daemon acknowledges the hold, as it does every launch it holds.
    let ack = br#"{"ok":true,"launch":"held"}"#;
    held.write_all(&(ack.len() as u32).to_be_bytes()).unwrap();
    held.write_all(ack).unwrap();
    let pid = hold["pid"].as_i64().unwrap() as i32;
    assert_ne!(pid, scene.helper.id() as i32);
    // The fresh start's 60 seconds, not the resume's refusal: the agent runs
    // until the termination this process passes on to it.
    assert_eq!(unsafe { libc::kill(pid, 0) }, 0, "the started agent runs");
    assert_eq!(
        unsafe { libc::kill(scene.helper.id() as i32, libc::SIGTERM) },
        0
    );
    assert_eq!(exit_status(&mut scene), 128 + libc::SIGTERM);
    // Its exit, already waited for, closed the hold.
    assert_eq!(held.read(&mut header).unwrap(), 0);
}

#[test]
fn a_saved_session_inherits_the_pane_that_started_the_helper() {
    check_resume(
        &[
            ("TERM_PROGRAM", "tmux"),
            ("TMUX", "/tmp/current,53513,23"),
            ("TMUX_PANE", "%309"),
        ],
        "tmux\n/tmp/current,53513,23\n%309\n",
    );
}

#[test]
fn a_plain_terminal_stays_outside_tmux() {
    check_resume(&[], "iTerm.app\nunset\nunset\n");
}

fn check_resume(terminal: &[(&str, &str)], expected: &str) {
    // [LAW:behavior-not-structure] Read the resumed process's own environment
    // after the real helper crossed the socket and started it.
    let mut scene = scene(terminal);
    let transcript = scene.root.join("saved.jsonl");
    fs::write(&transcript, "{}\n").unwrap();
    let launcher = scene.root.join("launcher");
    fs::write(
        &launcher,
        r#"#!/bin/sh
printf '%s' "$1" > launched
printf '%s\n' "$TERM_PROGRAM" "${TMUX-unset}" "${TMUX_PANE-unset}" > terminal
printf '%s\n' "$BUN_OPTIONS" "${CLAUDE_CONFIG_DIR-unset}" "$CC_CANDYBAR_LAUNCH_ID" > options
exec /bin/sleep "$@"
"#,
    )
    .unwrap();
    fs::set_permissions(&launcher, fs::Permissions::from_mode(0o700)).unwrap();
    let mut reader = prepare(&scene, &transcript, &launcher);
    assert_eq!(hear(&mut reader), "spawned");
    assert_eq!(exit_status(&mut scene), 1);
    assert_eq!(
        fs::read_to_string(scene.root.join("launched")).unwrap(),
        "not-a-duration"
    );
    assert_eq!(
        fs::read_to_string(scene.root.join("terminal")).unwrap(),
        expected
    );
    assert_eq!(
        fs::read_to_string(scene.root.join("options")).unwrap(),
        "--preload /test/attach.cjs --smol\nunset\nlaunch-1\n"
    );
}
