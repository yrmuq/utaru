import os
from pathlib import Path
import subprocess
import tempfile
from unittest.mock import patch

from migration import builds as storage


def put(path, text='value'):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


with tempfile.TemporaryDirectory() as test:
    base = Path(test).resolve()
    builds, tools, projects, core = [base / s for s in ('builds', 'versions', 'projects', 'core')]
    for path in [builds / 'apps', builds / 'cache', tools, projects, core]:
        path.mkdir(parents=True, exist_ok=True)
    profiles = [{'uid': 20001, 'folder': 'codex-1'}, {'uid': 20002, 'folder': 'agy-1'}]
    for profile in profiles:
        home = core / profile['folder']
        put(home / '.npm/_cacache/example')
        put(home / '.npm/config', 'private')
        put(home / 'jdk/release', 'JAVA_VERSION="21"')
        put(home / 'jdk/bin/java', 'binary')
    for name in ['valid', 'tracked', 'mixed', 'linked']:
        repo = projects / 'demo' / name
        put(repo / 'Cargo.toml')
        put(repo / 'target/CACHEDIR.TAG', 'Signature: 8a477f597d28d172789f06886806bc55')
        put(repo / 'target/.rustc_info.json')
        put(repo / 'target/debug/.cargo-lock')
        put(repo / 'target/debug/build/generated')
        put(repo / '.gitignore', '/target/')
        subprocess.run(['git', 'init', '-q', repo], check=True)
        if name == 'tracked':
            subprocess.run(['git', '-C', repo, 'add', '-f', 'target/debug/build/generated'], check=True)
        if name == 'mixed':
            put(repo / 'target/debug/build/private.db')
        if name == 'linked':
            (repo / 'target').rename(repo / 'original')
            (repo / 'target').symlink_to('original')
    link = core / 'codex-1/.cache'
    link.symlink_to(projects)
    put(projects / 'pip/keep')
    args = (core, builds, tools, projects, profiles, {'demo': 20001})
    with patch.object(storage.shutil, 'disk_usage') as space:
        space.return_value.free = 1024
        try:
            storage.migrate(*args)
        except RuntimeError:
            pass
        else:
            raise AssertionError('Expected to defer copying on a nearly full disk')
        assert not (builds / '.imported-v1').exists()
        assert not (builds / 'cache/npm/20001/_cacache').exists()
        assert (core / 'codex-1/.npm/_cacache/example').is_file()
        assert (projects / 'demo/valid/target').is_dir()
    with patch.object(storage, 'same', return_value=False):
        try:
            storage.migrate(*args)
        except RuntimeError:
            pass
        else:
            raise AssertionError('Failed copy did not fail migration')
    assert not (builds / '.imported-v1').exists()
    assert (core / 'codex-1/.npm/_cacache/example').is_file()
    assert (projects / 'demo/valid/target').is_dir()
    storage.migrate(*args)
    assert (builds / 'apps/demo/20001/cargo/valid/debug/build/generated').is_file()
    assert not (projects / 'demo/valid/target').exists()
    for name in ['tracked', 'mixed', 'linked']:
        assert (projects / 'demo' / name / 'target/debug/build/generated').is_file()
    assert (projects / 'pip/keep').is_file()
    for p in profiles:
        assert (core / p['folder'] / 'jdk').resolve() == tools / 'java/21'
        assert (core / p['folder'] / '.npm/config').read_text() == 'private'
        assert (builds / 'cache/npm' / str(p['uid']) / '_cacache/example').is_file()
    put(projects / 'demo/valid/target/keep')
    storage.migrate(*args)
    assert (projects / 'demo/valid/target/keep').is_file()
