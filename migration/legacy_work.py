"""Narrow identification of leftover test data. No deletion, execution or config parsing."""
import os
from pathlib import Path
import re
import stat
import time


_WEEK = 7 * 86400
_PG_DIRS = set('base global pg_commit_ts pg_dynshmem pg_logical pg_multixact pg_notify pg_replslot '
               'pg_serial pg_snapshots pg_stat pg_stat_tmp pg_subtrans pg_tblspc pg_twophase pg_wal pg_xact'.split())
_PG_FILES = set('PG_VERSION log pg_hba.conf pg_ident.conf postgresql.auto.conf postgresql.conf postmaster.opts'.split())


def _dir(path):
    return not path.is_symlink() and path.is_dir() and path.resolve() == path


def _file(path):
    return not path.is_symlink() and path.is_file() and path.stat().st_nlink == 1


def _isolated(path, *, before=None, source=False, modules=False):
    device = path.lstat().st_dev
    pending = [path]
    while pending:
        parent = pending.pop()
        for item in os.scandir(parent):
            name = item.name.lower()
            if ('.env' in name or name in {'.git', '.ssh', '.npmrc', '.netrc', 'credentials.toml', 'postmaster.pid',
                                            'recovery.signal', 'standby.signal', 'backup_label', 'tablespace_map'}):
                return False
            info = item.stat(follow_symlinks=False)
            if info.st_dev != device or (before is not None and info.st_mtime >= before):
                return False
            if stat.S_ISDIR(info.st_mode):
                pending.append(Path(item.path))
            elif (source or modules) and stat.S_ISLNK(info.st_mode):
                # The configured PostgreSQL headers can point back into this same source tree.
                target = os.readlink(item.path)
                if '.env' in target.lower() or (modules and os.path.isabs(target)):
                    return False
                dest = Path(os.path.normpath(parent / target))
                if not dest.is_relative_to(path) or not _file(dest) or dest.resolve() != dest:
                    return False
            elif not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                return False
    return True


def closed_test_cluster(path):
    """Do not generalize this check to application data directories."""
    if not _dir(path):
        return False
    cutoff = time.time() - _WEEK
    names = set(os.listdir(path))
    if (path.stat().st_mtime >= cutoff or names - _PG_DIRS - _PG_FILES
            or not _PG_DIRS <= names or not (_PG_FILES - {'log'}) <= names
            or not all(_dir(path / d) for d in _PG_DIRS)
            or not all(_file(path / f) for f in names - _PG_DIRS)
            or not _file(path / 'global/pg_control')
            or not _dir(path / 'base/1')
            or any(os.listdir(path / d) for d in ('pg_tblspc', 'pg_replslot', 'pg_twophase'))
            or not _isolated(path, before=cutoff)):
        return False
    with (path / 'PG_VERSION').open('rb') as version:
        return bool(re.fullmatch(rb'[1-9]\d\n?', version.read(8)))


def _postgres_source(path):
    # Keep builds with local changes private to the original project, never publish as an SDK.
    return (_dir(path) and not os.path.lexists(path / '.git') and
            all(_dir(path / d) for d in ('src', 'src/backend', 'src/backend/main', 'src/include', 'contrib', 'doc')) and
            all(_file(path / f) for f in ('configure', 'config.status', 'GNUmakefile',
                                          'src/backend/main/main.c', 'src/include/postgres.h')) and
            _isolated(path, source=True, before=time.time() - _WEEK))


def _npm(path):
    return (_dir(path) and _file(path / '.package-lock.json') and _dir(path / '.bin')
            and _isolated(path, before=time.time() - _WEEK, modules=True))


def _bundles(root):
    if not _dir(root) or os.path.lexists(root / '.git'):
        return
    for path in root.iterdir():
        if ('.env' in path.name.lower() or path.suffix not in ('.AppImage', '.flatpak')
                or not _file(path) or path.stat().st_mtime >= time.time() - _WEEK):
            continue
        with path.open('rb') as binary:
            header = binary.read(12)
        if path.suffix == '.AppImage' and header.startswith(b'\x7fELF') and header[8:11] == b'AI\x02':
            yield 'appimage', path
        elif path.suffix == '.flatpak' and header.startswith(b'flatpak\0'):
            yield 'app', path


def project_candidates(project):
    root = project / '.tools'
    if _dir(root) and not os.path.lexists(root / '.git'):
        for path in root.iterdir():
            if re.fullmatch(r'(?:pgtest|admintest)\.[a-zA-Z0-9]{6}', path.name) and closed_test_cluster(path):
                yield 'cluster', path
            elif re.fullmatch(r'postgresql-\d+\.\d+', path.name) and _postgres_source(path):
                yield 'app', path
            elif re.fullmatch(r'd\d+art|final|rendered', path.name):
                yield from _bundles(path)
            elif re.fullmatch(r'pg\d+\.tar\.bz2', path.name) and _file(path):
                with path.open('rb') as archive:
                    if archive.read(3) == b'BZh':
                        yield 'cache', path
    for repo in [project, *(d for d in project.iterdir() if re.fullmatch(r'n8n-nodes-[\w-]+', d.name))]:
        if not _dir(repo / '.git') or not _dir(repo / 'app'):
            continue
        for folder in (repo / 'app').iterdir():
            if re.fullmatch(r'before-\d+\.\d+\.\d+', folder.name) and _npm(folder / 'node_modules'):
                yield 'cache', folder / 'node_modules'
    if _dir(project / '.git'):
        for path in project.iterdir():
            if ('.env' not in path.name.lower() and path.suffix == '.flatpak' and _file(path)
                    and path.stat().st_mtime < time.time() - _WEEK):
                with path.open('rb') as bundle:
                    signature = bundle.read(8)
                if signature == b'flatpak\0':
                    yield 'app', path


def frames(home):
    root = home / 'tmp/gui'
    if not _dir(root) or os.path.lexists(root / '.git'):
        return
    for path in root.iterdir():
        if not re.fullmatch(r'frames|(?:old|new|pkg)(?:add|remove)\d*', path.name) or not _dir(path):
            continue
        files = list(path.iterdir())
        if len(files) < 2 or not all(re.fullmatch(r'\d+(?:-\d+)?\.ppm', f.name) and _file(f) for f in files):
            continue
        if max(f.stat().st_mtime for f in files) >= time.time() - _WEEK:
            continue
        for image in files:
            with image.open('rb') as stream:
                if stream.read(2) != b'P6':
                    break
        else:
            yield 'app', path


def account_candidates(home):
    yield from frames(home)
    if _dir(home / 'tmp'):
        for item in (home / 'tmp').iterdir():
            if re.fullmatch(r'[a-f0-9]{7,40}\.zip', item.name) and _file(item) and item.stat().st_mtime < time.time() - _WEEK:
                with item.open('rb') as archive:
                    if archive.read(4) == b'PK\x03\x04':
                        yield 'cache', item
            elif re.fullmatch(r'pub\d+', item.name):
                yield from _bundles(item / 'final')
                yield from _bundles(item / 'built')
        yield from _bundles(home / 'tmp/gui/package-setup')
    if _dir(home / '.cache'):
        for item in (home / '.cache').iterdir():
            if re.fullmatch(r'[\w-]+-prior', item.name):
                yield from _bundles(item)
    for stage in home.iterdir():
        if not re.fullmatch(r'n8n-migration-[a-zA-Z0-9]{6,12}', stage.name) or not _dir(stage / 'verification'):
            continue
        for check in (stage / 'verification').iterdir():
            if re.fullmatch(r'upgrade-[\w-]+', check.name) and _npm(check / 'npm/node_modules'):
                yield 'cache', check / 'npm/node_modules'
        public = stage / 'verification/n8n-user/.cache/n8n/public'
        if _dir(public) and _file(public / 'index.html') and _isolated(public, before=time.time() - _WEEK):
            yield 'cache', public


def registry_packages(home, recovered):
    """A mixed registry may contain private fixtures. Only import intact, cached packages."""
    registry = home / 's-cargo/registry'
    if not _dir(registry / 'src') or not _file(registry / 'CACHEDIR.TAG'):
        return
    for name in ('cache', 'index'):
        original = registry / name
        if not original.is_symlink() or original.readlink() != recovered / name or not _dir(recovered / name):
            return
    for index in (registry / 'src').iterdir():
        if not re.fullmatch(r'index\.crates\.io-[a-f0-9]{16}', index.name) or not _dir(index):
            continue
        archives = recovered / 'cache' / index.name
        if not _dir(archives):
            continue
        for package in index.iterdir():
            if not re.fullmatch(r'[\w-]+-\d+\.\d+\.\d+[\w.+-]*', package.name) or '.env' in package.name.lower():
                continue
            if (_dir(package) and _file(package / 'Cargo.toml') and _file(package / '.cargo-ok')
                    and _file(archives / (package.name + '.crate')) and _isolated(package, before=time.time() - _WEEK)):
                yield package
