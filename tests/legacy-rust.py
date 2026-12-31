import os
from pathlib import Path
import tempfile
from unittest.mock import patch

from migration import builds, legacy_rust


def put(path, data=b'fixture'):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return path


def metadata(repo):
    git = repo / '.git'
    put(git / 'HEAD', b'ref: refs/heads/main\n')
    put(git / 'refs/heads/main')
    put(git / 'objects/ab/cd')
    return git


def workspace(repo):
    stage = metadata(repo) / (repo.name + '-rust.aB9eF012')
    put(stage / 'Cargo.toml')
    put(stage / 'Cargo.lock')
    put(stage / 'local.rs')
    put(stage / 'rustup/settings.toml')
    put(stage / 'cargo/config.toml')
    put(stage / 'rustup-init', b'\x7fELFinstaller').chmod(0o755)
    tool = stage / 'rustup/toolchains/stable-x86_64-unknown-linux-gnu'
    put(tool / 'bin/rustc')
    put(tool / 'lib/rustlib/multirust-channel-manifest.toml')
    for folder in ('target', 'cargo/registry'):
        put(stage / folder / 'CACHEDIR.TAG', b'Signature: 8a477f597d28d172789f06886806bc55\n')
    for part in ('index', 'cache', 'src'):
        put(stage / 'cargo/registry' / part / 'test')
    put(stage / 'target/.rustc_info.json')
    put(stage / 'target/debug/.cargo-lock')
    put(stage / 'target/debug/build/result')
    put(stage / 'artifact/target/debug' / (repo.name + '-tools'), b'\x7fELFbinary')
    put(stage / 'artifact/dist' / (repo.name + '-x86_64.AppImage'), b'\x7fELF1234AI\x02image')
    put(stage / 'artifact/dist' / (repo.name + '-x86_64.AppImage.sha256'))
    return stage, tool


with tempfile.TemporaryDirectory() as test:
    base = Path(test).resolve()
    project = base / 'projects/demo'
    stage, tool = workspace(project / 'nested')
    expected = {stage / 'target': 'cargo', tool: 'tools', stage / 'cargo/registry': 'cache',
                stage / 'rustup-init': 'cache', stage / 'artifact': 'appimage'}
    assert {source: kind for kind, source in legacy_rust.candidates(project)} == expected
    recovered = base / 'builds'
    tools = base / 'utilities/versions'
    for part in (recovered / 'apps', recovered / 'cache/projects', tools):
        part.mkdir(parents=True)

    def run():
        plan = builds.ImportPlan(lambda *_: None, 1)
        for kind, source in legacy_rust.candidates(project):
            root = tools if kind == 'tools' else recovered / ('cache/projects' if kind == 'cache' else 'apps')
            owner = os.getuid()
            area = builds.recovery_area(recovered, project, root, owner)
            target = builds.transfer_path(area, source.relative_to(project), owner)
            scratch = builds.ensure((tools if kind == 'tools' else recovered) / '.migration')
            options = dict(single=True) if source.is_file() else dict(link=True)
            plan.add(kind, source, target, owner, scratch, **options)
        plan.run()
        return plan.stats['completed']

    same = builds.same
    with patch.object(builds, 'same', side_effect=lambda src, dest: src != tool and same(src, dest)):
        try:
            run()
        except RuntimeError:
            pass
        else:
            raise AssertionError('Expected interrupted transfer')
    assert not tool.is_symlink() and (tool / 'bin/rustc').read_bytes() == b'fixture'
    assert run() == 1 and run() == 0
    for path, kind in expected.items():
        assert path.is_symlink()
        assert path.resolve().is_relative_to(tools if kind == 'tools' else recovered)
    assert (stage / 'target/debug/build/result').read_bytes() == b'fixture'
    for name in ('local.rs', 'Cargo.toml', 'Cargo.lock', 'cargo/config.toml', 'rustup/settings.toml'):
        assert (stage / name).resolve() == stage / name
    assert (stage.parent / 'HEAD').read_bytes() == b'ref: refs/heads/main\n'
    assert (stage.parent / 'objects/ab/cd').read_bytes() == b'fixture'

with tempfile.TemporaryDirectory() as test:
    base = Path(test).resolve()
    stage, tool = workspace(base / 'direct')
    assert len(list(legacy_rust.candidates(base / 'direct'))) == 5
    linked = base / 'other'
    linked.mkdir()
    (linked / '.git').symlink_to(stage.parent, target_is_directory=True)
    assert not list(legacy_rust.candidates(linked))
    (tool / 'bin/link').symlink_to(stage.parent / 'HEAD')
    (stage / 'target/debug/hard').hardlink_to(stage / 'local.rs')
    put(stage / 'cargo/registry/src/new/.git/config')
    put(stage / 'artifact/note.txt')
    put(stage / 'rustup-init', b'not executable')
    assert not list(legacy_rust.candidates(base / 'direct'))
    stage, _ = workspace(base / 'name')
    stage.rename(stage.with_name('rust-build'))
    assert not list(legacy_rust.candidates(base / 'name'))

with tempfile.TemporaryDirectory() as test:
    project = Path(test).resolve()
    git = metadata(project / 'demo')
    appimage = b'\x7fELF1234AI\x02image'
    flatpak = b'flatpak\0data'
    suffixes = ['dev-64a53af.TnaATZ', 'v0.7.0-verified.Vyl84w', 'v0.6.0-artifacts.jqzSCa',
                'v0.7.0-draft.tjrtFV', 'flatpak-draft.uMhLag', 'elf.J2wbeP',
                'release-check/before', 'release-check/after']
    expected = {}
    for suffix in suffixes:
        folder = git / ('demo-' + suffix)
        expected[put(folder / 'demo.AppImage', appimage)] = 'appimage'
        expected[put(folder / 'demo.flatpak', flatpak)] = 'app'
        for name in ('release.json', 'image.png', 'source.rs', 'archive.zip', 'invalid.flatpak', 'invalid.AppImage'):
            put(folder / name)
        put(folder / 'src/ignored.AppImage', appimage)
    extracted = git / 'demo-elf.J2wbeP/squashfs-root'
    put(extracted / 'usr/bin/demo')
    put(extracted / 'demo.desktop')
    (extracted / 'AppRun').symlink_to('usr/bin/demo')
    expected[extracted] = 'appimage'
    for folder in ('hooks', 'objects', 'other-elf.J2wbeP', 'demo-unrelated.J2wbeP', 'demo-release-check',
                   'demo-release-check/private', 'utaru-bot-elf.J2wbeP'):
        put(git / folder / 'keep.AppImage', appimage)
    bot = metadata(project / 'utaru-bot')
    put(bot / 'utaru-bot-elf.J2wbeP/demo.AppImage', appimage)
    outside = put(project / 'outside.flatpak', flatpak)
    folder = git / 'demo-elf.J2wbeP'
    (folder / 'hard.flatpak').hardlink_to(outside)
    (folder / 'link.flatpak').symlink_to(outside)
    (git / 'demo-dev-aaaaaaa.J2wbeP').symlink_to(folder)
    nested = git / 'demo-elf.123456'
    put(nested / '.git/config')
    put(nested / 'ignored.AppImage', appimage)
    assert {path: kind for kind, path in legacy_rust.candidates(project, builds.packaged_app)} == expected
    (extracted / 'escape').symlink_to('../../HEAD')
    assert extracted not in {path for _, path in legacy_rust.candidates(project, builds.packaged_app)}
