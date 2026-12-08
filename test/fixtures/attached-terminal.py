"""Attach a PTY to the test's private tmux server. Read 'columns rows' resizes."""
import errno
import fcntl
import os
import pty
import select
import struct
import sys
import termios

socket, session, *size = sys.argv[1:]
columns, rows = map(int, size or (146, 36))


def resize(tty, width, height):
    fcntl.ioctl(tty, termios.TIOCSWINSZ, struct.pack("HHHH", height, width, 0, 0))


pid, master = pty.fork()
if pid == 0:
    resize(0, columns, rows)
    os.environ["TERM"] = "xterm-256color"
    os.environ.pop("TMUX", None)
    os.execvp("tmux", ["tmux", "-S", socket, "attach-session", "-t", "=" + session])
inputs = [master, sys.stdin]
try:
    while True:
        readable, _, _ = select.select(inputs, [], [])
        if sys.stdin in readable:
            command = sys.stdin.readline()
            if command:
                width, height = map(int, command.split())
                resize(master, width, height)
            else:
                inputs.remove(sys.stdin)
        if master in readable and not os.read(master, 65536):
            break
except OSError as error:
    if error.errno != errno.EIO:
        raise
finally:
    os.close(master)
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status))
