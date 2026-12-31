import os
from pathlib import Path
import subprocess
import tempfile
import time
from unittest.mock import patch

from migration import builds, legacy_work


def put(path, data=b'file'):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return path


def age(path):
    old = time.time() - 10 * 86400
    for name in [*path.rglob('*'), path]:
        os.utime(name, (old, old), follow_symlinks=False)


def cluster(path):
    for name in legacy_work._PG_DIRS:
        (path / name).mkdir(parents=True, exist_ok=True)
    for name in legacy_work._PG_FILES:
        put(path / name)
    put(path / 'PG_VERSION', b'16\n')
    put(path / 'global/pg_control')
    put(path / 'base/1/PG_VERSION', b'16\n')
    put(path / 'pg_wal/000000010000000000000001', b'head' + bytes(256 * 1024))
    age(path)
    return path


with tempfile.TemporaryDirectory() as test:
    base = Path(test).resolve()
    root, tools, projects, core = (base / p for p in ('builds', 'versions', 'projects', 'core'))
    for path in (root / 'apps', root / 'cache', tools, projects, core):
        path.mkdir(parents=True)
    for i in range(1, 6):
        put(root / f'.imported-v{i}', b'{}')
    local = projects / 'demo/.tools'
    closed = cluster(local / 'pgtest.abc123')
    admin = cluster(local / 'admintest.A0b1c2')
    data = cluster(local / 'db')
    active = cluster(local / 'pgtest.aaaaaa')
    put(active / 'postmaster.pid')
    age(active)
    other = cluster(local / 'pgtest.bbbbbb')
    (other / 'pg_tblspc/data').symlink_to(data)
    age(other)
    fresh = cluster(local / 'pgtest.cccccc')
    put(fresh / 'base/1/table')
    backup = cluster(local / 'pgtest.dddddd')
    put(backup / 'notes')
    age(backup)
    hard = cluster(local / 'pgtest.eeeeee')
    (hard / 'base/1/link').hardlink_to(backup / 'notes')
    age(hard)
    remote = cluster(projects / 'external/.tools/pgtest.abcdef')
    repo = projects / 'pack'
    put(repo / '.gitignore', b'/output.flatpak\n')
    subprocess.run(['git', 'init', '-q', repo], check=True)
    package = put(repo / 'output.flatpak', b'flatpak\0bundle')
    untracked = put(repo / 'other.flatpak', b'flatpak\0bundle')
    age(package)
    age(untracked)
    source = local / 'postgresql-16.4'
    for name in ['configure', 'config.status', 'GNUmakefile', 'src/backend/main/main.c',
                 'src/include/postgres.h', 'contrib/readme', 'doc/readme']:
        put(source / name)
    age(source)
    (source / 'src/include/header').symlink_to(data / 'log')
    age(source)
    assert not list(p for _, p in legacy_work.project_candidates(projects / 'demo') if p == source)
    (source / 'src/include/header').unlink()
    age(source)
    assert not builds.clean_tree(closed)
    frames = core / 'codex-1/tmp/gui/frames'
    for name in ('1-1.ppm', '1-2.ppm'):
        put(frames / name, b'P6\n')
    age(frames)
    home = core / 'codex-1'
    registry = home / 's-cargo/registry'
    recovered = root / 'cache/cargo/20001/legacy/s-cargo/registry'
    index = 'index.crates.io-' + 'a' * 16
    put(registry / 'CACHEDIR.TAG')
    for name in ['index', 'cache']:
        (recovered / name).mkdir(parents=True)
        (registry / name).symlink_to(recovered / name)
    for name in ['safe-1.0.0', 'mixed-1.0.1', 'missing-2.0.0']:
        folder = registry / 'src' / index / name
        put(folder / 'Cargo.toml')
        put(folder / '.cargo-ok')
        if name.startswith('mixed'):
            put(folder / 'private.key')
        if not name.startswith('missing'):
            put(recovered / 'cache' / index / (name + '.crate'))
        age(folder)
    npm = home / 'n8n-migration-123456/verification/upgrade-demo/npm/node_modules'
    put(npm / '.package-lock.json')
    put(npm / 'lib/program')
    (npm / '.bin').mkdir()
    (npm / '.bin/demo').symlink_to('../lib/program')
    age(npm)
    scratch = put(local / 'final/demo.AppImage', b'\x7fELF1234AI\x02data')
    age(scratch)
    put(local / 'final/note.md')
    profiles = [dict(folder='codex-1', uid=20001)]
    args = (core, root, tools, projects, profiles, {'demo': 20001, 'external': 20001, 'pack': 20001})
    events = []
    with patch.object(builds, 'mounted_projects', return_value={'external'}):
        with patch.object(builds, 'same_cluster', return_value=False):
            try:
                builds.migrate(*args)
            except RuntimeError:
                pass
            else:
                raise AssertionError('Failed verification must stop the import')
        assert not closed.is_symlink() and not (root / '.imported-v6').exists()
        builds.migrate(*args, report=events.append)
    assert events[-1]['failed'] == 0 and (root / '.imported-v6').exists()
    assert (closed / 'PG_VERSION').read_bytes() == b'16\n'
    assert (admin / 'pg_wal/000000010000000000000001').read_bytes() == b'head' + bytes(256 * 1024)
    assert (closed.resolve().stat().st_mode & 0o777) == 0o700
    for item in (admin, closed, source):
        assert item.is_symlink() and item.resolve().is_relative_to(root / 'apps/.recovered')
    for item in (data, active, other, fresh, backup, hard, remote, untracked):
        assert not item.is_symlink() and item.exists()
    assert frames.is_symlink() and frames.resolve().is_relative_to(root / 'apps/.accounts/20001')
    assert (npm / '.bin/demo').read_bytes() == b'file' and npm.is_symlink()
    assert scratch.is_symlink() and not (local / 'final/note.md').is_symlink()
    packages = registry / 'src' / index
    assert (packages / 'safe-1.0.0').resolve() == recovered / 'src' / index / 'safe-1.0.0'
    assert not (packages / 'mixed-1.0.1').is_symlink() and not (packages / 'missing-2.0.0').is_symlink()
    if os.getuid() != 0:
        assert package.is_symlink() and package.read_bytes() == b'flatpak\0bundle'
    builds.migrate(*args, report=lambda e: events.clear())
    assert events
