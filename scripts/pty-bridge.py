import base64
import errno
import fcntl
import json
import os
import pty
import selectors
import struct
import sys
import termios

from children import close_children, supervise_children

supervise_children()
pid, terminal = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], sys.argv[1:])


def resize(cols, rows):
    fcntl.ioctl(terminal, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


def command(line):
    data = json.loads(line)
    if "input" in data:
        remaining = memoryview(base64.b64decode(data["input"], validate=True))
        while remaining:
            remaining = remaining[os.write(terminal, remaining):]
    else:
        resize(int(data["cols"]), int(data["rows"]))


resize(1000 if os.environ.get("UTARU_LOGIN_PTY") else 100, 30)
selector = selectors.DefaultSelector()
selector.register(terminal, selectors.EVENT_READ)
selector.register(0, selectors.EVENT_READ)
pending = b""
try:
    running = True
    while running:
        for key, _ in selector.select():
            if key.fd == terminal:
                try:
                    chunk = os.read(terminal, 65536)
                except OSError as error:
                    if error.errno != errno.EIO:
                        raise
                    chunk = b""
                if not chunk:
                    running = False
                    break
                sys.stdout.buffer.write(chunk)
                sys.stdout.buffer.flush()
            else:
                chunk = os.read(0, 65536)
                if not chunk:
                    running = False
                    break
                pending += chunk
                while b"\n" in pending:
                    line, pending = pending.split(b"\n", 1)
                    command(line)
finally:
    os.close(terminal)
    status = close_children(pid)

if os.WIFEXITED(status):
    raise SystemExit(os.WEXITSTATUS(status))
raise SystemExit(1)
