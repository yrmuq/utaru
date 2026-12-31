#!/usr/bin/python3 -I
"""Install a relocatable tool once. The publisher never runs installation commands."""
import contextlib
import fcntl
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import tarfile
import tempfile
import time

ROOT = Path('/utilities/versions')
SOCKET = '/run/utaru/tools.sock'


def key(name, version):
    if not all(isinstance(part, str) and '.env' not in part.casefold() and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.+-]{0,119}', part)
               for part in (name, version)):
        raise ValueError('Invalid tool name or version')
    return ROOT / name / version


def record_use(target, project):
    if (not isinstance(project, str) or not project or len(project) > 160 or '/' in project
            or project.startswith('.') or '.env' in project.lower() or not project.isprintable()):
        return
    usage = target.with_name('.use-' + target.name + '.json')
    try:
        history = {}
        if usage.is_file() and not usage.is_symlink() and usage.stat().st_nlink == 1:
            history = json.loads(usage.read_text())
        history[project] = time.time_ns() // 1_000_000
        with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
            data = Path(tmp) / 'usage'
            data.write_text(json.dumps(history))
            data.chmod(0o600)
            data.replace(usage)
    except (OSError, ValueError, TypeError):
        pass  # Failure to save usage must never interrupt a build.


@contextlib.contextmanager
def version_lock(target):
    # A migrated version may have no lock yet. Coordinate its first request with removal.
    parent = os.open(target.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(parent, fcntl.LOCK_SH)
        lock = target.with_name('.lock-' + target.name)
        if target.is_dir() and not lock.exists():
            target.with_name('.linked-' + target.name).touch(exist_ok=True)
        with lock.open('a') as handle:
            fcntl.flock(handle, fcntl.LOCK_EX)
            yield
    finally:
        os.close(parent)


def receive(conn):
    conn.settimeout(1800)
    with conn.makefile('rb') as stream:
        name, version, *context = json.loads(stream.readline(4096))
        project = context[0] if context else None
        target = key(name, version)
        target.parent.mkdir(exist_ok=True, mode=0o755)
        # One writer per version. A concurrent caller waits before downloading anything.
        with version_lock(target):
            if target.is_dir():
                record_use(target, project)
                conn.sendall(b'ready\n')
                return
            conn.sendall(b'install\n')
            with tempfile.TemporaryDirectory(dir=ROOT, prefix='.install-') as scratch:
                dest = Path(scratch) / 'package'
                dest.mkdir()
                with tarfile.open(fileobj=stream, mode='r|') as archive:
                    for member in archive:
                        if not (member.isdir() or member.isfile() or member.issym()):
                            raise ValueError('Unsupported file type')
                        item = tarfile.data_filter(member, dest)
                        if item is None:
                            raise ValueError('Invalid entry')
                        if item.issym() and os.path.isabs(item.linkname):
                            raise ValueError('Absolute link')
                        item.mode = 0o755 if item.isdir() or (item.mode or 0) & 0o111 else 0o644
                        archive.extract(item, dest, filter='data')
                # Consume the end padding and require the sender to complete the transfer.
                while stream.read(65536):
                    pass
                if not any(dest.iterdir()):
                    raise ValueError('Empty installation')
                dest.rename(target)
                record_use(target, project)
                conn.sendall(b'ready\n')


def install(name, version, command):
    target = key(name, version)
    project = os.environ.get('UTARU_PROJECT')
    with socket.socket(socket.AF_UNIX) as conn:
        try:
            conn.connect(SOCKET)
        except OSError:
            if target.is_dir():
                return target
            raise
        conn.sendall(json.dumps([name, version, project]).encode() + b'\n')
        with conn.makefile('rb') as reply:
            status = reply.readline()
            if status == b'install\n':
                if not command:
                    raise ValueError('No installer specified')
                with tempfile.TemporaryDirectory() as scratch:
                    env = {**os.environ, 'UTARU_TOOL_DIR': scratch, 'NPM_CONFIG_PREFIX': scratch,
                           'CARGO_INSTALL_ROOT': scratch, 'GOBIN': str(Path(scratch) / 'bin')}
                    subprocess.run(command, env=env, stdout=sys.stderr, check=True)
                    with conn.makefile('wb') as stream, tarfile.open(fileobj=stream, mode='w|') as archive:
                        # Inline hard links so streamed extraction never seeks backwards.
                        def add_file(info):
                            if info.islnk():
                                info.type = tarfile.REGTYPE
                                info.linkname = ''
                                info.size = (Path(scratch) / info.name).stat().st_size
                            return info
                        for item in Path(scratch).iterdir():
                            archive.add(item, arcname=item.name, filter=add_file)
                    conn.shutdown(socket.SHUT_WR)
                status = reply.readline()
            if status != b'ready\n':
                raise ValueError('Installation failed')
    return target


if __name__ == '__main__':
    if sys.argv[1:] == ['--receive']:
        ROOT = Path.cwd()
        os.umask(0o022)
        with socket.socket(fileno=0) as connection:
            receive(connection)
    elif len(sys.argv) >= 4 and sys.argv[1] == 'install':
        print(install(sys.argv[2], sys.argv[3], sys.argv[4:]))
    else:
        sys.exit('Usage: utaru-tool install NAME VERSION COMMAND [ARG...]\n'
                 'Install into $UTARU_TOOL_DIR. Prints the existing or newly installed directory.')
