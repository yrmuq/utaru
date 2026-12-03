import ctypes
import os
import signal


def stop(_number, _frame):
    raise SystemExit(0)


def supervise_children():
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    # Adopt detached CLI descendants so stopping a process closes its workspace handles.
    libc = ctypes.CDLL(None, use_errno=True)
    PR_SET_CHILD_SUBREAPER = 36
    if libc.prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != 0:
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code))


def close_children(pid):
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
