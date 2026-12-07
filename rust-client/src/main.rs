// Native render-path client for cc-candybar.
//
// Replaces `node dist/index.mjs` on the statusline hot path, and runs the one
// subcommand of its own, `follow` (follow.rs), for a long-lived process that
// should not cost a Node runtime. Every other subcommand (install, daemon,
// daemon-stats, url-handle, install-url-handler, --help) transparently execs
// the Node fallback so this binary stays minimal.
//
// Wire format mirrors src/daemon/foundations/protocol.ts:
//   - 4-byte big-endian length prefix
//   - UTF-8 JSON body
//   - 16 MiB cap
// Every mirrored const (protocol version, frame cap/header, timeouts) is
// kept in lockstep with the TS sources via scripts/check-protocol.mjs.
//
// Timeouts mirror src/daemon/client.ts: 50ms connect, 150ms total.
//
// On transient daemon failure: obtain_daemon_kick() runs a fire-and-forget acquire
// gated by an existence-as-lock spawn.lock file (open with O_CREAT | O_EXCL,
// release by unlink — same primitive the Node runtime uses so the two
// interoperate). The actual one-daemon invariant is enforced by atomic
// bind() inside the daemon itself; the spawn.lock is the thundering-herd
// optimization that prevents N clients from each forking a Node process
// when one suffices.

mod deadline_stream;
mod error_glyph;
mod follow;
mod launch;

use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::env;
use std::ffi::OsString;
use std::fs::File;
use std::io::{self, Read, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

// [LAW:one-source-of-truth] Every const below mirrors the TS wire contract
// (src/daemon/foundations/protocol.ts, src/daemon/client.ts); scripts/check-protocol.mjs
// diffs each one, so a drift fails prepublishOnly instead of shipping.
pub(crate) const PROTOCOL_VERSION: u32 = 5;
const SESSION_RENDER_KIND: &str = "render-session";
const ENVIRONMENT_NEEDED: &str = "environment";
const UNKNOWN_REQUEST_KIND: &str = "unknown kind";
const CONNECT_TIMEOUT: Duration = Duration::from_millis(50);
const TOTAL_BUDGET: Duration = Duration::from_millis(150);
const MAX_FRAME_BYTES: u32 = 16 * 1024 * 1024;
const FRAME_HEADER_BYTES: usize = 4;

fn main() {
    let argv: Vec<String> = env::args().collect();

    let asked_which_bundle = env::var_os(PRINT_BUNDLE_ENV).is_some_and(|v| !v.is_empty());
    match dispatch(&argv, unsafe { libc::isatty(0) } == 1, asked_which_bundle) {
        Dispatch::Native(run) => run(&argv[2..]),
        Dispatch::Node => {
            exec_node_fallback(&argv);
            eprintln!("cc-candybar: failed to exec node fallback");
            std::process::exit(1);
        }
        Dispatch::Render => {}
    }

    // Parse stdin once for the request and the session's last-render cache.
    let parsed = match parse_stdin() {
        Ok(p) => p,
        Err(BadInput::Msg(msg)) => {
            eprintln!("cc-candybar: {msg}");
            std::process::exit(1);
        }
    };
    let session_id = parsed.session_id.as_deref();

    // [LAW:types-are-the-program] Only Transient warrants a kick, and only
    // Ok may write the good-frame cache. Busy must report the timeout even
    // when a cached frame is available. A kick would race the live listener.
    let output = match render(&argv, &parsed.hook_data) {
        RenderOutcome::Ok(output) => {
            let _ = io::stdout().write_all(output.as_bytes());
            if let Some(sid) = session_id {
                let _ = write_last_render(sid, &output);
            }
            std::process::exit(0);
        }
        RenderOutcome::Transient(_cause) => match obtain_daemon_kick() {
            KickOutcome::Kicked => session_id
                .and_then(read_last_render)
                .unwrap_or_else(error_glyph::format_waiting_glyph),
            // [LAW:no-silent-failure] Nothing is starting, so the waiting
            // indicator or a cached frame would promise a host that never
            // comes: the bar says what to run, and stderr says why.
            KickOutcome::Refused(refusal) => {
                eprintln!("cc-candybar: host not started: {refusal}");
                error_glyph::format_host_bundle_glyph(&refusal)
            }
        },
        RenderOutcome::Busy => {
            let frame = session_id.and_then(read_last_render);
            let xdg_state_home = env::var_os("XDG_STATE_HOME");
            error_glyph::format_timeout_glyph(frame.as_deref(), xdg_state_home.as_deref())
        }
        RenderOutcome::Permanent(cause) => error_glyph::format_permanent_glyph(&cause),
    };
    let _ = io::stdout().write_all(output.as_bytes());
}

struct ParsedInput {
    hook_data: serde_json::Value,
    session_id: Option<String>,
}

fn parse_stdin() -> Result<ParsedInput, BadInput> {
    let mut buf = Vec::with_capacity(4096);
    io::stdin()
        .read_to_end(&mut buf)
        .map_err(|e| BadInput::Msg(format!("stdin read: {e}")))?;
    if buf.is_empty() {
        return Err(BadInput::Msg(
            "no input on stdin (this tool reads hook data from Claude Code)".into(),
        ));
    }
    let hook_data: serde_json::Value =
        serde_json::from_slice(&buf).map_err(|e| BadInput::Msg(format!("stdin not JSON: {e}")))?;
    let session_id = hook_data
        .get("session_id")
        .and_then(|v| v.as_str())
        .map(str::to_owned);
    Ok(ParsedInput {
        hook_data,
        session_id,
    })
}

// --- argv dispatch -------------------------------------------------------

// [LAW:one-source-of-truth] Every subcommand is Node's except the ones this
// binary runs itself, named here and nowhere else — Node does not spell them
// (it refuses them as unknown, which is what a Node-shim install, with no
// native binary, says), and scripts/check-protocol.mjs holds this list apart
// from Node's SUBCOMMANDS so neither shadows the other. A native subcommand
// owns its whole argv, `--help` included.
type NativeSubcommand = fn(&[String]) -> !;
const NATIVE_SUBCOMMANDS: [(&str, NativeSubcommand); 1] = [("follow", follow::run)];

fn native_subcommand(argv: &[String]) -> Option<NativeSubcommand> {
    let first = argv.get(1)?;
    NATIVE_SUBCOMMANDS
        .iter()
        .find(|(name, _)| name == first)
        .map(|&(_, run)| run)
}

// Every other subcommand is Node's: a subcommand is structurally a positional
// first arg (a word, not a flag); the render path is invoked with no args, or
// flags only, so it never has one. Discriminating on that shape — rather than a
// hand-maintained name list — means a subcommand Node adds (schema/vars/…)
// works here with no Rust mirror to update and no drift to ship. `stdin_is_tty`
// is injected so this is a pure, testable function.
//
// Bare flags that are questions for a human, not render options: they are the
// one non-structural case, so they are named here — and the test
// `dispatch_routes_every_node_flag_to_node` enumerates the contract so a
// spelling dropped from this list fails loudly rather than silently falling
// through to "no input on stdin".
const NODE_FLAGS: [&str; 4] = ["--help", "-h", "--version", "-V"];

// Mirrors PRINT_BUNDLE_ENV in src/cli-flags.ts (diffed by check-protocol).
const PRINT_BUNDLE_ENV: &str = "CC_CANDYBAR_PRINT_BUNDLE";

// Where an invocation runs.
enum Dispatch {
    Native(NativeSubcommand),
    Node,
    Render,
}

// [LAW:single-enforcer] The one decision of where an invocation runs. Node
// answers which bundle this client runs (src/cli-flags.ts): the bundle this
// binary execs is the one it names, so the question goes there whatever the
// command line asks, a native subcommand included.
fn dispatch(argv: &[String], stdin_is_tty: bool, asked_which_bundle: bool) -> Dispatch {
    if asked_which_bundle {
        return Dispatch::Node;
    }
    if let Some(run) = native_subcommand(argv) {
        return Dispatch::Native(run);
    }
    if should_dispatch_to_node(argv, stdin_is_tty) {
        Dispatch::Node
    } else {
        Dispatch::Render
    }
}

fn should_dispatch_to_node(argv: &[String], stdin_is_tty: bool) -> bool {
    // --help / -h / --version / -V anywhere → Node answers.
    if argv.iter().any(|a| NODE_FLAGS.contains(&a.as_str())) {
        return true;
    }
    // A positional first arg (not a flag) is a subcommand → Node owns it.
    if let Some(first) = argv.get(1) {
        if !first.starts_with('-') {
            return true;
        }
    }
    // No subcommand, but stdin is a TTY → Node prints the "needs input from
    // Claude Code" error. We mirror the check rather than reproducing the message.
    stdin_is_tty
}

fn exec_node_fallback(argv: &[String]) {
    let script = match dist_index_path() {
        Some(p) => p,
        None => {
            eprintln!("cc-candybar: cannot locate dist/index.mjs");
            std::process::exit(1);
        }
    };
    // [LAW:single-enforcer] All Command::new goes through launch.rs.
    let argv_tail: Vec<String> = argv.iter().skip(1).cloned().collect();
    let err = launch::exec_node_replace(&script, &argv_tail);
    eprintln!("cc-candybar: exec node failed: {err}");
}

// The crateDigest of the rust-client crate this binary was built from, as
// `just install-rust` hands it to the build (scripts/crate-digest.ts over
// src/source-digest.ts — the one digest function); None for a build that
// passed none (CI's, a bare `cargo build`). Cargo rebuilds when it changes.
const RUST_SOURCE: Option<&str> = option_env!("CC_CANDYBAR_RUST_SOURCE");

// [LAW:one-source-of-truth] Mirrors ClientHint in src/client-hint.ts: the
// native client names the bundle it execs (dist_index_path) — the one rule a
// bundle is named by — and its build stamp, where an empty one (a variable
// set blank) names nothing and is no stamp. Pure over both so the test below
// pins the shape.
fn client_hint(bundle: Option<PathBuf>, source: Option<&str>) -> Option<serde_json::Value> {
    let bundle = bundle?;
    Some(serde_json::json!({
        "kind": "native",
        "bundle": bundle.to_string_lossy(),
        "source": source.filter(|s| !s.is_empty()),
    }))
}

fn dist_index_path() -> Option<PathBuf> {
    // <binary_dir>/../dist/index.mjs — works for both the in-package layout
    // (bin/cc-candybar → ../dist/index.mjs) and the platform-package layout
    // since the binary placed by postinstall lives at the same relative path.
    // The binary's real path, since darwin names a symlinked executable by the
    // link, whose directory holds no bundle.
    let exe = env::current_exe().ok()?.canonicalize().ok()?;
    let dir = exe.parent()?;
    Some(dir.join("..").join("dist").join("index.mjs"))
}

// --- render path ---------------------------------------------------------

// [LAW:types-are-the-program] Mirrors ClientOutcome in src/daemon/client.ts.
// The variant *is* the recovery decision: Transient warrants a kick; Busy
// (a live daemon that ran out of time: its own TIMEOUT, or this client's clock
// on the connect or the deadline) and Permanent do not. Conflating them — which is
// what the previous shape did, returning Result<String, _> with everything
// bucketed into a single failure tag — was the load-bearing half of the
// 452-corpse spiral (kz8.5).
#[derive(Debug)]
#[allow(dead_code)] // payload fields read only via Debug
pub enum RenderOutcome {
    Ok(String),
    Transient(TransientCause),
    Busy,
    Permanent(PermanentCause),
}

#[derive(Debug)]
#[allow(dead_code)] // payload strings read only via Debug
pub enum TransientCause {
    Unreachable(String),
    Io(String),
}

#[derive(Debug)]
pub enum PermanentCause {
    VersionMismatch { client_v: u32, daemon_v: u32 },
    BadRequest(String),
    RenderFailed(String),
    // A setting the user controls refuses the request (an animation lane
    // switched off). The render path never asks for one; the arm keeps the
    // error-code vocabulary whole (scripts/check-protocol.mjs).
    SwitchedOff(String),
    MalformedResponse(String),
}

// BadInput is a startup-time parse failure on stdin — it is *not* a render
// outcome. It exits 1 in main() before any wire activity happens.
#[derive(Debug)]
enum BadInput {
    Msg(String),
}

// [LAW:one-source-of-truth] The compact request carries observations that
// cannot be derived from the host's saved environment, including the native
// client's live TTY geometry and the bundle it is running with.
fn client_hints(request: &mut serde_json::Value) {
    request["parentPid"] = serde_json::json!(unsafe { libc::getppid() });
    let (term_cols, term_rows) = detect_term_extents();
    if let Some(cols) = term_cols {
        request["termCols"] = serde_json::Value::from(cols);
    }
    if let Some(rows) = term_rows {
        request["termRows"] = serde_json::Value::from(rows);
    }
    if let Some(client) = client_hint(dist_index_path(), RUST_SOURCE) {
        request["client"] = client;
    }
}

// The full render request remains readable by daemons that only accept
// the legacy environment hints.
fn legacy_hints(request: &mut serde_json::Value, cwd: &std::path::Path) {
    request["ssh"] = serde_json::Value::from(detect_ssh());
    // tmux is UNCONDITIONAL too: `null` is the affirmative "not in tmux", an
    // object is the tmux facts — absence stays "client too old to report".
    request["tmux"] = detect_tmux();
    // configEnv is CONDITIONAL like termCols: an unset-or-empty variable is
    // the affirmative "no override", spelled as an absent field.
    if let Some(path) = detect_config_env(cwd) {
        request["configEnv"] = serde_json::Value::from(path);
    }
    // claudeConfigDir is CONDITIONAL too: unset-or-empty is the default
    // Claude Code directory, spelled as an absent field.
    if let Some(dir) = detect_claude_config_dir(cwd) {
        request["claudeConfigDir"] = serde_json::Value::from(dir);
    }
    // terminalEnv is UNCONDITIONAL like tmux: always an object, a variable the
    // environment does not set left out of it — absence stays "client too old
    // to report".
    request["terminalEnv"] = detect_terminal_env();
    // attachPid is CONDITIONAL like claudeConfigDir: absent when no attach
    // launcher set it in this session's Claude Code. Both runtimes send the one set of
    // environmental hints, whether or not the host they reach reads this one.
    if let Some(pid) = env::var(ATTACHED_PID_VARIABLE)
        .ok()
        .and_then(|marker| positive_u32(&marker))
    {
        request["attachPid"] = serde_json::Value::from(pid);
    }
}

type SessionEnvironment = BTreeMap<String, String>;

// [LAW:one-source-of-truth] The daemon hashes this same compact JSON array
// of pairs sorted by UTF-8 key bytes. An ordered map also ensures the digest
// represents exactly the keys that the full render will send.
fn environment_key(environment: &SessionEnvironment) -> serde_json::Result<String> {
    let pairs: Vec<_> = environment.iter().collect();
    let encoded = serde_json::to_vec(&pairs)?;
    Ok(format!("{:x}", Sha256::digest(encoded)))
}

// The current host derives its hints from the snapshot. Only an older host
// needs the separate environmental hints as well.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum EnvironmentReport {
    Snapshot,
    WithLegacyHints,
}

fn requested_report(response: &serde_json::Value) -> Option<EnvironmentReport> {
    match response.get("ok")?.as_bool()? {
        true if response.get("need")?.as_str()? == ENVIRONMENT_NEEDED => {
            Some(EnvironmentReport::Snapshot)
        }
        false
            if response.get("code")?.as_str()? == "BAD_REQUEST"
                && response.get("error")?.as_str()? == UNKNOWN_REQUEST_KIND =>
        {
            Some(EnvironmentReport::WithLegacyHints)
        }
        _ => None,
    }
}

fn render(argv: &[String], hook_data: &serde_json::Value) -> RenderOutcome {
    let deadline = Instant::now() + TOTAL_BUDGET;
    // [LAW:one-source-of-truth] The same instant on the wall clock, stated on
    // the request so the daemon's wait ends early enough to answer before we
    // hang up (src/daemon/foundations/request-deadline.ts). A clock set before 1970 states
    // nothing, the old client's silence, rather than a deadline in the past.
    let deadline_epoch_ms = (std::time::SystemTime::now() + TOTAL_BUDGET)
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as u64);
    let cwd = match env::current_dir() {
        Ok(p) => p.to_string_lossy().into_owned(),
        Err(e) => return RenderOutcome::Transient(TransientCause::Io(e.to_string())),
    };
    // JSON carries only UTF-8, so a byte that is not UTF-8 reads as U+FFFD,
    // as it does in the Node client. One snapshot supplies the key and any
    // later transmission of the environment on this request.
    let environment: SessionEnvironment = env::vars_os()
        .map(|(name, value)| {
            (
                name.to_string_lossy().into_owned(),
                value.to_string_lossy().into_owned(),
            )
        })
        .collect();
    let env_key = match environment_key(&environment) {
        Ok(key) => key,
        Err(e) => {
            return RenderOutcome::Permanent(PermanentCause::MalformedResponse(format!(
                "encode environment key: {e}"
            )))
        }
    };
    let mut request = serde_json::json!({
        "v": PROTOCOL_VERSION,
        "kind": SESSION_RENDER_KIND,
        "hookData": hook_data,
        "args": argv,
        "cwd": cwd,
        "envKey": env_key,
    });
    if let Some(ms) = deadline_epoch_ms {
        request["deadline"] = serde_json::Value::from(ms);
    }
    client_hints(&mut request);
    let socket = socket_path();
    let response = match exchange_render(&request, &socket, deadline) {
        Ok(response) => response,
        Err(outcome) => return outcome,
    };
    let Some(report) = requested_report(&response) else {
        return interpret_response(response);
    };

    request["kind"] = serde_json::Value::from("render");
    request["env"] = serde_json::Value::Object(
        environment
            .into_iter()
            .map(|(name, value)| (name, serde_json::Value::String(value)))
            .collect(),
    );
    if report == EnvironmentReport::WithLegacyHints {
        legacy_hints(&mut request, Path::new(&cwd));
    }
    // [LAW:no-ambient-temporal-coupling] The reply grants one retry under
    // the original deadline, including its second connection.
    exchange_render(&request, &socket, deadline).map_or_else(|outcome| outcome, interpret_response)
}

fn exchange_render(
    request: &serde_json::Value,
    socket: &Path,
    deadline: Instant,
) -> Result<serde_json::Value, RenderOutcome> {
    let body = serde_json::to_vec(request).map_err(|e| {
        RenderOutcome::Permanent(PermanentCause::MalformedResponse(format!(
            "encode request: {e}"
        )))
    })?;
    let budget = remaining_or_io(deadline).map_err(classify_io_error)?;
    let sock = connect_with_timeout(socket, CONNECT_TIMEOUT.min(budget)).map_err(classify_io_error)?;
    let mut sock = deadline_stream::DeadlineStream::new(sock, deadline).map_err(classify_io_error)?;
    write_frame(&mut sock, &body).map_err(classify_io_error)?;
    let resp_body = read_frame(&mut sock).map_err(classify_io_error)?;
    serde_json::from_slice(&resp_body).map_err(|e| {
        RenderOutcome::Permanent(PermanentCause::MalformedResponse(format!(
            "decode response: {e}"
        )))
    })
}

// [LAW:types-are-the-program] One place that turns a wire-level response
// into a typed outcome — mirrors interpretResponse() in src/daemon/client-transport.ts.
// Every non-ok wire code maps to exactly one variant; TIMEOUT is Busy: the
// daemon answered, so it is up and a respawn cures nothing.
fn interpret_response(resp: serde_json::Value) -> RenderOutcome {
    let ok = resp.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    if ok {
        return match resp.get("output").and_then(|v| v.as_str()) {
            Some(output) => RenderOutcome::Ok(output.to_string()),
            None => RenderOutcome::Permanent(PermanentCause::MalformedResponse(
                "ok response missing output".into(),
            )),
        };
    }
    let code = resp
        .get("code")
        .and_then(|v| v.as_str())
        .unwrap_or("UNKNOWN");
    let msg = resp
        .get("error")
        .and_then(|v| v.as_str())
        .unwrap_or("(no error message)")
        .to_string();
    match code {
        "VERSION_MISMATCH" => {
            // Older daemons may not echo daemonV; fall back to 0 so the
            // glyph (chunk 2) can render "client v3 ≠ daemon v?" rather
            // than parse the human error string.
            let daemon_v = resp
                .get("daemonV")
                .and_then(|v| v.as_u64())
                .map(|n| n as u32)
                .unwrap_or(0);
            RenderOutcome::Permanent(PermanentCause::VersionMismatch {
                client_v: PROTOCOL_VERSION,
                daemon_v,
            })
        }
        "TIMEOUT" => RenderOutcome::Busy,
        "BAD_REQUEST" => RenderOutcome::Permanent(PermanentCause::BadRequest(msg)),
        "RENDER_FAILED" => RenderOutcome::Permanent(PermanentCause::RenderFailed(msg)),
        "SWITCHED_OFF" => RenderOutcome::Permanent(PermanentCause::SwitchedOff(msg)),
        _ => RenderOutcome::Permanent(PermanentCause::MalformedResponse(format!(
            "unknown error code: {code}"
        ))),
    }
}

// [LAW:no-defensive-null-guards] Connect/read/write errors come from the
// trust boundary with the kernel. Each known errno kind maps to a typed
// cause; unknown kinds fall through to Io. We never silently bucket
// these into a stringified failure that loses the recovery signal.
//
// [LAW:one-type-per-behavior] TimedOut/WouldBlock are Busy, as the daemon's own
// TIMEOUT is. A dead daemon never times out: a missing socket file is NotFound
// and an unbound one ConnectionRefused, both immediate. So a timeout, on the
// connect or after it, means a listener holds the socket and the live owner
// would win the bind against a kick's candidate. The one miss: a starved
// client whose timer beats that immediate error reports a dead daemon busy,
// and the next tick kicks it. Mirrors `interpretException`.
//
// [LAW:one-type-per-behavior] InvalidData/InvalidInput come from
// write_frame/read_frame when the protocol layer detects an oversized
// frame — that is a protocol violation, not a connection failure. The
// daemon is alive and produced garbage; respawning would hit the same
// response. Route to MalformedResponse so the recovery class matches the
// TS mirror's `interpretException` for the equivalent protocol error.
fn classify_io_error(e: io::Error) -> RenderOutcome {
    use io::ErrorKind::*;
    match e.kind() {
        ConnectionRefused | NotFound => {
            RenderOutcome::Transient(TransientCause::Unreachable(e.to_string()))
        }
        TimedOut | WouldBlock => RenderOutcome::Busy,
        InvalidData | InvalidInput => {
            RenderOutcome::Permanent(PermanentCause::MalformedResponse(e.to_string()))
        }
        _ => RenderOutcome::Transient(TransientCause::Io(e.to_string())),
    }
}

// Returns the remaining time before the deadline as a Duration, or an
// io::Error with kind TimedOut so the caller's classify_io_error converts
// it correctly. Replaces the old `remaining()` which used a custom error
// type; this shape lets the deadline check share the IO error path.
fn remaining_or_io(deadline: Instant) -> io::Result<Duration> {
    deadline
        .checked_duration_since(Instant::now())
        .filter(|duration| !duration.is_zero())
        .ok_or_else(|| io::Error::new(io::ErrorKind::TimedOut, "deadline exceeded"))
}

// Pure terminal-geometry capture — no subprocess, no shell-out. Mirrors
// detectTermExtent in src/term-extent.ts: the env var first (COLUMNS / LINES, set
// by Bash/Zsh and propagated to hook commands by Claude Code), then
// TIOCGWINSZ on stderr (typically a TTY when run as a Claude hook — stdin is
// the hook JSON pipe). Each axis is None when neither source has a usable
// value; the daemon treats absence as "unknown" and applies its own default.
fn detect_term_extents() -> (Option<u32>, Option<u32>) {
    // One ioctl answers both axes; a failed call leaves both zero, which the
    // per-axis fold below reads as "no TTY answer" the same as an env miss.
    let mut ws = libc::winsize {
        ws_row: 0,
        ws_col: 0,
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    let rc = unsafe { libc::ioctl(libc::STDERR_FILENO, libc::TIOCGWINSZ, &mut ws) };
    let (tty_cols, tty_rows) = if rc == 0 {
        (ws.ws_col as u32, ws.ws_row as u32)
    } else {
        (0, 0)
    };
    (
        detect_term_extent(env::var("COLUMNS").ok(), tty_cols),
        detect_term_extent(env::var("LINES").ok(), tty_rows),
    )
}

// [LAW:one-source-of-truth] An environment value read as a positive count
// or id: what `parse::<u32>` reads, above zero. The TS client's positiveU32
// (src/utils/positive-u32.ts) mirrors it, and both suites pin the same table.
fn positive_u32(text: &str) -> Option<u32> {
    text.parse::<u32>().ok().filter(|&n| n > 0)
}

// [LAW:one-type-per-behavior] Columns and rows are the same fact about two
// axes: env var, then the TTY's answer, then None. Zero is "no answer" on
// both sources.
fn detect_term_extent(env_value: Option<String>, tty_extent: u32) -> Option<u32> {
    env_value
        .as_deref()
        .and_then(positive_u32)
        .or(Some(tty_extent).filter(|&n| n > 0))
}

// The env vars an SSH login shell inherits from sshd — mirrors SSH_ENV_VARS in
// src/client-hints.ts, diffed by scripts/check-protocol.mjs. Both runtimes must agree
// on what "SSH" means, or the native fast path and the node fallback would
// report the same session differently.
const SSH_ENV_VARS: [&str; 3] = ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"];

// [LAW:dataflow-not-control-flow] A fold over the vocabulary above. Total by
// construction: reading our own env always yields an answer, so "no var set"
// is the affirmative "local", never a failed detection.
fn detect_ssh() -> bool {
    SSH_ENV_VARS
        .iter()
        .any(|name| env::var(name).is_ok_and(|v| !v.is_empty()))
}

// The tmux facts the client reports — mirrors
// TMUX_ENV in src/tmux-hint.ts (socket var, pane var, Claude Code's truecolor
// switch), diffed by scripts/check-protocol.mjs. Both runtimes must agree on
// what "in tmux" means, or the native fast path and the node fallback would
// report the same session differently.
// Named roles, read by name: a reordering cannot change which variable plays
// which part, and the check diffs `role=VAR` pairs against the TS object.
struct TmuxEnv {
    socket: &'static str,
    pane: &'static str,
    truecolor: &'static str,
}
const TMUX_ENV: TmuxEnv = TmuxEnv {
    socket: "TMUX",
    pane: "TMUX_PANE",
    truecolor: "CLAUDE_CODE_TMUX_TRUECOLOR",
};

// The explicit config path the session's shell carries — mirrors CONFIG_ENV
// in src/config-hint.ts, diffed by scripts/check-protocol.mjs. The daemon is
// detached and reads no CC_CANDYBAR_CONFIG of its own (brandon-config-5g8:
// an override set on the client never reached a running daemon), so only the
// client can report it — absolute, resolved against this client's cwd, since
// the daemon would resolve a relative one against whichever shell spawned it
// (brandon-config-nuq6) and accepts only an absolute hint.
const CONFIG_ENV: &str = "CC_CANDYBAR_CONFIG";

fn detect_config_env(cwd: &std::path::Path) -> Option<String> {
    let home = env::home_dir().and_then(|h| h.to_str().map(String::from));
    config_env_hint(env::var(CONFIG_ENV).ok(), cwd, home)
}

// [LAW:dataflow-not-control-flow] Total by construction, like detect_ssh:
// unset-or-empty is the affirmative "no override" (`None`), never a failure.
// A set value is detectConfigEnv's rule (src/config-hint.ts →
// resolveUserPath): `~` expanded against `home`, then resolved against `cwd`.
fn config_env_hint(
    raw: Option<String>,
    cwd: &std::path::Path,
    home: Option<String>,
) -> Option<String> {
    let raw = raw.filter(|v| !v.is_empty())?;
    Some(resolve_against(cwd, &expand_home(&raw, home)))
}

// expandHome in src/utils/user-path.ts: only bare `~` and `~/…` name the
// home directory; `~alice/…` stays literal. `home` is env::home_dir, which
// on POSIX — the one platform this client ships for — reads HOME and falls
// back to the password database, as Node's os.homedir() does.
fn expand_home(value: &str, home: Option<String>) -> String {
    match home {
        Some(home) if value == "~" || value.starts_with("~/") => format!("{home}{}", &value[1..]),
        _ => value.to_string(),
    }
}

// The variable that moves Claude Code's configuration directory — mirrors
// CLAUDE_CONFIG_DIR_ENV in src/claude-settings.ts, diffed by
// scripts/check-protocol.mjs. The daemon reads the session's settings.json
// from it, and its own env and cwd answer for whichever session spawned it, so
// only the client can resolve it: the first entry of the comma list, made
// absolute against this client's cwd — detectClaudeConfigDir's rule.
const CLAUDE_CONFIG_DIR_ENV: &str = "CLAUDE_CONFIG_DIR";

// [LAW:one-source-of-truth] Mirrors ATTACHED_PID_VARIABLE (src/attach-launcher.ts),
// diffed by scripts/check-protocol.mjs: the pid the attach launcher sets inside
// the Claude Code it attaches.
const ATTACHED_PID_VARIABLE: &str = "CC_EXTRA_ATTACHED_PID";

fn detect_claude_config_dir(cwd: &std::path::Path) -> Option<String> {
    claude_config_dir_hint(env::var(CLAUDE_CONFIG_DIR_ENV).ok(), cwd)
}

// [LAW:dataflow-not-control-flow] Total by construction, like
// config_env_hint: unset, empty, or a blank first entry is the default
// directory (`None`).
fn claude_config_dir_hint(raw: Option<String>, cwd: &std::path::Path) -> Option<String> {
    let raw = raw?;
    let first = raw.split(',').next().unwrap_or("").trim();
    if first.is_empty() {
        return None;
    }
    Some(resolve_against(cwd, first))
}

// [LAW:one-source-of-truth] Node's `path.resolve(cwd, value)`, which both TS
// hints above are spelled with: an absolute value stands as it is, a relative
// one is joined to `cwd`, and the result is normalised lexically — `.`, a
// repeated or trailing separator, and `..` (which pops, stopping at the root)
// — so the two runtimes report one string for one environment.
fn resolve_against(cwd: &std::path::Path, value: &str) -> String {
    use std::path::Component;
    let mut resolved = std::path::PathBuf::new();
    for component in cwd.join(value).components() {
        match component {
            Component::ParentDir => {
                resolved.pop();
            }
            Component::CurDir => {}
            other => resolved.push(other),
        }
    }
    resolved.to_string_lossy().into_owned()
}

// The variables a terminal emulator sets to name itself — mirrors
// TERMINAL_ENV_VARS in src/terminal-hint.ts, diffed by
// scripts/check-protocol.mjs. They cross raw, by name: which terminal a value
// means is left to whatever reads them.
const TERMINAL_ENV_VARS: [&str; 5] = [
    "TERM_PROGRAM",
    "TERM_PROGRAM_VERSION",
    "TERM",
    "ITERM_PROFILE",
    "XDG_CONFIG_HOME",
];

fn detect_terminal_env() -> serde_json::Value {
    terminal_env_hint(|name| env::var(name).ok())
}

// [LAW:dataflow-not-control-flow] Total by construction, like tmux_hint:
// always an object, an unset-or-empty variable left out of it —
// detectTerminalEnv's rule. Pure over the lookup so test/contract/unit/terminal-hint.test.ts's
// table can be run against it.
fn terminal_env_hint(raw: impl Fn(&str) -> Option<String>) -> serde_json::Value {
    TERMINAL_ENV_VARS
        .iter()
        .filter_map(|name| {
            let value = raw(name).filter(|v| !v.is_empty())?;
            Some((name.to_string(), serde_json::Value::from(value)))
        })
        .collect::<serde_json::Map<String, serde_json::Value>>()
        .into()
}

fn detect_tmux() -> serde_json::Value {
    let raw = |name: &str| env::var(name).ok();
    tmux_hint(
        raw(TMUX_ENV.socket),
        raw(TMUX_ENV.pane),
        raw(TMUX_ENV.truecolor),
    )
}

// [LAW:dataflow-not-control-flow] Total by construction, like detect_ssh:
// `Null` is the affirmative "not in tmux" (TMUX or TMUX_PANE unset-or-empty),
// an object is the facts. `socket` is the part of TMUX before its first comma
// (the value is `socket,server-pid,session-id`); `truecolor` is the switch's
// value, or `null` for unset-or-empty — both falsy to Claude Code's own
// truthiness test. Pure over the three raw env values so a table can be run
// against it.
fn tmux_hint(
    tmux: Option<String>,
    pane: Option<String>,
    truecolor: Option<String>,
) -> serde_json::Value {
    let non_empty = |v: Option<String>| v.filter(|v| !v.is_empty());
    match (non_empty(tmux), non_empty(pane)) {
        (Some(tmux), Some(pane)) => serde_json::json!({
            "socket": tmux.split(',').next().unwrap_or(""),
            "pane": pane,
            "truecolor": non_empty(truecolor),
        }),
        _ => serde_json::Value::Null,
    }
}

// Path families — must agree with src/daemon/paths.ts or the client can't
// find the daemon's socket.
//
// The socket path is independent of XDG_STATE_HOME (see socket_path()).
// State files (spawn.lock) and caches (last-render) still use XDG roots.

// [LAW:one-source-of-truth] Mirrors tmux's /tmp/tmux-<uid>/default model.
// UID is kernel identity — not overridable by any env var. CC_CANDYBAR_SOCKET
// is the only explicit override for intentional multi-instance use.
fn socket_path() -> PathBuf {
    if let Some(s) = env::var_os("CC_CANDYBAR_SOCKET").filter(|s| !s.is_empty()) {
        return PathBuf::from(s);
    }
    let uid = unsafe { libc::getuid() };
    PathBuf::from(format!("/tmp/cc-candybar-{uid}/socket"))
}

fn state_dir() -> PathBuf {
    if let Some(xdg) = env::var_os("XDG_STATE_HOME").filter(|s| !s.is_empty()) {
        return Path::new(&xdg).join("cc-candybar");
    }
    let home = env::var_os("HOME").unwrap_or_else(|| OsString::from("/"));
    Path::new(&home)
        .join(".local")
        .join("state")
        .join("cc-candybar")
}

// --- per-session last-render cache ---------------------------------------
//
// On every successful render we drop the output bytes at
// $XDG_CACHE_HOME/cc-candybar/last-render/<sid> (default ~/.cache/cc-candybar/...).
// On a transient miss, keep showing the previous frame while the listener
// starts. On a timeout, show it above the timeout diagnostic.
//
// Per XDG Base Directory spec, regenerable caches live under $XDG_CACHE_HOME,
// separate from state such as the daemon log and spawn limiter files.
//
// Atomicity: write to a sibling tmp file then rename. A torn cache file
// would render as garbled ANSI for one frame; rename is cheap insurance.

fn last_render_dir() -> PathBuf {
    cache_dir().join("last-render")
}

fn cache_dir() -> PathBuf {
    if let Some(xdg) = env::var_os("XDG_CACHE_HOME").filter(|s| !s.is_empty()) {
        return Path::new(&xdg).join("cc-candybar");
    }
    let home = env::var_os("HOME").unwrap_or_else(|| OsString::from("/"));
    Path::new(&home).join(".cache").join("cc-candybar")
}

// Allow only [a-zA-Z0-9_-]. Claude session IDs are UUIDs, so this is the
// identity function in practice; the sanitizer exists so a malformed
// session_id can't traverse out of the cache directory.
fn safe_session_id(sid: &str) -> Option<String> {
    if sid.is_empty() || sid.len() > 128 {
        return None;
    }
    if sid
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        Some(sid.to_owned())
    } else {
        None
    }
}

fn write_last_render(sid: &str, output: &str) -> io::Result<()> {
    let safe = match safe_session_id(sid) {
        Some(s) => s,
        None => return Ok(()), // skip — never error the user-visible path
    };
    let dir = last_render_dir();
    std::fs::create_dir_all(&dir)?;
    let final_path = dir.join(&safe);
    let tmp_path = dir.join(format!("{safe}.tmp.{}", std::process::id()));
    std::fs::write(&tmp_path, output.as_bytes())?;
    std::fs::rename(&tmp_path, &final_path)?;
    Ok(())
}

fn read_last_render(sid: &str) -> Option<String> {
    let safe = safe_session_id(sid)?;
    let path = last_render_dir().join(&safe);
    std::fs::read_to_string(&path).ok()
}

// --- framing -------------------------------------------------------------

fn write_frame<W: Write>(w: &mut W, body: &[u8]) -> io::Result<()> {
    let len = body.len();
    if len > MAX_FRAME_BYTES as usize {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("frame too large: {len}"),
        ));
    }
    let header = (len as u32).to_be_bytes();
    w.write_all(&header)?;
    w.write_all(body)?;
    w.flush()?;
    Ok(())
}

fn read_frame<R: Read>(r: &mut R) -> io::Result<Vec<u8>> {
    let mut header = [0u8; FRAME_HEADER_BYTES];
    r.read_exact(&mut header)?;
    let len = u32::from_be_bytes(header);
    if len > MAX_FRAME_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("frame too large: {len}"),
        ));
    }
    let mut body = vec![0u8; len as usize];
    r.read_exact(&mut body)?;
    Ok(body)
}

// --- connect with timeout ------------------------------------------------

// std::os::unix::net::UnixStream has no connect_timeout. Roll our own:
// spawn a thread that does the blocking connect, recv with timeout. On
// timeout the thread is left to finish naturally (it'll get
// ECONNREFUSED/connect quickly and exit). For a 50ms budget this is
// cheaper than nonblocking + poll bookkeeping.
fn connect_with_timeout(path: &Path, timeout: Duration) -> io::Result<UnixStream> {
    let (tx, rx) = mpsc::channel();
    let p = path.to_path_buf();
    thread::spawn(move || {
        // Sending the owned stream also closes a late connection when its
        // caller has already timed out and dropped the receiver.
        let _ = tx.send(UnixStream::connect(&p));
    });
    match rx.recv_timeout(timeout) {
        Ok(result) => result,
        Err(_) => Err(io::Error::new(io::ErrorKind::TimedOut, "connect timeout")),
    }
}

// --- obtain-daemon primitive --------------------------------------------
//
// [LAW:single-enforcer] One entry point on the Rust side for "obtain a
// daemon." The atomic bind() inside the daemon is the load-bearing exclusion;
// the existence-as-lock spawn.lock (open with O_CREAT | O_EXCL, release by
// unlink) is a thundering-herd optimization that prevents N concurrent
// clients from each forking a Node process when one would do.
//
// [LAW:dataflow-not-control-flow] The caller does not get to choose whether
// to spawn — it asks for a daemon, this function decides. The bind() inside
// the daemon ensures that even if this function spawns "redundantly" the
// duplicate daemon exits immediately at bind().
//
// Fire-and-forget shape: the current render is already lost (we hit
// obtain_daemon_kick on a render failure); we just want a daemon to be alive
// for the next refresh. The lock is released by explicit remove_file at the
// end of obtain_daemon_kick; if the client crashes mid-window, the time-based
// staleness reclaim in try_acquire_spawn_lock unlinks files older than 10s.
// Total work inside this fn is bounded by a few syscalls plus an optional
// fork+execve.

// Mirrors src/daemon/acquire.ts KICK_CONTENDED_OVERRIDE_MS. If the spawn.lock
// has existed longer than this, the kick path assumes the holder crashed
// mid-spawn and overrides — bind() inside the daemon arbitrates duplicates.
const KICK_CONTENDED_OVERRIDE_MS: u128 = 2_000;

// [LAW:one-source-of-truth] The spawn-RATE bound. spawn.lock dedups spawns at one
// INSTANT; this bounds them over TIME. The kick releases spawn.lock milliseconds
// after forking, before the 0.5-3s Node boot window, so during an outage every
// render tick re-spawns (spawn rate ≈ tick rate → process-table exhaustion). One
// file's mtime (SPAWN_COOLDOWN_FILE) records the last spawn ATTEMPT; both runtimes
// consult it. Mirrors src/daemon/acquire.ts SPAWN_COOLDOWN_MS — check-protocol
// diffs this value so a drift fails prepublishOnly.
const SPAWN_COOLDOWN_MS: u128 = 3_000;

// Mirrors src/daemon/paths.ts SPAWN_COOLDOWN_FILE (diffed by check-protocol).
// The cooldown file lives beside spawn.lock in the daemon state dir; both
// runtimes must name the SAME file or the rate bound splits in two.
const SPAWN_COOLDOWN_FILE: &str = "spawn.cooldown";

// [LAW:one-source-of-truth] Sibling of spawn.cooldown: that file's mtime
// answers "when was a spawn last attempted"; this file's content answers
// "how many attempts in a row have failed to converge on a live daemon" — the
// consecutive-non-convergence streak that widens the cooldown window (see
// effective_cooldown_ms below). Mirrors src/daemon/paths.ts SPAWN_BACKOFF_FILE,
// diffed by check-protocol. Only the Node daemon ever resets it (it's the only
// process that knows "a daemon just bound the socket"); the Rust client only
// reads and increments it.
const SPAWN_BACKOFF_FILE: &str = "spawn.backoff";

// Mirrors src/daemon/acquire.ts SPAWN_BACKOFF_CAP_MS / SPAWN_BACKOFF_MAX_STREAK
// (diffed by check-protocol). 3_000ms << 5 = 96_000ms, already past the 60s
// cap, so 5 is sufficient — not tuned to any particular outage length, just
// enough to saturate before the shift could ever overflow u128.
const SPAWN_BACKOFF_CAP_MS: u128 = 60_000;
const SPAWN_BACKOFF_MAX_STREAK: u32 = 5;

// [LAW:one-source-of-truth] The staleness window shared by two spawn-side
// policies: try_acquire_spawn_lock reclaims a spawn.lock older than this, and
// claim_spawn_cooldown treats a spawn.cooldown mtime more than this in the
// future as garbage. One fact, one constant (mirrors Node's module-level
// STALE_LOCK_MS in src/daemon/acquire.ts). Mirrored TS↔Rust and diffed by
// check-protocol: claim_spawn_cooldown applies it to the SAME shared
// spawn.cooldown file both runtimes read, so a drift would make them disagree
// on whether to spawn given identical on-disk state.
const STALE_LOCK_MS: u64 = 10_000;

// [LAW:one-type-per-behavior] Mirror of Node's LockOutcome — both runtimes
// distinguish "held / contended / error" so a Rust kick and a Node kick
// recover from the same failure modes at the same rates.
enum LockOutcome {
    Held(PathBuf),
    Contended,
    Error(String),
}

// [LAW:types-are-the-program] Mirrors KickOutcome in src/daemon/acquire.ts: a
// kick ran its lock-and-spawn path, or the install's record gave it no bundle
// to start a host from. The refusal carries why, for the bar and the log.
pub enum KickOutcome {
    Kicked,
    Refused(HostBundleRefusal),
}

#[derive(Debug)]
pub enum HostBundleRefusal {
    Unrecorded,
    Unusable(String),
}

impl std::fmt::Display for HostBundleRefusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            HostBundleRefusal::Unrecorded => {
                write!(f, "no host bundle is recorded: run `cc-candybar install`")
            }
            HostBundleRefusal::Unusable(why) => write!(f, "{why}"),
        }
    }
}

// [LAW:one-source-of-truth] The bundle the install runs the host from: one
// line, an absolute path, in the state dir. Mirrors src/daemon/paths.ts
// HOST_BUNDLE_FILE (diffed by check-protocol); the install and a checkout's
// deploy write it through one step (src/install/record.ts). A client's own
// bundle never starts the host.
const HOST_BUNDLE_FILE: &str = "host-bundle";

fn host_bundle_path() -> PathBuf {
    state_dir().join(HOST_BUNDLE_FILE)
}

// [LAW:parse-dont-validate] Mirrors readHostBundle in src/daemon/host-bundle.ts:
// the crossing from the record's text to a bundle a spawn can run. Ok is an
// absolute path that exists; the refusal says why there is none.
fn read_host_bundle(record: &Path) -> Result<PathBuf, HostBundleRefusal> {
    let text = match std::fs::read_to_string(record) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Err(HostBundleRefusal::Unrecorded)
        }
        Err(e) => {
            return Err(HostBundleRefusal::Unusable(format!(
                "{}: {e}",
                record.display()
            )))
        }
    };
    let bundle = PathBuf::from(text.trim());
    if !bundle.is_absolute() {
        return Err(HostBundleRefusal::Unusable(format!(
            "{} does not hold an absolute path",
            record.display()
        )));
    }
    // Only a missing file is "does not exist": `Path::exists` answers false to
    // every stat failure, so an unsearchable directory would read as a wrong path.
    match std::fs::metadata(&bundle) {
        Ok(_) => Ok(bundle),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            Err(HostBundleRefusal::Unusable(format!(
                "{} names {}, which does not exist",
                record.display(),
                bundle.display()
            )))
        }
        Err(e) => Err(HostBundleRefusal::Unusable(format!(
            "{} names {}, which cannot be read: {e}",
            record.display(),
            bundle.display()
        ))),
    }
}

fn obtain_daemon_kick() -> KickOutcome {
    match read_host_bundle(&host_bundle_path()) {
        Ok(bundle) => {
            kick_with(&bundle);
            KickOutcome::Kicked
        }
        Err(refusal) => KickOutcome::Refused(refusal),
    }
}

fn kick_with(bundle: &Path) {
    // Re-check first: a daemon may have come up between our render failure
    // and now. Cheap probe — if it's listening we have nothing to do.
    if can_connect(&socket_path(), Duration::from_millis(20)) {
        return;
    }

    match try_acquire_spawn_lock() {
        LockOutcome::Held(lock_path) => {
            // Re-check connect — a daemon may have come up between our
            // first probe and our lock acquisition.
            if !can_connect(&socket_path(), Duration::from_millis(20)) {
                spawn_daemon_rate_limited(bundle);
            }
            // [LAW:one-type-per-behavior] Release by unlinking — Node uses
            // the same semantics so a Rust kick and a Node kick agree on
            // lock state.
            let _ = std::fs::remove_file(&lock_path);
        }
        LockOutcome::Contended => {
            // [LAW:dataflow-not-control-flow] Typical contention means
            // another caller is in the spawn window — trust them. BUT: if
            // the lock has been held suspiciously long (crashed holder), the
            // bind() inside the daemon can still arbitrate, so override.
            if let Some(age_ms) = spawn_lock_age_ms() {
                if age_ms > KICK_CONTENDED_OVERRIDE_MS {
                    eprintln!(
                        "cc-candybar: spawn-lock held {age_ms}ms (likely crashed holder) — spawning unlocked"
                    );
                    spawn_daemon_rate_limited(bundle);
                }
            }
        }
        LockOutcome::Error(reason) => {
            // [LAW:dataflow-not-control-flow] Lock error must not be a hard
            // stop on availability — spawn.lock is an optimization, bind()
            // is load-bearing. Mirror Node's obtainDaemonKick behavior.
            eprintln!("cc-candybar: spawn-lock unavailable ({reason}) — spawning unlocked");
            spawn_daemon_rate_limited(bundle);
        }
    }
}

// [LAW:single-enforcer] Every Rust spawn site routes through here so the
// spawn-rate bound is applied at exactly one boundary — mirror of Node's
// cooldownGatedSpawn in src/daemon/acquire.ts. On cooldown we do nothing: a
// spawn was attempted within SPAWN_COOLDOWN_MS and is likely still booting, and
// the kick is fire-and-forget so "already in flight" is a complete answer.
fn spawn_daemon_rate_limited(bundle: &Path) {
    if !claim_spawn_cooldown() {
        return;
    }
    spawn_daemon_detached(bundle);
}

// [LAW:one-source-of-truth] Mirror of Node's claimSpawnCooldown. Returns true —
// and RECORDS the attempt (updating spawn.cooldown's mtime to now, advancing
// spawn.backoff's streak) — when a spawn is permitted; false when an attempt
// was recorded within the EFFECTIVE cooldown window (SPAWN_COOLDOWN_MS,
// widened by effective_cooldown_ms(streak) once consecutive attempts have
// failed to converge — see brandon-daemon-lifecycle-gad.3). Recording-on-grant
// (BEFORE the fork) means a failed fork still counts, so a broken binary is
// not retried in a tight loop.
//
// [LAW:no-silent-failure] A record whose mtime is more than the stale-lock
// window (10s, matching try_acquire_spawn_lock) in the future is garbage (clock
// skew, a touched file); it would otherwise read as "cooldown active forever"
// and wedge the spawn path. We warn and fail toward ALLOWING the spawn. A small
// negative age is just precision skew between the wall clock and the fs mtime —
// that still counts as a just-recorded attempt, so the cooldown window is
// [-STALE_LOCK_MS, SPAWN_COOLDOWN_MS). The mtime IS the timestamp, so there is
// no content to misparse.
fn claim_spawn_cooldown() -> bool {
    let cooldown_path = spawn_cooldown_path();
    let backoff_path = spawn_backoff_path();
    let streak = read_backoff_streak(&backoff_path);
    let decision = cooldown_decision(
        cooldown_age_ms(&cooldown_path),
        effective_cooldown_ms(streak),
    );
    // [LAW:types-are-the-program] Exhaustive match, not `if let` + `matches!` —
    // a fourth CooldownDecision variant must fail to compile here, not
    // silently fall through to "allow spawn".
    match decision {
        CooldownDecision::Deny => return false,
        CooldownDecision::AllowFutureGarbage(future_ms) => {
            eprintln!(
                "cc-candybar: spawn.cooldown mtime is {future_ms}ms in the future — ignoring and spawning"
            );
        }
        CooldownDecision::Allow => {}
    }
    record_spawn_attempt(&cooldown_path);
    // [LAW:dataflow-not-control-flow] Every granted spawn advances the streak
    // by exactly one, unconditionally — the cap lives in the read side
    // (effective_cooldown_ms) and in this min(), never as a skip.
    write_backoff_streak(&backoff_path, (streak + 1).min(SPAWN_BACKOFF_MAX_STREAK));
    true
}

// [LAW:effects-at-boundaries] The window arithmetic — the subtle part: a
// future-mtime garbage record (beyond the stale-lock window) must not pin the
// cooldown forever, while a small negative age is just precision skew between
// the wall clock and the fs mtime and still counts as a just-recorded attempt —
// is a pure function of the record's age, extracted from the fs read so it is
// unit-tested without touching the filesystem. AllowFutureGarbage carries the
// forward delta so the caller can warn loudly.
#[derive(Debug)]
enum CooldownDecision {
    Allow,
    AllowFutureGarbage(i128),
    Deny,
}

// [LAW:types-are-the-program] `cooldown_ms` is the required window, not a
// captured constant — mirrors the TS generalization in acquire.ts. The same
// pure fold serves both the base-rate check and a backed-off window from
// effective_cooldown_ms below.
fn cooldown_decision(age_ms: Option<i128>, cooldown_ms: u128) -> CooldownDecision {
    match age_ms {
        Some(age) if age < -(STALE_LOCK_MS as i128) => CooldownDecision::AllowFutureGarbage(-age),
        Some(age) if age < cooldown_ms as i128 => CooldownDecision::Deny,
        _ => CooldownDecision::Allow,
    }
}

// ─── Spawn backoff (consecutive non-convergence widens the cooldown) ──────
//
// [LAW:behavior-not-structure] Pure over the streak; no filesystem. Mirrors
// TS's effectiveCooldownMs exactly (diffed by check-protocol for the two
// constants; the arithmetic is pinned by the boundary unit tests on both
// sides, matching cooldown_decision's existing pattern).
fn effective_cooldown_ms(streak: u32) -> u128 {
    let capped = streak.min(SPAWN_BACKOFF_MAX_STREAK);
    (SPAWN_COOLDOWN_MS << capped).min(SPAWN_BACKOFF_CAP_MS)
}

fn spawn_backoff_path() -> PathBuf {
    state_dir().join(SPAWN_BACKOFF_FILE)
}

// [LAW:no-silent-failure] A missing or garbage streak file fails toward 0 —
// the same safe direction as a missing cooldown mtime (spawn permitted at the
// base rate, never wedged). Never loud here; the failure mode is "one extra
// spawn," which bind() already arbitrates.
//
// [LAW:no-defensive-null-guards] Every value this function can return is
// clamped to SPAWN_BACKOFF_MAX_STREAK before it ever reaches a caller, so
// `streak + 1` in claim_spawn_cooldown can never approach u32::MAX and
// overflow — a spawn.backoff file containing a huge-but-parseable value
// (corruption, a future writer bug) is treated the same as any other
// out-of-range input, not specially. Mirrors TS's readBackoffStreak, which
// clamps at the identical boundary for the identical reason.
fn read_backoff_streak(path: &Path) -> u32 {
    let streak = std::fs::read_to_string(path)
        .ok()
        .and_then(|s| s.trim().parse::<u32>().ok())
        .unwrap_or(0);
    streak.min(SPAWN_BACKOFF_MAX_STREAK)
}

// [LAW:no-ambient-temporal-coupling] The read-then-write here (and in
// claim_spawn_cooldown above) is not atomic across process boundaries — two
// client processes racing through a daemon-miss window can both read the
// same streak and both write the same increment, undercounting by one. This
// is an accepted, bounded trade, not an oversight: the ONLY failure
// direction is undercounting (the streak can never advance faster than
// reality), so a race just means backoff ramps a little slower than ideal —
// it can never permit MORE spawning than a race-free count would. The hard
// rate ceiling remains spawn.cooldown's mtime gate, which spawn.lock already
// serializes for the common case; this file, like spawn.lock's own
// documented thundering-herd tolerance, is a best-effort optimization on top
// of that, not a second load-bearing lock.
fn write_backoff_streak(path: &Path, streak: u32) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    // Mirrors TS's writeBackoffStreak, which sets the same 0o600 mode — kept
    // in lockstep so the file's permissions don't depend on which runtime
    // happens to create it first.
    let result = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(path)
        .and_then(|mut f| f.write_all(streak.to_string().as_bytes()));
    if let Err(e) = result {
        eprintln!("cc-candybar: could not record spawn.backoff: {e}");
    }
}

fn spawn_cooldown_path() -> PathBuf {
    state_dir().join(SPAWN_COOLDOWN_FILE)
}

// now - mtime, in ms. Positive when the file is in the past; negative for a
// future mtime (SystemTimeError carries the forward delta).
fn cooldown_age_ms(path: &Path) -> Option<i128> {
    let modified = std::fs::metadata(path).and_then(|m| m.modified()).ok()?;
    match modified.elapsed() {
        Ok(d) => Some(d.as_millis() as i128),
        Err(e) => Some(-(e.duration().as_millis() as i128)),
    }
}

fn record_spawn_attempt(path: &Path) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    // Content is human-diagnostic; the mtime is the authority. A write failure
    // means no cooldown recorded — worst case one extra spawn, which bind()
    // arbitrates — but surface it loudly rather than silently un-bound the rate.
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    if let Err(e) = std::fs::write(path, format!("{} {}\n", std::process::id(), now)) {
        eprintln!("cc-candybar: could not record spawn.cooldown: {e}");
    }
}

fn spawn_lock_age_ms() -> Option<u128> {
    let path = state_dir().join("spawn.lock");
    let modified = std::fs::metadata(&path).and_then(|m| m.modified()).ok()?;
    modified.elapsed().ok().map(|d| d.as_millis())
}

// [LAW:one-type-per-behavior] Existence-as-lock semantics matching the Node
// mirror in src/daemon/acquire.ts: open(path, O_CREAT | O_EXCL) atomically
// fails if the file already exists. Release by unlinking. Time-based
// staleness reclaim covers the case where a holder crashed before unlink.
//
// Staleness window matches Node's STALE_LOCK_MS (10s).
fn try_acquire_spawn_lock() -> LockOutcome {
    const STALE_LOCK: Duration = Duration::from_millis(STALE_LOCK_MS);
    let path = state_dir().join("spawn.lock");
    // Ensure state_dir exists; mkdir is idempotent.
    if let Some(parent) = path.parent() {
        if let Err(e) = std::fs::create_dir_all(parent) {
            return LockOutcome::Error(format!("create_dir_all: {e}"));
        }
    }
    for _ in 0..2 {
        match File::options().create_new(true).write(true).open(&path) {
            Ok(_f) => return LockOutcome::Held(path),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return LockOutcome::Error(format!("open spawn.lock: {e}")),
        }
        // File already exists. Check staleness; if stale, unlink and retry.
        let stale = std::fs::metadata(&path)
            .and_then(|m| m.modified())
            .map(|t| t.elapsed().map(|d| d > STALE_LOCK).unwrap_or(false))
            .unwrap_or(false);
        if !stale {
            return LockOutcome::Contended;
        }
        if let Err(e) = std::fs::remove_file(&path) {
            // ENOENT means a racer already reclaimed; that's the desired
            // post-condition, so retry the openSync. Anything else is real.
            if e.kind() != io::ErrorKind::NotFound {
                return LockOutcome::Error(format!("unlink stale spawn.lock: {e}"));
            }
        }
    }
    LockOutcome::Contended
}

fn can_connect(sock: &Path, timeout: Duration) -> bool {
    connect_with_timeout(sock, timeout).is_ok()
}

// [LAW:one-source-of-truth] `bundle` is the install's recorded bundle, never
// the one beside this client (dist_index_path), which is a hint about the client.
fn spawn_daemon_detached(bundle: &Path) {
    // [LAW:single-enforcer] All Command::new goes through launch.rs.
    let _ = launch::spawn_node_detached_daemon(bundle);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io;

    #[test]
    fn environment_digest_matches_node_for_numeric_unicode_and_control_values() {
        #[derive(serde::Deserialize)]
        struct Vector {
            pairs: Vec<(String, String)>,
            sha256: String,
        }
        let vector: Vector = serde_json::from_str(include_str!(
            "../../test/fixtures/session-environment-key.json"
        ))
        .unwrap();
        let environment = vector.pairs.into_iter().collect();
        assert_eq!(environment_key(&environment).unwrap(), vector.sha256);
    }

    #[test]
    fn only_a_challenge_or_an_exact_legacy_refusal_requests_full_environment() {
        use serde_json::json;

        for (response, report) in [
            (
                json!({"ok": true, "need": "environment"}),
                Some(EnvironmentReport::Snapshot),
            ),
            (
                json!({"ok": false, "code": "BAD_REQUEST", "error": "unknown kind", "daemonV": 3}),
                Some(EnvironmentReport::WithLegacyHints),
            ),
            (json!({"ok": true, "output": "render"}), None),
            (json!({"ok": true, "need": "other"}), None),
            (
                json!({"ok": false, "code": "BAD_REQUEST", "error": "unknown kind format"}),
                None,
            ),
            (
                json!({"ok": false, "code": "RENDER_FAILED", "error": "unknown kind"}),
                None,
            ),
            (
                json!({"code": "BAD_REQUEST", "error": "unknown kind"}),
                None,
            ),
            (
                json!({"ok": false, "code": "TIMEOUT", "need": "environment"}),
                None,
            ),
        ] {
            assert_eq!(requested_report(&response), report, "{response}");
        }
    }

    #[test]
    fn an_expired_retry_budget_is_busy_before_connecting() {
        let reply = exchange_render(
            &serde_json::json!({"kind": "render"}),
            Path::new("/this socket is never reached"),
            Instant::now() - Duration::from_millis(1),
        );
        assert!(matches!(reply, Err(RenderOutcome::Busy)));
    }

    // The same table as test/contract/unit/term-extent.test.ts: both runtimes must read
    // the same COLUMNS/LINES value from the same shell, or neither.
    #[test]
    fn claude_config_dir_hint_resolves_the_first_entry_against_cwd() {
        let cwd = std::path::Path::new("/work/proj");
        let hint = |raw: Option<&str>| claude_config_dir_hint(raw.map(String::from), cwd);
        assert_eq!(hint(None), None);
        assert_eq!(hint(Some("")), None);
        assert_eq!(hint(Some(" ,/b")), None);
        assert_eq!(
            hint(Some("/home/u/.claude-work")),
            Some("/home/u/.claude-work".into())
        );
        assert_eq!(hint(Some(" /a , /b")), Some("/a".into()));
        assert_eq!(
            hint(Some(".claude-work")),
            Some("/work/proj/.claude-work".into())
        );
        assert_eq!(hint(Some("../x/./y/")), Some("/work/x/y".into()));
        assert_eq!(hint(Some("../cfg//x/.")), Some("/work/cfg/x".into()));
        assert_eq!(hint(Some("/m/../../..")), Some("/".into()));
    }

    // The same table as test/contract/unit/config-hint.test.ts.
    #[test]
    fn config_env_hint_resolves_against_cwd_and_home() {
        let cwd = std::path::Path::new("/work/proj");
        let hint =
            |raw: Option<&str>| config_env_hint(raw.map(String::from), cwd, Some("/home/u".into()));
        assert_eq!(hint(None), None);
        assert_eq!(hint(Some("")), None);
        assert_eq!(hint(Some("/etc/bar.json5")), Some("/etc/bar.json5".into()));
        assert_eq!(
            hint(Some("examples/demo.json5")),
            Some("/work/proj/examples/demo.json5".into())
        );
        assert_eq!(hint(Some("../x/./y.json5")), Some("/work/x/y.json5".into()));
        assert_eq!(hint(Some("~/bar.json5")), Some("/home/u/bar.json5".into()));
        assert_eq!(hint(Some("~")), Some("/home/u".into()));
        assert_eq!(
            hint(Some("~alice/c.json5")),
            Some("/work/proj/~alice/c.json5".into())
        );
    }

    // A directory of the test's own under the system's temporary one, removed
    // when the test's guard drops.
    struct Scratch(PathBuf);
    impl Scratch {
        fn new(name: &str) -> Scratch {
            let dir = std::env::temp_dir().join(format!(
                "cc-candybar-host-bundle-{name}-{}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Scratch(dir)
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn the_recorded_bundle_that_exists_is_the_host_bundle() {
        let scratch = Scratch::new("recorded");
        let bundle = scratch.0.join("index.mjs");
        std::fs::write(&bundle, "").unwrap();
        let record = scratch.0.join("host-bundle");
        std::fs::write(&record, format!("{}\n", bundle.display())).unwrap();
        assert_eq!(read_host_bundle(&record).ok(), Some(bundle));
    }

    #[test]
    fn no_record_is_unrecorded_and_says_to_run_the_install() {
        let scratch = Scratch::new("absent");
        let refusal = read_host_bundle(&scratch.0.join("host-bundle")).unwrap_err();
        assert!(matches!(refusal, HostBundleRefusal::Unrecorded));
        assert!(refusal.to_string().contains("cc-candybar install"));
    }

    #[test]
    fn a_record_that_names_nothing_usable_is_refused_with_its_reason() {
        let scratch = Scratch::new("unusable");
        let record = scratch.0.join("host-bundle");
        let gone = scratch.0.join("gone.mjs");
        for (text, reason) in [
            (format!("{}\n", gone.display()), "does not exist"),
            ("dist/index.mjs\n".to_string(), "absolute path"),
            (String::new(), "absolute path"),
        ] {
            std::fs::write(&record, text).unwrap();
            match read_host_bundle(&record) {
                Err(HostBundleRefusal::Unusable(why)) => assert!(why.contains(reason), "{why}"),
                other => panic!("expected an unusable record, got {other:?}"),
            }
        }
    }

    #[test]
    fn client_hint_names_the_bundle_and_the_build_stamp() {
        let bundle = PathBuf::from("/opt/cc/bin/../dist/index.mjs");
        assert_eq!(
            client_hint(Some(bundle.clone()), Some("abc")),
            Some(serde_json::json!({
                "kind": "native",
                "bundle": "/opt/cc/bin/../dist/index.mjs",
                "source": "abc",
            }))
        );
        assert_eq!(
            client_hint(Some(bundle), None),
            Some(serde_json::json!({
                "kind": "native",
                "bundle": "/opt/cc/bin/../dist/index.mjs",
                "source": null,
            }))
        );
        assert_eq!(
            client_hint(Some(PathBuf::from("/b")), Some("")),
            client_hint(Some(PathBuf::from("/b")), None)
        );
        assert_eq!(client_hint(None, Some("abc")), None);
    }

    // The same table as test/contract/unit/terminal-hint.test.ts.
    #[test]
    fn terminal_env_hint_reports_exactly_what_the_ts_client_reports() {
        let hint = |program: Option<&str>, term: Option<&str>| {
            terminal_env_hint(|name| match name {
                "TERM_PROGRAM" => program.map(String::from),
                "TERM" => term.map(String::from),
                _ => None,
            })
        };
        assert_eq!(hint(None, None), serde_json::json!({}));
        assert_eq!(hint(Some(""), Some("")), serde_json::json!({}));
        assert_eq!(
            hint(Some("iTerm.app"), None),
            serde_json::json!({ "TERM_PROGRAM": "iTerm.app" })
        );
        assert_eq!(
            hint(Some("tmux"), Some("xterm-kitty")),
            serde_json::json!({ "TERM_PROGRAM": "tmux", "TERM": "xterm-kitty" })
        );
    }

    // [LAW:one-source-of-truth] The same table as
    // test/contract/unit/positive-u32.test.ts.
    #[test]
    fn positive_u32_reads_exactly_what_the_ts_client_reads() {
        assert_eq!(positive_u32("80"), Some(80));
        assert_eq!(positive_u32("+80"), Some(80));
        assert_eq!(positive_u32("080"), Some(80));
        assert_eq!(positive_u32("4294967295"), Some(4294967295));
        for rejected in [
            "",
            "0",
            " 80",
            "80 ",
            "80.5",
            "80\n",
            "80abc",
            "-80",
            "1e3",
            "0x10",
            "4294967296",
        ] {
            assert_eq!(positive_u32(rejected), None, "{rejected:?}");
        }
    }

    #[test]
    fn detect_term_extent_reads_the_env_value_then_the_tty() {
        assert_eq!(detect_term_extent(Some("80".to_string()), 24), Some(80));
        assert_eq!(detect_term_extent(Some("x".to_string()), 24), Some(24));
        assert_eq!(detect_term_extent(None, 24), Some(24));
        assert_eq!(detect_term_extent(None, 0), None);
    }

    // The same table as the TS client's detectTmuxHint (src/tmux-hint.ts): in tmux
    // iff TMUX and TMUX_PANE are both non-empty; socket is TMUX up to its
    // first comma; truecolor is the raw value or null.
    #[test]
    fn tmux_hint_reads_exactly_what_the_ts_client_reads() {
        let s = |v: &str| Some(v.to_string());
        let socket = "/tmp/tmux-501/default,123,0";
        assert_eq!(tmux_hint(None, None, None), serde_json::Value::Null);
        assert_eq!(tmux_hint(s(socket), None, None), serde_json::Value::Null);
        assert_eq!(tmux_hint(None, s("%1"), None), serde_json::Value::Null);
        assert_eq!(tmux_hint(s(""), s("%1"), None), serde_json::Value::Null);
        assert_eq!(
            tmux_hint(s(socket), s("%1"), None),
            serde_json::json!({ "socket": "/tmp/tmux-501/default", "pane": "%1", "truecolor": null })
        );
        assert_eq!(
            tmux_hint(s(socket), s("%1"), s("1")),
            serde_json::json!({ "socket": "/tmp/tmux-501/default", "pane": "%1", "truecolor": "1" })
        );
        assert_eq!(
            tmux_hint(s(socket), s("%1"), s("")),
            serde_json::json!({ "socket": "/tmp/tmux-501/default", "pane": "%1", "truecolor": null })
        );
    }

    // [LAW:one-type-per-behavior] InvalidData/InvalidInput from the protocol
    // layer (write_frame/read_frame emit them for oversized frames) are
    // protocol violations, not connection failures. Pinning this mapping
    // here keeps the recovery class aligned with the TS mirror's
    // interpretException — a kick won't fix garbage on the wire.
    #[test]
    fn classify_io_error_routes_invalid_data_to_permanent() {
        for kind in [io::ErrorKind::InvalidData, io::ErrorKind::InvalidInput] {
            let outcome = classify_io_error(io::Error::new(kind, "frame too large: 99999999"));
            match outcome {
                RenderOutcome::Permanent(PermanentCause::MalformedResponse(msg)) => {
                    assert!(
                        msg.contains("frame too large"),
                        "expected message to carry the protocol context, got: {msg:?}"
                    );
                }
                other => panic!("expected Permanent(MalformedResponse), got: {other:?}"),
            }
        }
    }

    #[test]
    fn the_daemons_timeout_is_busy_and_never_transient() {
        let busy = interpret_response(serde_json::json!({
            "ok": false,
            "code": "TIMEOUT",
            "error": "request timed out",
        }));
        assert!(
            matches!(busy, RenderOutcome::Busy),
            "TIMEOUT must not kick a live daemon, got: {busy:?}"
        );
    }

    #[test]
    fn classify_io_error_keeps_connection_errors_transient() {
        let conn = classify_io_error(io::Error::from(io::ErrorKind::ConnectionRefused));
        assert!(matches!(
            conn,
            RenderOutcome::Transient(TransientCause::Unreachable(_))
        ));
        let nf = classify_io_error(io::Error::from(io::ErrorKind::NotFound));
        assert!(matches!(
            nf,
            RenderOutcome::Transient(TransientCause::Unreachable(_))
        ));
    }

    // The connect's timeout and the read/write deadline both surface as these
    // kinds, so one pin covers a listener that never accepted and one that
    // accepted and never answered.
    #[test]
    fn classify_io_error_routes_client_timeouts_to_busy() {
        for kind in [io::ErrorKind::TimedOut, io::ErrorKind::WouldBlock] {
            let busy = classify_io_error(io::Error::from(kind));
            assert!(
                matches!(busy, RenderOutcome::Busy),
                "{kind:?} must not kick a live daemon, got: {busy:?}"
            );
        }
    }

    #[test]
    fn classify_io_error_default_is_transient_io() {
        let other = classify_io_error(io::Error::new(io::ErrorKind::Other, "something"));
        assert!(matches!(
            other,
            RenderOutcome::Transient(TransientCause::Io(_))
        ));
    }

    fn argv(parts: &[&str]) -> Vec<String> {
        parts.iter().map(|s| s.to_string()).collect()
    }

    // [LAW:one-source-of-truth] Every Node subcommand — including the ones added
    // long after this client was written — must route to Node from the shipped
    // binary, regardless of whether stdin is a TTY. This is the regression that
    // a hand-maintained name list silently broke for schema/vars/segments/
    // config: they failed with "no input on stdin" under redirected stdin.
    #[test]
    fn dispatch_routes_every_subcommand_to_node() {
        for cmd in [
            "install",
            "install-url-handler",
            "url-handle",
            "daemon",
            "daemon-stats",
            "schema",
            "vars",
            "segments",
            "config",
        ] {
            assert!(
                should_dispatch_to_node(&argv(&["cc-candybar", cmd]), false),
                "subcommand `{cmd}` must dispatch to Node even with non-TTY stdin"
            );
        }
    }

    // A native subcommand runs here, `--help` included; a Node subcommand, and
    // the render path, never reach the native table.
    #[test]
    fn dispatch_runs_only_native_subcommands_here() {
        assert!(native_subcommand(&argv(&["cc-candybar", "follow", "--help"])).is_some());
        for args in [
            &["cc-candybar", "frames", "--lane", "statusline"][..],
            &["cc-candybar", "--config", "x.json5"][..],
            &["cc-candybar"][..],
        ] {
            assert!(native_subcommand(&argv(args)).is_none(), "{args:?}");
        }
    }

    // Asked which bundle it runs, the client hands the question to Node from
    // any command line: a render, a native subcommand, a Node subcommand.
    #[test]
    fn dispatch_sends_the_bundle_question_to_node() {
        for args in [
            &["cc-candybar"][..],
            &["cc-candybar", "--config", "x.json5"][..],
            &["cc-candybar", "follow"][..],
            &["cc-candybar", "install"][..],
        ] {
            assert!(
                matches!(dispatch(&argv(args), false, true), Dispatch::Node),
                "{args:?}"
            );
        }
        assert!(matches!(
            dispatch(&argv(&["cc-candybar", "follow"]), false, false),
            Dispatch::Native(_)
        ));
        assert!(matches!(
            dispatch(&argv(&["cc-candybar"]), false, false),
            Dispatch::Render
        ));
    }

    // The render hot path (flags only, or no args) stays on the Rust render path.
    #[test]
    fn dispatch_keeps_render_invocation_local() {
        assert!(!should_dispatch_to_node(
            &argv(&["cc-candybar", "--render-flag"]),
            false
        ));
        assert!(!should_dispatch_to_node(&argv(&["cc-candybar"]), false));
    }

    // [LAW:behavior-not-structure] Pin the cooldown window arithmetic — the
    // boundary between "just-recorded attempt" (Deny) and "future-mtime garbage
    // that must not wedge the spawn path" (AllowFutureGarbage) — matching the TS
    // mirror's dedicated cooldown tests. Pure over the age; no filesystem.
    #[test]
    fn cooldown_absent_record_allows() {
        assert!(matches!(
            cooldown_decision(None, SPAWN_COOLDOWN_MS),
            CooldownDecision::Allow
        ));
    }

    #[test]
    fn cooldown_within_window_denies() {
        // 0 and anything up to (but not including) SPAWN_COOLDOWN_MS is a recent
        // attempt — deny.
        assert!(matches!(
            cooldown_decision(Some(0), SPAWN_COOLDOWN_MS),
            CooldownDecision::Deny
        ));
        assert!(matches!(
            cooldown_decision(Some(SPAWN_COOLDOWN_MS as i128 - 1), SPAWN_COOLDOWN_MS),
            CooldownDecision::Deny
        ));
    }

    #[test]
    fn cooldown_at_and_past_window_allows() {
        // The window is half-open: exactly SPAWN_COOLDOWN_MS old has expired.
        assert!(matches!(
            cooldown_decision(Some(SPAWN_COOLDOWN_MS as i128), SPAWN_COOLDOWN_MS),
            CooldownDecision::Allow
        ));
        assert!(matches!(
            cooldown_decision(Some(SPAWN_COOLDOWN_MS as i128 + 5_000), SPAWN_COOLDOWN_MS),
            CooldownDecision::Allow
        ));
    }

    #[test]
    fn cooldown_small_future_is_precision_skew_denies() {
        // A slightly-future mtime (wall clock vs fs precision) is NOT garbage —
        // it is a just-recorded attempt. Deny, do not treat as garbage.
        assert!(matches!(
            cooldown_decision(Some(-1), SPAWN_COOLDOWN_MS),
            CooldownDecision::Deny
        ));
        assert!(matches!(
            cooldown_decision(Some(-(STALE_LOCK_MS as i128)), SPAWN_COOLDOWN_MS),
            CooldownDecision::Deny
        ));
    }

    #[test]
    fn cooldown_far_future_is_garbage_allows_loudly() {
        // Beyond the stale-lock window in the future = clock skew / touched file.
        // Allow the spawn, carrying the forward delta for the warning.
        match cooldown_decision(Some(-(STALE_LOCK_MS as i128) - 1), SPAWN_COOLDOWN_MS) {
            CooldownDecision::AllowFutureGarbage(ms) => {
                assert_eq!(ms, STALE_LOCK_MS as i128 + 1)
            }
            other => panic!("expected AllowFutureGarbage, got {other:?}"),
        }
        assert!(matches!(
            cooldown_decision(Some(-3_600_000), SPAWN_COOLDOWN_MS),
            CooldownDecision::AllowFutureGarbage(_)
        ));
    }

    // The future-garbage boundary is anchored to STALE_LOCK_MS, NOT the
    // cooldown window — it must stay fixed even when the caller passes a
    // backed-off window far wider than STALE_LOCK_MS, so a genuinely stale
    // clock-skewed mtime is never mistaken for "still cooling down." Mirrors
    // the TS regression test of the same name.
    #[test]
    fn cooldown_future_garbage_boundary_independent_of_cooldown_window() {
        match cooldown_decision(Some(-(STALE_LOCK_MS as i128) - 1), SPAWN_BACKOFF_CAP_MS) {
            CooldownDecision::AllowFutureGarbage(ms) => {
                assert_eq!(ms, STALE_LOCK_MS as i128 + 1)
            }
            other => panic!("expected AllowFutureGarbage, got {other:?}"),
        }
    }

    // [LAW:behavior-not-structure] Pin the backoff arithmetic — the streak-to-
    // window mapping and its cap — matching the TS mirror's dedicated tests.
    // Pure over the streak; no filesystem.
    #[test]
    fn effective_cooldown_streak_zero_is_base_rate() {
        assert_eq!(effective_cooldown_ms(0), SPAWN_COOLDOWN_MS);
    }

    #[test]
    fn effective_cooldown_doubles_per_streak() {
        assert_eq!(effective_cooldown_ms(1), SPAWN_COOLDOWN_MS * 2);
        assert_eq!(effective_cooldown_ms(2), SPAWN_COOLDOWN_MS * 4);
        assert_eq!(effective_cooldown_ms(3), SPAWN_COOLDOWN_MS * 8);
    }

    #[test]
    fn effective_cooldown_caps_at_backoff_cap() {
        assert_eq!(
            effective_cooldown_ms(SPAWN_BACKOFF_MAX_STREAK),
            SPAWN_BACKOFF_CAP_MS
        );
        // Streaks beyond the max must not overflow the shift or exceed the cap.
        assert_eq!(
            effective_cooldown_ms(SPAWN_BACKOFF_MAX_STREAK + 1),
            SPAWN_BACKOFF_CAP_MS
        );
        assert_eq!(effective_cooldown_ms(1_000_000), SPAWN_BACKOFF_CAP_MS);
    }

    // [LAW:one-source-of-truth] Every bare flag Node answers — help and version,
    // both spellings — must route to Node from the shipped binary whether stdin
    // is redirected or a TTY. The list is spelled here on purpose, not read from
    // NODE_FLAGS: the test pins the contract, so a spelling dropped from the
    // routing list fails here instead of degrading to "no input on stdin" (the
    // same silent-fallthrough defect the subcommand test above was written for).
    #[test]
    fn dispatch_routes_every_node_flag_to_node() {
        for flag in ["--help", "-h", "--version", "-V"] {
            for tty in [false, true] {
                assert!(
                    should_dispatch_to_node(&argv(&["cc-candybar", flag]), tty),
                    "flag `{flag}` must dispatch to Node with stdin_is_tty={tty}"
                );
            }
        }
    }

    #[test]
    fn dispatch_tty_without_subcommand_to_node() {
        // No positional subcommand, but an interactive TTY → Node prints the
        // needs-input error.
        assert!(should_dispatch_to_node(&argv(&["cc-candybar"]), true));
    }
}
