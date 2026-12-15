// The terminal half of a renderer click. Launch data stays in memory between
// the daemon and this prepared pane. Only the kernel-confirmed controller
// can commit the handoff, and only the original agent executable can run. It
// runs as this process's child, held as a launch (crate::lifeline) until it
// exits, and this process exits with its status.
use serde::Deserialize;
use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::MetadataExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const CAPABILITY: &str = "candybar-attach-session-v3";
const MAX_BYTES: usize = 4 * 1024 * 1024;
const LEASE: Duration = Duration::from_secs(20);

fn invalid(reason: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, reason)
}

#[cfg(target_os = "macos")]
fn image(pid: i32) -> io::Result<(PathBuf, Vec<String>)> {
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStrExt;
    let mut path = [0_u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    // The kernel writes into these owned, bounded buffers for this call only.
    if unsafe { libc::proc_pidpath(pid, path.as_mut_ptr().cast(), path.len() as u32) } <= 0 {
        return Err(io::Error::last_os_error());
    }
    let end = path
        .iter()
        .position(|&b| b == 0)
        .ok_or_else(|| invalid("invalid executable path"))?;
    let path = PathBuf::from(OsStr::from_bytes(&path[..end]));
    let mut mib = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid];
    let mut size = 0;
    let null = std::ptr::null_mut();
    if unsafe { libc::sysctl(mib.as_mut_ptr(), 3, null, &mut size, null, 0) } != 0 {
        return Err(io::Error::last_os_error());
    }
    if !(5..=MAX_BYTES).contains(&size) {
        return Err(invalid("invalid argument buffer size"));
    }
    let mut buf = vec![0; size];
    if unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            3,
            buf.as_mut_ptr().cast(),
            &mut size,
            null,
            0,
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    buf.truncate(size);
    // argc, executable path, NUL padding, then exactly argc NUL-terminated
    // arguments. Environment entries follow and never leave this buffer.
    let count = buf
        .get(..4)
        .and_then(|bytes| bytes.try_into().ok())
        .map(i32::from_ne_bytes)
        .filter(|n| (1..=65535).contains(n))
        .ok_or_else(|| invalid("invalid argument count"))?;
    let data = &buf[4..];
    let mut at = data
        .iter()
        .position(|&b| b == 0)
        .ok_or_else(|| invalid("missing executable path"))?;
    while data.get(at) == Some(&0) {
        at += 1;
    }
    let mut args = Vec::new();
    for _ in 0..count {
        let rest = &data[at..];
        let n = rest
            .iter()
            .position(|&b| b == 0)
            .ok_or_else(|| invalid("incomplete Claude arguments"))?;
        args.push(arg(&rest[..n])?);
        at += n + 1;
    }
    Ok((path, args))
}

#[cfg(target_os = "linux")]
fn image(pid: i32) -> io::Result<(PathBuf, Vec<String>)> {
    let proc = PathBuf::from(format!("/proc/{pid}"));
    if fs::metadata(&proc)?.uid() != unsafe { libc::getuid() } {
        return Err(invalid("Claude is owned by another user"));
    }
    let mut bytes = Vec::new();
    fs::File::open(proc.join("cmdline"))?
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_BYTES || bytes.pop() != Some(0) {
        return Err(invalid("incomplete Claude arguments"));
    }
    let args = bytes
        .split(|&b| b == 0)
        .map(arg)
        .collect::<io::Result<_>>()?;
    Ok((fs::read_link(proc.join("exe"))?, args))
}

fn arg(bytes: &[u8]) -> io::Result<String> {
    String::from_utf8(bytes.to_vec()).map_err(|_| invalid("Claude has a non-UTF-8 launch argument"))
}

// Both socket options are filled by the kernel. Their C types and lengths
// are selected together and checked before the value is used.
fn controller(socket: &UnixStream) -> io::Result<i32> {
    #[cfg(target_os = "macos")]
    let (level, option, mut peer) = (libc::SOL_LOCAL, libc::LOCAL_PEERPID, 0i32);
    #[cfg(target_os = "linux")]
    let (level, option, mut peer) = (
        libc::SOL_SOCKET,
        libc::SO_PEERCRED,
        libc::ucred {
            pid: 0,
            uid: 0,
            gid: 0,
        },
    );
    let mut len = std::mem::size_of_val(&peer) as libc::socklen_t;
    if unsafe {
        libc::getsockopt(
            socket.as_raw_fd(),
            level,
            option,
            std::ptr::addr_of_mut!(peer).cast(),
            &mut len,
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    if len as usize != std::mem::size_of_val(&peer) {
        return Err(invalid("incomplete controller identity"));
    }
    #[cfg(target_os = "macos")]
    {
        Ok(peer)
    }
    #[cfg(target_os = "linux")]
    {
        if peer.uid != unsafe { libc::getuid() } {
            return Err(invalid("unexpected controller owner"));
        }
        Ok(peer.pid)
    }
}

// [LAW:one-source-of-truth] Mirrors the plan src/daemon/attach-relaunch.ts
// writes: the agent and its session, where and with what variables it starts,
// and the arguments that resume the saved session or, with nothing saved,
// start it afresh under its id. The daemon builds both from the agent's
// definition, so this process spells no agent's arguments.
#[derive(Deserialize)]
struct Plan {
    agent: String,
    session: String,
    cwd: PathBuf,
    env: BTreeMap<String, String>,
    transcript: PathBuf,
    had_transcript: bool,
    resume: Vec<String>,
    start: Vec<String>,
    // The id of the launch this process holds the restarted agent as, which
    // the plan's `env` already names to the agent.
    launch_id: String,
}

// [LAW:one-source-of-truth] Mirror the word src/daemon/attach-relaunch.ts
// waits for: the restarted agent has spawned, so the restart can no longer
// be called off.
const READY: &[u8] = b"ready\n";
const STARTING: &[u8] = b"starting\n";
const SPAWNED: &[u8] = b"spawned\n";

// The arguments the restart runs with: the saved session's resume once the
// agent saved it, else its fresh start.
fn restart_args(plan: Plan, saved: bool) -> Vec<String> {
    if saved {
        plan.resume
    } else {
        plan.start
    }
}

fn line(reader: &mut impl BufRead, max: usize) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader.take(max as u64 + 1).read_until(b'\n', &mut bytes)?;
    if bytes.pop() != Some(b'\n') || bytes.len() > max {
        return Err(invalid("incomplete launch message"));
    }
    Ok(bytes)
}

// What became of a restart this process was handed: the agent's exit status,
// or none, when the controller cancelled it or the running binary changed.
fn receive(directory: &Path, owner: i32, pid: i32, expected: &Path) -> io::Result<Option<Ended>> {
    let dir = fs::symlink_metadata(directory)?;
    if !dir.is_dir() || dir.mode() & 0o077 != 0 || dir.uid() != unsafe { libc::getuid() } {
        return Err(invalid(
            "the launch directory must be private to the current user",
        ));
    }
    let listener = UnixListener::bind(directory.join("launch"))?;
    listener.set_nonblocking(true)?;
    let until = Instant::now() + LEASE;
    let mut socket = loop {
        match listener.accept() {
            Ok((stream, _)) => break stream,
            Err(e) if e.kind() == io::ErrorKind::WouldBlock && Instant::now() < until => {
                std::thread::sleep(Duration::from_millis(20))
            }
            Err(e) => return Err(e),
        }
    };
    drop(listener);
    socket.set_nonblocking(false)?;
    socket.set_read_timeout(Some(LEASE))?;
    socket.set_write_timeout(Some(LEASE))?;
    if controller(&socket)? != owner {
        return Err(invalid("unexpected controller process"));
    }
    let (exe, argv) = image(pid)?;
    if fs::canonicalize(&exe)? != expected {
        socket.write_all(b"{\"error\":\"executable-changed\"}\n")?;
        return Ok(None);
    }
    let original = fs::metadata(&exe)?;
    let pane = env::var("TMUX_PANE").map_err(|_| invalid("missing tmux pane"))?;
    serde_json::to_writer(
        &socket,
        &serde_json::json!({"protocol":CAPABILITY, "pane":pane, "argv":argv}),
    )?;
    socket.write_all(b"\n")?;
    let mut reader = BufReader::new(socket.try_clone()?);
    let mut plan: Plan = serde_json::from_slice(&line(&mut reader, MAX_BYTES)?)?;
    if plan
        .resume
        .iter()
        .chain(&plan.start)
        .any(|arg| arg.contains('\0'))
        || plan
            .env
            .iter()
            .any(|(key, value)| key.is_empty() || key.contains(['=', '\0']) || value.contains('\0'))
        || !plan.cwd.is_absolute()
        || !plan.transcript.is_absolute()
    {
        return Err(invalid("invalid agent startup data"));
    }
    env::set_current_dir(&plan.cwd)?;
    let mut environment = std::mem::take(&mut plan.env);
    for name in [
        "TMUX",
        "TMUX_PANE",
        "TERM",
        "TERM_PROGRAM",
        "TERM_PROGRAM_VERSION",
    ] {
        match env::var(name) {
            Ok(value) => {
                environment.insert(name.into(), value);
            }
            Err(_) => {
                environment.remove(name);
            }
        }
    }
    environment.insert(
        "PWD".into(),
        env::current_dir()?
            .to_str()
            .ok_or_else(|| invalid("invalid working directory"))?
            .into(),
    );
    socket.write_all(READY)?;
    if line(&mut reader, 32)? != b"arm" {
        return Err(invalid("resume was not armed"));
    }
    socket.write_all(b"armed\n")?;
    socket.set_nonblocking(true)?;
    // Keep the handoff if the controller disappears during its exit request.
    // An explicit cancellation before submission disarms it. If no exit is
    // submitted the short lease expires without starting a duplicate.
    let exit_deadline = Instant::now() + LEASE;
    loop {
        let mut cancel = [0; 1];
        if matches!(reader.read(&mut cancel), Ok(1)) {
            return Ok(None);
        }
        if unsafe { libc::kill(pid, 0) } != 0 {
            if io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH) {
                return Err(invalid("cannot confirm the agent exited"));
            }
            break;
        }
        if Instant::now() >= exit_deadline {
            return Err(invalid("the agent did not exit before the resume deadline"));
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    socket.set_nonblocking(false)?;
    let saved = match fs::symlink_metadata(&plan.transcript) {
        Ok(meta) if meta.is_file() => meta.len() != 0,
        Err(e) if e.kind() == io::ErrorKind::NotFound => false,
        _ => return Err(invalid("cannot verify the saved transcript")),
    };
    if plan.had_transcript && !saved {
        return Err(invalid("the saved transcript disappeared"));
    }
    let current = fs::metadata(&exe)?;
    if (original.dev(), original.ino()) != (current.dev(), current.ino()) {
        return Err(invalid("the agent changed before resume"));
    }
    let (agent, session, launch_id) = (
        plan.agent.clone(),
        plan.session.clone(),
        plan.launch_id.clone(),
    );
    let args = restart_args(plan, saved);
    // [LAW:no-silent-failure] exception: the daemon can leave after
    // committing, and reporting progress to a departed controller is
    // optional: it reads the loss as the stream's end.
    let _ = socket.write_all(STARTING);
    // [LAW:no-ambient-temporal-coupling] From before the spawn until this
    // process's dispositions are the agent's, the terminal's signals wait
    // blocked: one sent in between is handled as the agent's, never by the
    // default that would end this process and leave the agent unheld.
    let unblocked = block_terminal_signals();
    let mut child = match crate::launch::spawn_restarted_agent(&exe, &args, environment, unblocked)
    {
        Ok(child) => child,
        Err(error) => {
            restore_mask(&unblocked);
            let _ = socket.write_all(b"failed\n");
            return Err(error);
        }
    };
    // [LAW:no-silent-failure] exception: the controller is this word's only
    // reader, and a write fails only when it has gone, which it reads as the
    // stream's end. Nothing here can tell it otherwise.
    let _ = socket.write_all(SPAWNED);
    drop(reader);
    drop(socket);
    share_terminal_with(child.id() as i32, &unblocked);
    let lifeline = crate::lifeline::hold(&agent, &launch_id, child.id(), &[session]);
    let status = child.wait();
    // [LAW:no-ambient-temporal-coupling] The agent is reaped, so its pid is
    // no longer its own: every signal is this process's again before the
    // lifeline's close, which can wait on a daemon, and none is forwarded to a
    // pid the kernel may have handed to another process.
    take_terminal_back();
    let status = status?;
    Ok(Some(Ended {
        status: exit_status_of(status),
        said: lifeline.close(),
    }))
}

// How the restarted agent ended: the status this process exits with, and what
// the person hears once the agent no longer owns the terminal.
struct Ended {
    status: i32,
    said: Vec<String>,
}

// [LAW:types-are-the-program] A waited child ended by an exit or by a signal,
// and the status a shell reports for it: its code, or 128 and the signal.
fn exit_status_of(status: std::process::ExitStatus) -> i32 {
    use std::os::unix::process::ExitStatusExt;
    match (status.code(), status.signal()) {
        (Some(code), _) => code,
        (None, Some(signal)) => 128 + signal,
        (None, None) => unreachable!("wait(2) reports a child that exited or was signalled"),
    }
}

const TERMINAL_SIGNALS: [libc::c_int; 4] =
    [libc::SIGINT, libc::SIGQUIT, libc::SIGHUP, libc::SIGTERM];

// Blocks the terminal's signals and the termination, returning the mask
// before, which the agent starts with and this process restores.
fn block_terminal_signals() -> libc::sigset_t {
    unsafe {
        let mut block: libc::sigset_t = std::mem::zeroed();
        libc::sigemptyset(&mut block);
        for signal in TERMINAL_SIGNALS {
            libc::sigaddset(&mut block, signal);
        }
        let mut before: libc::sigset_t = std::mem::zeroed();
        libc::pthread_sigmask(libc::SIG_BLOCK, &block, &mut before);
        before
    }
}

fn restore_mask(mask: &libc::sigset_t) {
    unsafe { libc::pthread_sigmask(libc::SIG_SETMASK, mask, std::ptr::null_mut()) };
}

static CHILD: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(0);

extern "C" fn forward(signal: libc::c_int) {
    let child = CHILD.load(std::sync::atomic::Ordering::Relaxed);
    // kill is async-signal-safe, and the pid was stored before the handler.
    unsafe { libc::kill(child, signal) };
}

// The agent has the terminal as if it were started alone: what the terminal
// sends (Ctrl-C, Ctrl-\\, a hangup) reaches it, and this process outlasts it
// to report its exit. A termination sent to this process is the agent's. Set
// only after the spawn, since an ignored disposition survives exec into the
// child; the signals that arrived since the block are delivered as the mask
// lifts, to these dispositions.
fn share_terminal_with(child: i32, unblocked: &libc::sigset_t) {
    CHILD.store(child, std::sync::atomic::Ordering::Relaxed);
    unsafe {
        for signal in [libc::SIGINT, libc::SIGQUIT, libc::SIGHUP] {
            libc::signal(signal, libc::SIG_IGN);
        }
        libc::signal(
            libc::SIGTERM,
            forward as extern "C" fn(libc::c_int) as libc::sighandler_t,
        );
    }
    restore_mask(unblocked);
}

// Every terminal signal back at its default, once the agent no longer has
// the terminal.
fn take_terminal_back() {
    unsafe {
        for signal in TERMINAL_SIGNALS {
            libc::signal(signal, libc::SIG_DFL);
        }
    }
}

pub fn run(args: &[String]) -> ! {
    if args == ["--capability"] {
        println!("{CAPABILITY}");
        std::process::exit(0);
    }
    let result = match args {
        [directory, owner, pid, exe] => match (owner.parse::<i32>(), pid.parse::<i32>()) {
            (Ok(owner), Ok(pid)) if owner > 0 && pid > 0 => {
                receive(Path::new(directory), owner, pid, Path::new(exe))
            }
            _ => Err(invalid("invalid agent or controller PID")),
        },
        _ => Err(invalid("start the relaunch from the renderer picker")),
    };
    match result {
        Err(e) => {
            eprintln!("cc-candybar: could not resume the session: {e}");
            std::process::exit(1);
        }
        Ok(None) => std::process::exit(0),
        Ok(Some(ended)) => {
            // [LAW:no-silent-failure] Said after the agent exits, so nothing
            // is written over its screen.
            for line in ended.said {
                eprintln!("cc-candybar: {line}");
            }
            std::process::exit(ended.status)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Once the agent is reaped, no terminal signal is ignored or forwarded:
    // each is this process's own again.
    #[test]
    fn a_reaped_agent_hands_every_terminal_signal_back() {
        unsafe {
            for signal in [libc::SIGINT, libc::SIGQUIT, libc::SIGHUP] {
                libc::signal(signal, libc::SIG_IGN);
            }
            libc::signal(
                libc::SIGTERM,
                forward as extern "C" fn(libc::c_int) as libc::sighandler_t,
            );
        }
        take_terminal_back();
        for signal in TERMINAL_SIGNALS {
            let mut now: libc::sigaction = unsafe { std::mem::zeroed() };
            unsafe { libc::sigaction(signal, std::ptr::null(), &mut now) };
            assert_eq!(now.sa_sigaction, libc::SIG_DFL, "signal {signal}");
        }
    }

    // A shell's status for each way a child ends: its own code, or 128 and
    // the signal that ended it. The raw wait(2) word: the code in its second
    // byte, or the signal in its low bits.
    #[test]
    fn the_status_is_the_childs_code_or_128_and_its_signal() {
        use std::os::unix::process::ExitStatusExt;
        let waited = std::process::ExitStatus::from_raw;
        assert_eq!(exit_status_of(waited(3 << 8)), 3);
        assert_eq!(exit_status_of(waited(0)), 0);
        assert_eq!(exit_status_of(waited(libc::SIGTERM)), 128 + libc::SIGTERM);
        assert_eq!(exit_status_of(waited(libc::SIGINT)), 128 + libc::SIGINT);
    }

    #[test]
    fn reads_only_the_current_process_arguments() {
        let (exe, argv) = image(std::process::id() as i32).unwrap();
        assert_eq!(
            fs::canonicalize(exe).unwrap(),
            fs::canonicalize(env::current_exe().unwrap()).unwrap()
        );
        assert_eq!(argv, env::args().collect::<Vec<_>>());
    }

    fn plan() -> Plan {
        serde_json::from_value(serde_json::json!({
            "agent": "claude-code",
            "session": "sid",
            "cwd": "/work",
            "env": {},
            "transcript": "/t/sid.jsonl",
            "had_transcript": true,
            "resume": ["--model", "opus", "--resume", "sid"],
            "start": ["--model", "opus", "--session-id", "sid"],
            "launch_id": "L1",
        }))
        .unwrap()
    }

    #[test]
    fn a_saved_session_resumes_and_an_unsaved_one_starts_under_its_id() {
        assert_eq!(
            restart_args(plan(), true),
            ["--model", "opus", "--resume", "sid"]
        );
        assert_eq!(
            restart_args(plan(), false),
            ["--model", "opus", "--session-id", "sid"]
        );
    }

    #[test]
    fn refuses_partial_or_oversized_messages() {
        assert!(line(&mut &b"ready"[..], 32).is_err());
        assert!(line(&mut &b"12345\n"[..], 4).is_err());
        assert_eq!(line(&mut &b"1234\n"[..], 4).unwrap(), b"1234");
    }
}
