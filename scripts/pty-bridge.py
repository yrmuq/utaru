import base64
import ctypes
import errno
import fcntl
import json
import os
import pty
import selectors
import signal
import struct
import sys
import termios

def stop(_number, _frame):
    raise SystemExit(0)


signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGINT, stop)

# Adopt detached tmux and CLI descendants so stopping a tab closes their workspace handles.
libc = ctypes.CDLL(None, use_errno=True)
PR_SET_CHILD_SUBREAPER = 36
if libc.prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != 0:
    code = ctypes.get_errno()
    raise OSError(code, os.strerror(code))

pid, terminal = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], sys.argv[1:])


def close_children():
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    status = 0
    while True:
        for child in child_pids():
            try:
                os.kill(child, signal.SIGKILL)
            except ProcessLookupError:
                pass
        try:
            reaped, result = os.waitpid(-1, 0)
        except ChildProcessError:
            return status
        if reaped == pid:
            status = result


def child_pids():
    parent = os.getpid()
    try:
        with open(f'/proc/self/task/{parent}/children', encoding='ascii') as children:
            return [int(child) for child in children.read().split()]
    except FileNotFoundError:
        # Some kernels omit the task/children shortcut.
        children = []
        for entry in os.scandir('/proc'):
            if not entry.name.isdecimal():
                continue
            try:
                with open(entry.path + '/status', encoding='utf-8', errors='replace') as status:
                    if any(line.startswith('PPid:') and int(line.split()[1]) == parent for line in status):
                        children.append(int(entry.name))
            except (FileNotFoundError, ProcessLookupError, PermissionError):
                pass
        return children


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


resize(100, 30)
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
    status = close_children()

if os.WIFEXITED(status):
    raise SystemExit(os.WEXITSTATUS(status))
raise SystemExit(1)
