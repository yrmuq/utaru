"""Offline-size accounting and bounded, lock-aware maintenance of managed storage."""
import contextlib
import fcntl
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import time
import uuid

DAY = 86400
RETENTION_DAYS = (1, 2, 3, 7, 14, 30)
KEY = re.compile(r'(?:bot-)?[0-9]+')
ID = re.compile(r'[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}')


def permitted(name):
    return '.env' not in name.lower() and name not in ('.', '..') and '/' not in name


def directory(path):
    try:
        return stat.S_ISDIR(path.lstat().st_mode) and path.resolve() == path
    except (OSError, RuntimeError):
        return False


def subdirs(path):
    if directory(path):
        for name in os.listdir(path):
            if permitted(name) and directory(path / name):
                yield path / name


def regular(path):
    try:
        st = path.lstat()
        return stat.S_ISREG(st.st_mode) and st.st_nlink == 1 and path.resolve() == path
    except (OSError, RuntimeError):
        return False


@contextlib.contextmanager
def lock(path, *, shared=False):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        try:
            fcntl.flock(fd, (fcntl.LOCK_SH if shared else fcntl.LOCK_EX) | fcntl.LOCK_NB)
        except BlockingIOError:
            yield False
        else:
            yield True
    finally:
        os.close(fd)


def bound_socket(path):
    # A filesystem socket can outlive its owner. Never connect to it to check.
    name = os.fsencode(path)
    with open('/proc/net/unix', 'rb') as table:
        for line in table:
            fields = line.rstrip(b'\n').split(None, 7)
            if len(fields) != 8:
                continue
            address = fields[7]
            if address == name:
                return True
            # Relative binds have no recorded working directory. Err on the side of keeping them.
            if not address.startswith((b'/', b'@')) and os.path.basename(address) == os.path.basename(name):
                return True
    return False


def measure(path, cutoff=None, *, inventory=False, sockets=None):
    """Use allocated bytes, count hard links once and ignore atimes on directories."""
    root = path.lstat()
    pending = [path]
    total = latest = 0
    links = {}
    while pending:
        parent = pending.pop()
        st = parent.lstat()
        if not stat.S_ISDIR(st.st_mode) or st.st_dev != root.st_dev:
            return None
        total += st.st_blocks * 512
        latest = max(latest, st.st_mtime_ns)
        if cutoff and latest >= cutoff:
            return None
        for entry in os.scandir(parent):
            if not permitted(entry.name) or (not inventory and entry.name == 'postmaster.pid'):
                return None
            info = entry.stat(follow_symlinks=False)
            if info.st_dev != root.st_dev:
                return None
            if stat.S_ISDIR(info.st_mode):
                pending.append(Path(entry.path))
                continue
            if stat.S_ISLNK(info.st_mode):
                if '.env' in os.readlink(entry.path).lower():
                    return None
            elif sockets is not None and stat.S_ISSOCK(info.st_mode):
                if bound_socket(entry.path):
                    return None
                sockets.add((info.st_dev, info.st_ino, info.st_ctime_ns))
                latest = max(latest, info.st_mtime_ns)
                if cutoff and latest >= cutoff:
                    return None
            elif not stat.S_ISREG(info.st_mode):
                return None
            else:
                latest = max(latest, info.st_mtime_ns, info.st_atime_ns)
                if cutoff and latest >= cutoff:
                    return None
            if info.st_nlink > 1:
                count = links[info.st_ino] = links.get(info.st_ino, 0) + 1
                if count != (1 if inventory else info.st_nlink):
                    continue
            total += info.st_blocks * 512
    return (total, latest, root.st_dev, root.st_ino, root.st_ctime_ns)


def erase(path, expected, detach=None, *, sockets=(), keep_root=False):
    # Re-open every component without following links and delete only through pinned descriptors.
    with contextlib.ExitStack() as stack:
        def opened(base, name, mode=os.O_PATH):
            fd = os.open(name, mode | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=base)
            stack.callback(os.close, fd)
            return fd
        parent = opened(None, '/')
        for part in path.parent.parts[1:]:
            parent = opened(parent, part)
        fd = opened(parent, path.name, os.O_RDONLY)
        st = os.fstat(fd)
        if (st.st_dev, st.st_ino, st.st_ctime_ns) != expected[2:]:
            return False
        if detach:
            target = opened(None, '/')
            for part in detach.parent.parts[1:]:
                target = opened(target, part)
            if keep_root:
                # Prepare the replacement in server-owned storage. Never chown
                # a path inside the account's writable cache.
                empty = str(uuid.uuid4())
                os.mkdir(empty, 0o700, dir_fd=target)
                if os.getuid() == 0:
                    os.fchown(opened(target, empty, os.O_RDONLY), st.st_uid, st.st_gid)
            os.rename(path.name, detach.name, src_dir_fd=parent, dst_dir_fd=target)
            moved = os.stat(detach.name, dir_fd=target, follow_symlinks=False)
            if (moved.st_dev, moved.st_ino) != (st.st_dev, st.st_ino):
                raise ValueError('Directory replaced')
            if keep_root:
                os.rename(empty, path.name, src_dir_fd=target, dst_dir_fd=parent)
            return (*expected[:4], moved.st_ctime_ns)

        def remove(root):
            for name in os.listdir(root):
                if not permitted(name):
                    raise ValueError('Reserved entry')
                info = os.stat(name, dir_fd=root, follow_symlinks=False)
                if info.st_dev != st.st_dev:
                    raise ValueError('Nested mount')
                if stat.S_ISDIR(info.st_mode):
                    child = os.open(name, os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=root)
                    try:
                        remove(child)
                    finally:
                        os.close(child)
                    os.rmdir(name, dir_fd=root)
                elif stat.S_ISSOCK(info.st_mode) and (info.st_dev, info.st_ino, info.st_ctime_ns) in sockets:
                    os.unlink(name, dir_fd=root)
                elif stat.S_ISREG(info.st_mode) or stat.S_ISLNK(info.st_mode):
                    if stat.S_ISLNK(info.st_mode) and '.env' in os.readlink(name, dir_fd=root).lower():
                        raise ValueError('Reserved target')
                    os.unlink(name, dir_fd=root)
                else:
                    raise ValueError('Unexpected entry')
        remove(fd)
        os.rmdir(path.name, dir_fd=parent)
        return True


# Only regenerable data. Keep tool installations, Gradle distributions, linked imports,
# lock files, project caches with unknown contents and account configuration intact.
CACHE = {
    'npm': ['_cacache', '_npx'],
    'gradle': ['caches'],
    'cargo': ['registry/cache', 'registry/src', 'registry/index', 'git/db', 'git/checkouts'],
    'pip': ['http', 'http-v2', 'wheels'],
    'xdg': ['corepack', 'yarn', 'nuget', 'bun', 'fontconfig', 'go/pkg/mod'],
}


def cache_entries(root):
    for kind in (*CACHE, 'go', 'modules', 'uv'):
        for base in subdirs(root / 'cache' / kind):
            if not KEY.fullmatch(base.name):
                continue
            guard = root / 'cache/xdg' / base.name
            if not directory(guard):
                # Imported accounts may have no XDG cache until their first session.
                # Creating it changes the parent timestamp, invalidating a concurrent scan.
                if os.path.lexists(guard) or not directory(guard.parent):
                    continue
                guard = guard.parent
            for name in CACHE.get(kind, ()):
                path = base / name
                if directory(path):
                    yield path, guard
            if kind not in CACHE:
                for path in subdirs(base):
                    if ((kind == 'go' and re.fullmatch('[a-f0-9]{2}', path.name))
                            or (kind == 'modules' and not path.name.startswith('.'))
                            or (kind == 'uv' and re.fullmatch(r'(?:archive|wheels|sdists|simple|interpreter|flat-index)-v\d+', path.name))):
                        yield path, guard


def build_projects(root, days):
    if days not in RETENTION_DAYS:
        return
    apps = root / 'apps'
    for project in subdirs(apps):
        if not project.name.startswith('.'):
            yield project, None
    # ProjectDirectories.move creates one UUID directory per deletion. Its mtime
    # records the move even when all of the archived files were already old.
    for archive in subdirs(apps / '.archive'):
        if ID.fullmatch(archive.name):
            for project in subdirs(archive):
                if not project.name.startswith('.'):
                    yield project, archive


def trim_archive(project, archive):
    # Only discard orphaned server markers and empty shells. Preserve unknown data.
    for name in os.listdir(project):
        key = name.removeprefix('.active-')
        if name != key and KEY.fullmatch(key) and not os.path.lexists(project / key):
            marker = project / name
            if regular(marker) and marker.lstat().st_size == 0:
                marker.unlink()
    if not os.listdir(project):
        project.rmdir()
        if not os.listdir(archive):
            archive.rmdir()


def build_parts(path, kind):
    """Split only recognized output layouts. A selected parent always replaces its children."""
    device = path.lstat().st_dev

    def children(parent):
        if directory(parent) and parent.lstat().st_dev == device:
            for child in subdirs(parent):
                if child.lstat().st_dev == device:
                    yield child

    if kind == 'owner':
        for root in children(path):
            if root.name in ('cargo', 'gradle'):
                for repo in children(root):
                    if not repo.name.startswith('.'):
                        yield repo, root.name
            elif (root.name == 'target' or root.name.endswith('-target')) and regular(root / 'CACHEDIR.TAG'):
                yield root, 'cargo'
    elif kind == 'cargo':
        for profile in children(path):
            if profile.name in ('debug', 'release') or regular(profile / '.cargo-lock'):
                yield profile, 'profile'
            elif re.fullmatch(r'[a-z0-9_]+(?:-[a-z0-9_]+){2,}', profile.name):
                for target in children(profile):
                    if regular(target / '.cargo-lock'):
                        yield target, 'profile'
    elif kind == 'profile':
        # A Cargo unit includes its fingerprint and outputs. Never remove individual libraries.
        for package in children(path / 'build'):
            for unit in children(package):
                if (re.fullmatch(r'[0-9a-f]{16}', unit.name)
                        and directory(unit / 'fingerprint') and directory(unit / 'out')):
                    yield unit, None
        for unit in children(path / 'incremental'):
            if re.fullmatch(r'[\w-]+-[a-z0-9]{13}', unit.name):
                yield unit, None
    elif kind == 'gradle':
        # The managed Gradle layout mirrors module paths, each ending in build/.
        pending = [path]
        while pending:
            parent = pending.pop()
            for module in children(parent):
                if module.name == 'build':
                    yield module, None
                elif not module.name.startswith('.'):
                    pending.append(module)


def sweep(opts):
    root = Path(opts['root'])
    now = opts.get('now', time.time() * 1000) / 1000
    categories = opts['days']
    busy = set(opts.get('busy', []))
    plans = opts.get('plans')
    ancestors = {str(parent) for rel in plans or () for parent in Path(rel).parents}
    applying = opts['action'] != 'preview'
    result = dict(entries={}, sizes={}, skipped=0)

    def visit(path, group, guard, lease=None, archive=None, kind=None):
        rel = str(path.relative_to(root))
        selected = plans is None or rel in plans
        if not selected and rel not in ancestors:
            return
        days = categories.get(group)
        if days not in RETENTION_DAYS:
            return
        cutoff = int((now - days * DAY) * 1e9)
        activity = lease or guard
        touched = activity.lstat().st_mtime_ns
        # A session blocks removal while running. Only actual output reads and
        # writes extend retention after it closes.
        if lease and not archive and (guard.parent.name in busy or
                f'{guard.parent.name}/{guard.name}' in busy or touched >= int(now * 1e9)):
            return
        with lock(guard) as available:
            if not available:
                return
        # Older imports link directly to these directories from the account.
        keep_root = group == 'cache' and (path.parent.parent.name, path.name) in {
            ('npm', '_cacache'), ('npm', '_npx'), ('gradle', 'caches')}
        if keep_root:
            with os.scandir(path) as entries:
                if next(entries, None) is None:
                    return
        sockets = set()
        data = measure(path, cutoff, sockets=sockets) if selected else None
        if not data:
            if kind and not archive and (plans is None or rel in ancestors):
                for child, child_kind in build_parts(path, kind):
                    visit(child, group, guard, lease, kind=child_kind)
            return
        # Nanosecond timestamps and inode numbers can exceed JavaScript's safe integer range.
        stamp = [str(n) for n in (*data, touched, guard.lstat().st_ino)]
        if plans is not None and stamp != plans[rel]['stamp']:
            return
        if applying:
            # Switch paths quickly. New sessions need not wait for a large recursive delete.
            retired = root / '.utaru-tmp' / str(uuid.uuid4())
            with lock(guard) as available:
                if not available or activity.lstat().st_mtime_ns != touched:
                    return
                stamp = erase(path, data, retired, keep_root=keep_root)
                if not stamp:
                    return
            if not erase(retired, stamp, sockets=sockets):
                return
        else:
            result['entries'][rel] = dict(group=group, stamp=stamp)
        result['sizes'][group] = result['sizes'].get(group, 0) + data[0]
        return True

    build_days = categories.get('builds')
    for project, archive in build_projects(root, build_days):
        try:
            if archive and archive.lstat().st_mtime >= now - build_days * DAY:
                continue
            removed = False
            for path in subdirs(project):
                if not KEY.fullmatch(path.name):
                    continue
                lease = project / ('.active-' + path.name)
                if regular(lease) and visit(path, 'builds', path, lease, archive, 'owner'):
                    removed = True
            if archive and applying and (removed or plans is None):
                trim_archive(project, archive)
        except (OSError, ValueError):
            result['skipped'] += 1
    if categories.get('cache'):
        for path, guard in cache_entries(root):
            try:
                visit(path, 'cache', guard)
            except (OSError, ValueError):
                result['skipped'] += 1
    return result


def retired_imports(opts):
    root = Path(opts['root'])
    marker = root / '.imported-v6'
    if not regular(marker) or marker.stat().st_size > 8192:
        return 0
    try:
        if json.loads(marker.read_text()).get('failed') != 0:
            return 0
    except (ValueError, AttributeError):
        return 0
    total = 0
    for base in (root, Path(opts['utilities']) / 'versions'):
        for tmp in subdirs(base / '.migration'):
            if not re.fullmatch(r'tmp[\w-]{8}', tmp.name) or tmp.stat().st_mtime_ns > marker.stat().st_mtime_ns:
                continue
            data, receipt = tmp / 'data', tmp / 'destination'
            if not directory(data) or set(os.listdir(tmp)) - {'data', 'destination'}:
                continue
            if regular(receipt) and receipt.stat().st_size < 4096:
                rel = Path(receipt.read_text())
                if rel.is_absolute() or not rel.parts or not all(permitted(part) for part in rel.parts):
                    continue
                dest = base / rel
            elif base == root and not receipt.exists():
                # Legacy transfers had no receipt. Only two staging layouts are unambiguous.
                names = set(os.listdir(data))
                uid = str(data.stat().st_uid)
                if {'index', 'src'} <= names <= {'index', 'cache', 'src'}:
                    dest = root / 'cache/cargo' / uid / 'registry'
                elif 'modules-2' in names:
                    dest = root / 'cache/gradle' / uid / 'caches'
                else:
                    continue
            else:
                continue
            if not directory(dest) or dest.is_relative_to(base / '.migration'):
                continue
            stamp = measure(tmp)
            if not stamp or not measure(dest):
                continue
            # Compare every staged file. The actual installation may contain additional files.
            check = subprocess.run(['/usr/bin/rsync', '-rlcni', '--', str(data) + '/', dest],
                                   capture_output=True, timeout=180)
            if check.returncode == 0 and not check.stdout and erase(tmp, stamp):
                total += stamp[0]
    return total


def scratch(opts):
    root = Path(opts['root']) / '.utaru-tmp'
    cleaned = 0
    ids = opts.get('ids', []) if opts['action'] == 'startup' else [opts.get('id')]
    for key in ids:
        if not isinstance(key, str) or not ID.fullmatch(key):
            continue
        path = root / key
        if not directory(path):
            continue
        sockets = set()
        data = measure(path, sockets=sockets)
        if data and erase(path, data, sockets=sockets):
            cleaned += 1
    return dict(cleaned=cleaned)


if __name__ == '__main__':
    args = json.load(sys.stdin)
    os.nice(10)
    if args['action'] == 'scratch':
        answer = scratch(args)
    elif args['action'] == 'startup':
        answer = scratch(args)
        answer['migrationBytes'] = retired_imports(args)
    elif args['action'] in ('tools', 'drop'):
        sys.path.insert(0, str(Path(__file__).parent))
        from tool_inventory import inventory
        answer = inventory(args)
    else:
        answer = sweep(args)
    print(json.dumps(answer))
