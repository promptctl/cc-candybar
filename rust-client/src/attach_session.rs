// The terminal half of a renderer click. Launch data stays in memory between
// the daemon and this prepared pane. Only the kernel-confirmed controller
// can commit the handoff, and only the original Claude executable can run.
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

const CAPABILITY: &str = "candybar-attach-session-v2";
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

#[derive(Deserialize)]
struct Plan {
    session: String,
    cwd: PathBuf,
    env: BTreeMap<String, String>,
    args: Vec<String>,
    transcript: PathBuf,
    had_transcript: bool,
}

fn line(reader: &mut impl BufRead, max: usize) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader.take(max as u64 + 1).read_until(b'\n', &mut bytes)?;
    if bytes.pop() != Some(b'\n') || bytes.len() > max {
        return Err(invalid("incomplete launch message"));
    }
    Ok(bytes)
}

fn receive(directory: &Path, owner: i32, pid: i32, expected: &Path) -> io::Result<()> {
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
        return Ok(());
    }
    let original = fs::metadata(&exe)?;
    let pane = env::var("TMUX_PANE").map_err(|_| invalid("missing tmux pane"))?;
    serde_json::to_writer(
        &socket,
        &serde_json::json!({"protocol":CAPABILITY, "pane":pane, "argv":argv}),
    )?;
    socket.write_all(b"\n")?;
    let mut reader = BufReader::new(socket.try_clone()?);
    let plan: Plan = serde_json::from_slice(&line(&mut reader, MAX_BYTES)?)?;
    if plan.args.iter().any(|arg| arg.contains('\0'))
        || plan
            .env
            .iter()
            .any(|(key, value)| key.is_empty() || key.contains(['=', '\0']) || value.contains('\0'))
        || !plan.cwd.is_absolute()
        || !plan.transcript.is_absolute()
    {
        return Err(invalid("invalid Claude startup data"));
    }
    env::set_current_dir(plan.cwd)?;
    let mut environment = plan.env;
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
    socket.write_all(b"ready\n")?;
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
            return Ok(());
        }
        if unsafe { libc::kill(pid, 0) } != 0 {
            if io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH) {
                return Err(invalid("cannot confirm Claude exited"));
            }
            break;
        }
        if Instant::now() >= exit_deadline {
            return Err(invalid("Claude did not exit before the resume deadline"));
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
        return Err(invalid("Claude changed before resume"));
    }
    let mut args = plan.args;
    args.push(if saved { "--resume" } else { "--session-id" }.into());
    args.push(plan.session);
    // The socket closes on successful exec. The daemon can leave after
    // committing. Reporting progress to a departed controller is optional.
    let _ = socket.write_all(b"starting\n");
    let error = crate::launch::exec_resumed_claude(&exe, &args, environment);
    let _ = socket.write_all(b"failed\n");
    Err(error)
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
            _ => Err(invalid("invalid Claude or controller PID")),
        },
        _ => Err(invalid("start the relaunch from the renderer picker")),
    };
    if let Err(e) = result {
        eprintln!("cc-candybar: could not resume Claude: {e}");
        std::process::exit(1);
    }
    std::process::exit(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_the_current_process_arguments() {
        let (exe, argv) = image(std::process::id() as i32).unwrap();
        assert_eq!(
            fs::canonicalize(exe).unwrap(),
            fs::canonicalize(env::current_exe().unwrap()).unwrap()
        );
        assert_eq!(argv, env::args().collect::<Vec<_>>());
    }

    #[test]
    fn refuses_partial_or_oversized_messages() {
        assert!(line(&mut &b"ready"[..], 32).is_err());
        assert!(line(&mut &b"12345\n"[..], 4).is_err());
        assert_eq!(line(&mut &b"1234\n"[..], 4).unwrap(), b"1234");
    }
}
