"""Attach a real 146 by 36 PTY to the test's private tmux server."""
import errno
import fcntl
import os
import pty
import struct
import sys
import termios

socket, session = sys.argv[1:]
pid, master = pty.fork()
if pid == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 36, 146, 0, 0))
    os.environ["TERM"] = "xterm-256color"
    os.environ.pop("TMUX", None)
    os.execvp("tmux", ["tmux", "-S", socket, "attach-session", "-t", "=" + session])
try:
    while os.read(master, 65536):
        pass
except OSError as error:
    if error.errno != errno.EIO:
        raise
finally:
    os.close(master)
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status))
