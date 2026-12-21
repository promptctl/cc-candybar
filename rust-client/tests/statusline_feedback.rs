use serde_json::{json, Value};
use std::fs;
use std::io::{ErrorKind, Read, Write};
use std::os::unix::net::UnixListener;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

const WAIT: &str = "\x1b[1mCandybar · waiting for daemon…\x1b[0m\n";
const DEFAULT_TIMEOUT: &str =
    "\x1b[1mCandybar timed out\x1b[0m · tail -n 40 ~/.local/state/cc-candybar/daemon.log\n";
const XDG_TIMEOUT: &str =
    "\x1b[1mCandybar timed out\x1b[0m · tail -n 40 \"$XDG_STATE_HOME/cc-candybar/daemon.log\"\n";

struct Client {
    home: PathBuf,
}

impl Client {
    fn new() -> Self {
        // Socket tests need a short path.
        Self::under(Path::new("/tmp"))
    }

    fn under(root: &Path) -> Self {
        // Reserve a directory atomically, even when tests start together
        // or a previous run left a directory.
        let mut slot = 0;
        loop {
            let home = root.join(format!("ccb-feedback-{}-{slot}", std::process::id()));
            match fs::create_dir(&home) {
                Ok(()) => return Self { home },
                Err(error) if error.kind() == ErrorKind::AlreadyExists => slot += 1,
                Err(error) => panic!("cannot create {}: {error}", home.display()),
            }
        }
    }

    fn cache(&self) -> PathBuf {
        self.home.join(".cache/cc-candybar/last-render/feedback")
    }

    // The backup statusline of this client's hook, which names only its
    // directory: the row a tick with no frame draws above its failure's line.
    fn backup(&self) -> String {
        format!("{}\n", self.home.file_name().unwrap().to_str().unwrap())
    }

    fn state(&self) -> PathBuf {
        self.home.join(".local/state/cc-candybar")
    }

    // What an install leaves: a bundle, and the state dir's record naming it.
    fn install(&self) -> PathBuf {
        let bundle = self.home.join("installed/dist/index.mjs");
        fs::create_dir_all(bundle.parent().unwrap()).unwrap();
        fs::write(&bundle, "").unwrap();
        fs::create_dir_all(self.state()).unwrap();
        fs::write(
            self.state().join("host-bundle"),
            format!("{}\n", bundle.display()),
        )
        .unwrap();
        bundle
    }

    // A `node` on this client's PATH that records how it was started, in place
    // of a daemon.
    fn node_that_records_its_arguments(&self) -> PathBuf {
        // [LAW:no-ambient-temporal-coupling] A concurrent fork can still hold
        // a freshly written script open for writing after this thread closes
        // it. Link a read-only fixture so exec cannot race it (ETXTBSY).
        let recorder = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/record-node.sh");
        std::os::unix::fs::symlink(recorder, self.home.join("node")).unwrap();
        self.home.join("node-args")
    }

    // Asks the binary at `exe` which bundle it runs, as an install does, and
    // returns the bundle it handed Node.
    fn ask_which_bundle(&self, exe: &PathBuf) -> String {
        let log = self.node_that_records_its_arguments();
        let output = Command::new(exe)
            .env_clear()
            .env("HOME", &self.home)
            .env("PATH", &self.home)
            .env("CC_CANDYBAR_PRINT_BUNDLE", "1")
            .stdin(Stdio::null())
            .output()
            .unwrap();
        assert!(output.status.success(), "{:?}", output.stderr);
        fs::read_to_string(&log).unwrap().trim_end().to_owned()
    }

    fn tick(&self, reply: Option<Value>, xdg_state_home: Option<&str>) -> String {
        let socket = self.home.join("host.sock");
        if let Some(reply) = reply {
            let listener = UnixListener::bind(&socket).unwrap();
            let socket = socket.clone();
            std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                // Any subsequent recovery probe must find the socket absent.
                drop(listener);
                fs::remove_file(socket).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let mut header = [0; 4];
                stream.read_exact(&mut header).unwrap();
                let length = u32::from_be_bytes(header) as usize;
                assert!((1..=65536).contains(&length));
                let mut request = vec![0; length];
                stream.read_exact(&mut request).unwrap();
                let payload = serde_json::to_vec(&reply).unwrap();
                stream
                    .write_all(&(payload.len() as u32).to_be_bytes())
                    .unwrap();
                stream.write_all(&payload).unwrap();
            });
        }
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_cc-candybar"));
        cmd.env_clear()
            .env("HOME", &self.home)
            .env("PATH", &self.home)
            .env("CC_CANDYBAR_SOCKET", socket)
            .current_dir(&self.home)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(value) = xdg_state_home {
            cmd.env("XDG_STATE_HOME", value);
        }
        let mut child = cmd.spawn().unwrap();
        let request = json!({"session_id": "feedback", "cwd": self.home});
        child
            .stdin
            .take()
            .unwrap()
            .write_all(&serde_json::to_vec(&request).unwrap())
            .unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(output.status.success(), "{:?}", output.stderr);
        String::from_utf8(output.stdout).unwrap()
    }
}

impl Drop for Client {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.home);
    }
}

fn timeout() -> Option<Value> {
    Some(json!({"ok": false, "code": "TIMEOUT", "error": "fixture"}))
}

// [LAW:behavior-not-structure] Exercise stdout and persisted frames through
// the installed-entry protocol with a private socket and private state.
#[test]
fn absent_daemon_uses_one_waiting_line_until_a_good_frame_is_available() {
    let client = Client::new();
    client.install();
    assert_eq!(
        client.tick(None, None),
        format!("{}{WAIT}", client.backup())
    );
    assert!(!client.cache().exists());
    assert_eq!(
        fs::read_to_string(client.state().join("spawn.backoff")).unwrap(),
        "1"
    );

    assert_eq!(
        client.tick(Some(json!({"ok": true, "output": "ready\n"})), None),
        "ready\n"
    );
    assert_eq!(client.tick(None, None), "ready\n");
    assert_eq!(fs::read_to_string(client.cache()).unwrap(), "ready\n");
}

// [LAW:one-source-of-truth] A client starts a host only from the bundle the
// install recorded. This client's own bundle is `<exe>/../dist/index.mjs`, a
// different file, and the host it starts must never be that one.
#[test]
fn a_cold_host_starts_from_the_recorded_bundle() {
    let client = Client::new();
    let bundle = client.install();
    let log = client.node_that_records_its_arguments();
    assert_eq!(
        client.tick(None, None),
        format!("{}{WAIT}", client.backup())
    );

    // node runs detached, after the client has exited: wait for the line it
    // wrote. The file exists before its line does, so a read of the file alone
    // can see it empty.
    let started = (0..200)
        .find_map(|_| {
            fs::read_to_string(&log)
                .ok()
                .filter(|written| written.ends_with('\n'))
                .or_else(|| {
                    std::thread::sleep(Duration::from_millis(25));
                    None
                })
        })
        .expect("the client never started node");
    assert_eq!(
        started.trim_end().split(' ').rev().collect::<Vec<_>>()[..2],
        ["daemon", bundle.to_str().unwrap()]
    );
}

#[test]
fn with_no_record_the_bar_names_the_install_and_nothing_is_started() {
    let client = Client::new();
    let log = client.node_that_records_its_arguments();
    let shown = client.tick(None, None);
    assert!(shown.starts_with(&client.backup()), "{shown:?}");
    assert!(shown.contains("no host bundle recorded — run: cc-candybar install"));
    assert!(!shown.contains("waiting for daemon"));
    // A spawn records its attempt before it forks.
    assert!(!client.state().join("spawn.cooldown").exists());
    assert!(!log.exists());
}

#[test]
fn timeouts_show_a_copyable_hint_and_keep_only_successful_frames() {
    let client = Client::new();
    // With no frame saved, the backup statusline stands above the hint.
    let backed = |hint: &str| format!("{}{hint}", client.backup());
    assert_eq!(client.tick(timeout(), None), backed(DEFAULT_TIMEOUT));
    assert_eq!(client.tick(timeout(), Some("")), backed(DEFAULT_TIMEOUT));
    let untrusted = client.home.join("path with \"quote\"\n\x1b[31m");
    assert_eq!(
        client.tick(timeout(), untrusted.to_str()),
        backed(XDG_TIMEOUT)
    );
    assert!(!client.cache().exists());
    assert!(!client.state().exists());
    assert!(!untrusted.exists());

    // The hint is the row under the frame's last drawn one, however the
    // frame ended.
    for frame in ["first row\nsecond row", "new row\n", "open row\n\n"] {
        assert_eq!(
            client.tick(Some(json!({"ok": true, "output": frame})), None),
            frame
        );
        let expected = format!("{}\n{DEFAULT_TIMEOUT}", frame.trim_end_matches('\n'));
        assert_eq!(client.tick(timeout(), None), expected);
        assert_eq!(fs::read_to_string(client.cache()).unwrap(), frame);
    }
    // A saved frame that drew nothing is no bar to keep: the backup
    // statusline stands above the hint, as with no frame saved.
    assert_eq!(
        client.tick(Some(json!({"ok": true, "output": "\n"})), None),
        "\n"
    );
    assert_eq!(client.tick(timeout(), None), backed(DEFAULT_TIMEOUT));
    assert!(!client.state().join("spawn.cooldown").exists());
}

// A render the host refuses is no bar to wait for: the backup statusline
// stands above the refusal's line, even with a frame saved.
#[test]
fn a_refused_render_shows_its_reason_under_the_backup_statusline() {
    let client = Client::new();
    let frame = "saved row\n";
    assert_eq!(
        client.tick(Some(json!({"ok": true, "output": frame})), None),
        frame
    );
    let refused = json!({"ok": false, "code": "BAD_REQUEST", "error": "fixture"});
    let shown = client.tick(Some(refused), None);
    let line = shown
        .strip_prefix(&client.backup())
        .unwrap_or_else(|| panic!("no backup row first: {shown:?}"));
    assert!(
        line.contains("cc-candybar") && line.contains("fixture"),
        "{line:?}"
    );
    assert!(!shown.contains("saved row"), "{shown:?}");
}

// An install asks the statusline's client which bundle it runs. The shipped
// binary hands the question to Node, naming the bundle beside itself, and reads
// no stdin: an install asks with nothing on it.
#[test]
fn the_bundle_question_goes_to_node_with_the_bundle_beside_the_binary() {
    let client = Client::new();
    assert_eq!(
        client.ask_which_bundle(&PathBuf::from(env!("CARGO_BIN_EXE_cc-candybar"))),
        beside_the_binary()
    );
}

// A statusLine command can name a symlink to the binary. The bundle beside the
// binary is beside the file the link reaches, not beside the link.
#[test]
fn a_symlink_to_the_binary_names_the_bundle_beside_the_binary() {
    let client = Client::new();
    let link = client.home.join("linked/bin/cc-candybar");
    fs::create_dir_all(link.parent().unwrap()).unwrap();
    std::os::unix::fs::symlink(env!("CARGO_BIN_EXE_cc-candybar"), &link).unwrap();
    assert_eq!(client.ask_which_bundle(&link), beside_the_binary());
}

fn beside_the_binary() -> String {
    let exe = fs::canonicalize(env!("CARGO_BIN_EXE_cc-candybar")).unwrap();
    let beside = exe
        .parent()
        .unwrap()
        .join("..")
        .join("dist")
        .join("index.mjs");
    beside.to_str().unwrap().to_owned()
}

// A managed command names the checkout, even after an npm install. The
// installed executable owns the complete invocation, including native verbs.
#[test]
fn a_checkout_forwards_to_the_installed_command_before_dispatch() {
    let client = Client::new();
    client.install();
    let checkout = client.home.join("cc-candybar-native");
    std::os::unix::fs::symlink(env!("CARGO_BIN_EXE_cc-candybar"), &checkout).unwrap();
    let entry = client.home.join("installed/bin/cc-candybar");
    fs::create_dir_all(entry.parent().unwrap()).unwrap();
    let recorder = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/record-node.sh");
    std::os::unix::fs::symlink(recorder, entry).unwrap();
    let result = Command::new(&checkout)
        .env_clear()
        .env("HOME", &client.home)
        .args(["follow", "example"])
        .output()
        .unwrap();
    assert!(result.status.success(), "{:?}", result.stderr);
    assert_eq!(
        fs::read_to_string(client.home.join("node-args")).unwrap(),
        "follow example\n"
    );
}

#[test]
fn a_legacy_record_naming_this_checkout_keeps_its_native_dispatch() {
    // [LAW:no-ambient-temporal-coupling] A concurrent fork can inherit a
    // copy's open writer and block exec with ETXTBSY. A hard link on the
    // binary's filesystem keeps the checkout path after canonicalization.
    let binary = Path::new(env!("CARGO_BIN_EXE_cc-candybar"));
    let client = Client::under(binary.parent().unwrap());
    let bundle = client.install().canonicalize().unwrap();
    fs::write(
        client.state().join("host-bundle"),
        format!("{}\n", bundle.display()),
    )
    .unwrap();
    let checkout = client.home.join("installed/bin/cc-candybar-native");
    fs::create_dir_all(checkout.parent().unwrap()).unwrap();
    fs::hard_link(binary, &checkout).unwrap();
    let output = Command::new(&checkout)
        .env_clear()
        .env("HOME", &client.home)
        .args(["follow", "--help"])
        .output()
        .unwrap();
    assert!(String::from_utf8_lossy(&output.stdout).contains("usage: cc-candybar follow"));
}
