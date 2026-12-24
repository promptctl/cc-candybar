"""Exercise the production renderer relay with a real WebKit owner and Unix peer."""
import json
import os
from pathlib import Path
import shutil
import select
import socket
import subprocess
import sys
import tempfile

helper = Path(sys.argv[1]).resolve()
staged = Path(sys.argv[2]).resolve()


def event(peer):
    if not select.select([peer.stdout], [], [], 10)[0]:
        raise RuntimeError("Timed out waiting for window control event")
    line = peer.stdout.readline()
    if not line:
        raise RuntimeError(f"Unexpected renderer EOF, exit {peer.poll()}")
    return json.loads(line)


def command(peer, kind, source):
    peer.stdin.write(json.dumps(dict(kind=kind, **source)).encode() + b"\n")


def check_generation(listener, generation, page):
    with subprocess.Popen([helper, "renderer", page, listener.getsockname(), generation],
                          bufsize=0, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as peer:
        try:
            conn, _ = listener.accept()
            with conn, conn.makefile("rb") as stream:
                conn.settimeout(10)
                assert event(peer) == dict(kind="engineReady", generation=generation)
                line = '   { "n":99, "text":"🧁界 e\u0301  \\"x\\"" }  '.encode()
                line = b"\xef\xbb\xbf" + line
                split = line.index("🧁".encode()) + 1
                conn.sendall(line[:split])
                conn.sendall(line[split:] + b"\n\t{ }  \n")
                assert stream.readline() == line + b"\n"
                assert stream.readline() == b"\t{ }  \n"
                # The display holds one attachment at a time.
                alpha = dict(generation=generation, attachment="alpha-1", session="alpha")
                command(peer, "attachPanel", alpha)
                assert event(peer) == dict(kind="panelState", **alpha, state="hidden", reason="The host has placed no statusline yet")
                assert event(peer) == dict(kind="contentHeight", **alpha, rows=1)
                # More than a pipe buffer of control events, intentionally
                # unread until both independent socket records have returned.
                conn.sendall(b"burst\n")
                # Wait until the opener has posted the entire burst.
                assert stream.readline() == b"burst\n"
                conn.sendall(b"terminal during backpressure\n")
                assert stream.readline() == b"terminal during backpressure\n"
                for _ in range(1200):
                    assert event(peer) == dict(kind="contentHeight", **alpha, rows=2)
                beta = dict(generation=generation, attachment="beta-1", session="beta")
                command(peer, "detachPanel", dict(alpha, generation="retired"))
                # A detach of an attachment this display does not hold is
                # answered all the same: the host waits for its window to clear.
                command(peer, "detachPanel", beta)
                # Acknowledgement on the ordered control stream is a barrier
                # after the stale command. Alpha must still report a measurement.
                assert event(peer) == dict(kind="panelDetached", **beta)
                # Leave the echo larger than the socket buffer unread. The
                # following request must still reach JS and notify the panel.
                large = b"abcd" * (512 * 1024) + b"\n"
                conn.sendall(large + b"report alpha-1\n")
                assert event(peer) == dict(kind="contentHeight", **alpha, rows=2)
                assert stream.readline() == large
                assert stream.readline() == b"report alpha-1\n"
                command(peer, "detachPanel", alpha)
                assert event(peer) == dict(kind="panelDetached", **alpha)
                command(peer, "attachPanel", alpha)
                assert event(peer) == dict(kind="panelState", **alpha, state="hidden", reason="The host has placed no statusline yet")
                assert event(peer) == dict(kind="contentHeight", **alpha, rows=1)
                if generation == "replacement":
                    # A clean control EOF retires the owner with a panel still attached.
                    peer.stdin.close()
                    assert peer.wait(timeout=10) == 0
                    assert peer.stdout.read() == b""
                    return
                command(peer, "detachPanel", alpha)
                assert event(peer) == dict(kind="panelDetached", **alpha)
                conn.sendall(b'{ "kind": "terminal", "n": 100 }\n')
                assert stream.readline() == b'{ "kind": "terminal", "n": 100 }\n'
                conn.shutdown(socket.SHUT_RDWR)
                assert event(peer) == dict(kind="unavailable", reason="Renderer socket closed")
                assert peer.wait(timeout=10) == 1
        finally:
            if peer.poll() is None:
                peer.kill()


with tempfile.TemporaryDirectory(dir="/tmp") as scratch, socket.socket(socket.AF_UNIX) as listener:
    assets = Path(scratch) / "page"
    shutil.copytree(staged, assets)
    fixtures = Path(__file__).resolve().parents[3] / "scripts/bar-web/bench"
    shutil.copyfile(fixtures / "relay.js", assets / "echo.js")
    # Only the terminal engine is a fixture. Exercise the installed codecs
    # and native transport with opaque records, including a leading BOM.
    with (assets / "terminal-engine.js").open("a") as script:
        script.write("\n;" + (fixtures / "relay-terminal.js").read_text())
    page = assets / "index.html"
    html = page.read_text()
    assert "</head>" in html
    page.write_text(html.replace("</head>", '<script defer src="echo.js"></script></head>'))
    path = os.path.join(scratch, "peer.sock")
    listener.bind(path)
    listener.listen(1)
    listener.settimeout(10)
    for generation in ("first", "replacement"):
        check_generation(listener, generation, page)
print("Two WebKit generations preserved UTF-8 lines, attachment origins and detached terminal service.")
