#!/usr/bin/env python3
"""Wrap non-interactive `gh auth login` runs in a PTY with terminal prompt replies."""

import errno
import fcntl
import os
import pty
import re
import select
import signal
import struct
import sys
import termios

REAL_GH = '/usr/bin/gh'
ANSI_RE = re.compile(rb'\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[@-Z\\-_]')


def is_interactive_login(argv, stdin_tty=None, stdout_tty=None, env=None):
    """Return True when `gh auth login` needs PTY emulation."""
    if env is None:
        env = os.environ
    positionals = [arg for arg in argv if not arg.startswith('-')]
    if positionals[:2] != ['auth', 'login']:
        return False
    if any(arg in ('-h', '--help', '--with-token') for arg in argv):
        return False
    if env.get('ANTIGRAVITY_SOURCE_METADATA') or env.get('CODEX_CI') or env.get('CI'):
        return True
    if stdin_tty is None:
        stdin_tty = sys.stdin.isatty()
    if stdout_tty is None:
        stdout_tty = sys.stdout.isatty()
    return not (stdin_tty and stdout_tty)


def login_args(argv):
    """Default `gh auth login` to HTTPS unless a protocol flag was already passed."""
    has_protocol = any(
        arg == '-p' or arg == '--git-protocol' or arg.startswith('--git-protocol=') or arg.startswith('-p=')
        for arg in argv
    )
    return list(argv) if has_protocol else [*argv, '--git-protocol', 'https']


def run_pty(command, env):
    """Run command inside a PTY, answering cursor-position queries and login prompts."""
    pid, fd = pty.fork()
    if pid == 0:
        os.execve(command[0], command, env)

    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 24, 80, 0, 0))

    def forward_signal(signum, _frame):
        try:
            os.kill(pid, signum)
        except ProcessLookupError:
            pass

    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, forward_signal)

    raw_tail = b''
    plain_tail = b''
    answered_git = False
    pressed_enter = False

    try:
        while True:
            r, _, _ = select.select([fd], [], [], 1.0)
            if fd in r:
                try:
                    chunk = os.read(fd, 4096)
                except OSError as err:
                    if err.errno != errno.EIO:
                        raise
                    chunk = b''
                if not chunk:
                    break
                sys.stdout.buffer.write(chunk)
                sys.stdout.buffer.flush()
                raw_tail = (raw_tail + chunk)[-4096:]
                while b'\x1b[6n' in raw_tail:
                    raw_tail = raw_tail.split(b'\x1b[6n', 1)[1]
                    os.write(fd, b'\x1b[24;1R')
                plain_tail = (plain_tail + ANSI_RE.sub(b'', chunk))[-4096:]
                if not answered_git and b'(Y/n)' in plain_tail:
                    os.write(fd, b'y\r')
                    answered_git = True
                if not pressed_enter and b'Press Enter' in plain_tail:
                    os.write(fd, b'\r')
                    pressed_enter = True
    finally:
        os.close(fd)

    _, status = os.waitpid(pid, 0)
    return os.waitstatus_to_exitcode(status)


def main(argv=None, real_gh=REAL_GH):
    """Pass through normal `gh` invocations or wrap non-TTY `gh auth login`."""
    args = sys.argv[1:] if argv is None else list(argv)
    if not is_interactive_login(args):
        os.execv(real_gh, [real_gh, *args])
    env = dict(os.environ)
    if not env.get('BROWSER'):
        # Let `gh` print the verification URL directly instead of searching for a desktop browser.
        env['BROWSER'] = '/bin/false'
    return run_pty([real_gh, *login_args(args)], env)


if __name__ == '__main__':
    raise SystemExit(main())
