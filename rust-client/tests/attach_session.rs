// The relaunch helper as the daemon drives it: handed a running agent and a
// plan, it waits for the agent to exit, starts it again as its own child by
// the plan's arguments (the resume once a transcript is saved, else the fresh
// start), holds the session on the daemon's socket while it runs, passes a
// termination on to it, and exits with its status. `sleep` stands in for the
// agent: the helper starts the same executable the original ran.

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
    original: Child,
    helper: Child,
}

impl Drop for Scene {
    fn drop(&mut self) {
        let _ = self.original.kill();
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

fn scene() -> Scene {
    let root = private_dir();
    let daemon = UnixListener::bind(root.join("d")).unwrap();
    daemon.set_nonblocking(true).unwrap();
    let handoff = root.join("h");
    fs::create_dir(&handoff).unwrap();
    fs::set_permissions(&handoff, fs::Permissions::from_mode(0o700)).unwrap();
    let original = Command::new(SLEEP).arg("60").spawn().unwrap();
    let helper = Command::new(env!("CARGO_BIN_EXE_cc-candybar"))
        .args([
            "attach-session",
            handoff.to_str().unwrap(),
            &std::process::id().to_string(),
            &original.id().to_string(),
            &fs::canonicalize(SLEEP).unwrap().to_string_lossy(),
        ])
        .env("TMUX_PANE", "%9")
        .env("CC_CANDYBAR_SOCKET", root.join("d"))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    Scene {
        root,
        daemon,
        original,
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

// The daemon's side of a handoff, up to the helper starting the agent again.
fn hand_off(scene: &mut Scene, transcript: &Path) {
    let address = scene.root.join("h/launch");
    let mut socket = until("the handoff socket", || UnixStream::connect(&address).ok());
    let mut reader = BufReader::new(socket.try_clone().unwrap());
    let hello: Value = serde_json::from_str(&hear(&mut reader)).unwrap();
    assert_eq!(hello["protocol"], "candybar-attach-session-v3");
    assert_eq!(hello["argv"], json!([SLEEP, "60"]));
    let plan = json!({
        "agent": "claude-code",
        "session": "sid-1",
        "cwd": scene.root,
        "env": { "PATH": "/bin:/usr/bin" },
        "transcript": transcript,
        "had_transcript": false,
        "resume": ["not-a-duration"],
        "start": ["60"],
        "launch_id": "launch-1",
    });
    say(&mut socket, &plan.to_string());
    assert_eq!(hear(&mut reader), "ready");
    say(&mut socket, "arm");
    assert_eq!(hear(&mut reader), "armed");
    scene.original.kill().unwrap();
    scene.original.wait().unwrap();
    assert_eq!(hear(&mut reader), "starting");
    assert_eq!(hear(&mut reader), "spawned");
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
    let mut scene = scene();
    let transcript = scene.root.join("none.jsonl");
    hand_off(&mut scene, &transcript);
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
    assert_eq!(hold["launched"], json!({ "kind": "hold", "sessions": ["sid-1"] }));
    // The daemon acknowledges the hold, as it does every launch it holds.
    let ack = br#"{"ok":true,"launch":"held"}"#;
    held.write_all(&(ack.len() as u32).to_be_bytes()).unwrap();
    held.write_all(ack).unwrap();
    let pid = hold["pid"].as_i64().unwrap() as i32;
    assert_ne!(pid, scene.original.id() as i32);
    // The fresh start's 60 seconds, not the resume's refusal: the agent runs
    // until the termination this process passes on to it.
    assert_eq!(unsafe { libc::kill(pid, 0) }, 0, "the started agent runs");
    assert_eq!(unsafe { libc::kill(scene.helper.id() as i32, libc::SIGTERM) }, 0);
    assert_eq!(exit_status(&mut scene), 128 + libc::SIGTERM);
    // Its exit, already waited for, closed the hold.
    assert_eq!(held.read(&mut header).unwrap(), 0);
}

#[test]
fn a_saved_session_resumes_and_its_status_is_the_helpers() {
    let mut scene = scene();
    let transcript = scene.root.join("saved.jsonl");
    fs::write(&transcript, "{}\n").unwrap();
    hand_off(&mut scene, &transcript);
    // `sleep not-a-duration`: the resume ran, and failed as sleep does.
    assert_eq!(exit_status(&mut scene), 1);
}
