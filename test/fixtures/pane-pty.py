"""Run the packaged pane on a private PTY. fd 3 carries requested row counts."""
import errno
import fcntl
import os
import pty
import select
import struct
import sys
import termios


def resize(fd, rows):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, 80, 0, 0))


child, master = pty.fork()
if child == 0:
    resize(0, 1)
    os.execv(sys.argv[1], sys.argv[1:])

try:
    sizes = b""
    while True:
        ready, _, _ = select.select([0, 3, master], [], [])
        if master in ready:
            try:
                output = os.read(master, 65536)
            except OSError as error:
                if error.errno != errno.EIO:
                    raise
                break
            if not output:
                break
            os.write(1, output)
        if 0 in ready:
            keys = os.read(0, 4096)
            if not keys:
                break
            os.write(master, keys)
        if 3 in ready:
            chunk = os.read(3, 128)
            if not chunk:
                break
            sizes += chunk
            while b"\n" in sizes:
                line, sizes = sizes.split(b"\n", 1)
                resize(master, int(line))
finally:
    os.close(master)
    _, status = os.waitpid(child, 0)
sys.exit(os.waitstatus_to_exitcode(status))
