"""Identify packaged software left outside the managed account build directories."""
import os
from pathlib import Path
import re
import stat


def allowed(name):
    name = name.casefold()
    return ('.env' not in name and name not in {
        '.git', '.ssh', '.aws', '.gnupg', '.config', '.codex', '.gemini', '.npmrc', '.netrc', 'pg_version',
        'credentials.toml', 'credentials.json', 'auth.json', 'cargo.toml', 'package.json', 'pyproject.toml',
    } and not name.endswith(('.db', '.sqlite', '.sqlite3', '.pem', '.key', '.jks', '.keystore')))


def folder(path):
    return (allowed(path.name) and not path.is_symlink() and path.is_dir()
            and not os.path.lexists(path / '.git') and not os.path.lexists(path / 'PG_VERSION'))


def single(path):
    if not allowed(path.name):
        return False
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    return stat.S_ISREG(info.st_mode) and info.st_nlink == 1


def header(path):
    if single(path):
        with path.open('rb') as stream:
            return stream.read(12)
    return b''


def self_contained(root, *, jdk=None):
    # Validate link targets against the scanned tree without traversing account-controlled links.
    device = root.lstat().st_dev
    pending = [root]
    entries, links = set(), {}
    while pending:
        parent = pending.pop()
        for path in parent.iterdir():
            if not allowed(path.name):
                return False
            info = path.lstat()
            if info.st_dev != device:
                return False
            if stat.S_ISDIR(info.st_mode):
                pending.append(path)
            elif stat.S_ISLNK(info.st_mode):
                target = path.readlink()
                if not all(allowed(part) for part in target.parts):
                    return False
                if target.is_absolute():
                    if not jdk or '..' in target.parts:
                        return False
                    if path == jdk / 'lib/security/cacerts' and target == root.parent / 'cacerts':
                        if not single(target):
                            return False
                        continue
                    if not target.is_relative_to(root / 'etc' / jdk.name.rsplit('-', 1)[0]):
                        return False
                else:
                    parts = list(target.parts)
                    base = parent
                    while parts and parts[0] == '..':
                        base = base.parent
                        parts.pop(0)
                    if '..' in parts or not base.is_relative_to(root):
                        return False
                    target = base.joinpath(*parts)
                    if jdk and path == jdk / 'lib/src.zip' and target == jdk.parent / 'openjdk-21/src.zip':
                        continue  # Debian packages the optional JDK sources separately.
                links[path] = target
                continue
            elif not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                return False
            entries.add(path)
    for target in links.values():
        for _ in range(40):
            if target not in links:
                break
            target = links[target]
        if target not in entries:
            return False
    return True


def cmake_bundle(path):
    if not folder(path):
        return False
    package = path
    if folder(path / 'cmake'):
        package = path / 'cmake'
        if not (folder(path / 'bin') and single(path / 'bin/cmake')
                and all(re.fullmatch(r'bin|cmake|cmake-[0-9.]+\.dist-info', n) for n in os.listdir(path))):
            return False
    return (set(os.listdir(package)) <= {'__init__.py', '__main__.py', '__pycache__', '_version.py',
                                        '_version.pyi', 'data', 'py.typed'}
            and single(package / '__init__.py') and folder(package / 'data') and folder(package / 'data/bin')
            and header(package / 'data/bin/cmake').startswith(b'\x7fELF') and self_contained(path))


def openjdk(root):
    if not folder(root) or set(os.listdir(root)) != {'etc', 'usr'}:
        return False
    if not all(folder(root / part) for part in ('etc', 'usr', 'usr/lib', 'usr/lib/jvm')):
        return False
    for path in (root / 'usr/lib/jvm').iterdir():
        match = re.fullmatch(r'java-(\d+)-openjdk-(?:amd64|arm64)', path.name)
        if match and folder(path) and folder(root / 'etc' / ('java-' + match[1] + '-openjdk')):
            return (single(path / 'release') and folder(path / 'bin') and
                    all(header(path / 'bin' / exe).startswith(b'\x7fELF') for exe in ['java', 'javac'])
                    and self_contained(root, jdk=path))
    return False


def images(root, *, unpacked=False):
    if not folder(root):
        return
    for path in root.iterdir():
        if allowed(path.name) and path.name.endswith('.AppImage'):
            data = header(path)
            if data.startswith(b'\x7fELF') and data[8:11] == b'AI\x02':
                yield 'appimage', path
    app = root / 'squashfs-root'
    if unpacked and folder(app) and folder(app / 'usr'):
        names = os.listdir(app)
        if ('AppRun' in names and any(n.endswith('.desktop') for n in names)
                and all(n in {'AppRun', '.DirIcon', 'usr'} or n.endswith(('.desktop', '.png')) for n in names)
                and self_contained(app)):
            yield 'appimage', app


def candidates(home):
    if not home.is_absolute() or home.resolve() != home or not folder(home):
        return
    if folder(home / 'android') and openjdk(home / 'android/tools'):
        yield 'tools', home / 'android/tools'
    for parent in (home, home / '.local'):
        if not folder(parent):
            continue
        for root in parent.iterdir():
            if parent == home and re.fullmatch(r'[\w-]+-img-[a-f0-9]{7,40}', root.name):
                yield from images(root, unpacked=True)
            elif root.name.endswith(('-test', '-tools')) and folder(root):
                if root.name.startswith('.'):
                    continue
                if cmake_bundle(root / 'cmake'):
                    yield 'tools', root / 'cmake'
                yield from images(root)
                for stage in ('new', 'final'):
                    yield from images(root / stage, unpacked=True)
                if folder(root / 'patch'):
                    yield from images(root / 'patch/built', unpacked=True)
