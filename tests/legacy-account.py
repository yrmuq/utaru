import os
from pathlib import Path
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from migration.legacy_account import candidates


def put(path, data=b'file'):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return path


elf = b'\x7fELF' + bytes(4)
image = elf + b'AI\x02\x00'

with tempfile.TemporaryDirectory() as temp:
    base = Path(temp).resolve()
    home = base / 'codex-1'
    full = home / 'demo-tools/cmake'
    package = home / '.local/demo-tools/cmake'
    for path in (full / 'cmake', package):
        put(path / '__init__.py')
        put(path / 'data/bin/cmake', elf)
    put(full / 'bin/cmake')
    put(full / 'cmake-3.31.10.dist-info/METADATA')
    tools = home / 'android/tools'
    jdk = tools / 'usr/lib/jvm/java-21-openjdk-amd64'
    put(jdk / 'release')
    put(jdk / 'bin/java', elf)
    put(jdk / 'bin/javac', elf)
    prop = put(tools / 'etc/java-21-openjdk/security/java.security')
    (jdk / 'conf').mkdir()
    (jdk / 'conf/java.security').symlink_to(prop)
    (jdk / 'lib/security').mkdir(parents=True)
    (jdk / 'lib/src.zip').symlink_to('../../openjdk-21/src.zip')
    certs = put(home / 'android/cacerts')
    (jdk / 'lib/security/cacerts').symlink_to(certs)
    expected = {('tools', path) for path in (full, package, tools)}
    for folder in ('s-img-db236a3', 'demo-test/final', 'demo-tools/new', 'demo-tools/patch/built'):
        staging = home / folder
        bundle = staging / 'squashfs-root'
        put(bundle / 'usr/bin/example', elf)
        put(bundle / 'example.desktop')
        put(bundle / 'example.png')
        (bundle / 'AppRun').symlink_to('usr/bin/example')
        (bundle / '.DirIcon').symlink_to('example.png')
        expected.add(('appimage', bundle))
        expected.add(('appimage', put(staging / 'demo.AppImage', image)))
    expected.add(('appimage', put(home / 'demo-tools/demo.AppImage', image)))
    put(home / 'demo-test/decoy.AppImage', elf)
    put(home / 'demo-test/packaged/already-handled.AppImage', image)
    put(home / 'hidden-tools/.git/config')
    put(home / 'hidden-tools/demo.AppImage', image)
    put(home / '.codex/demo-tools/demo.AppImage', image)
    (home / 'other-tools').symlink_to(full.parent)
    (home / 'demo-test/linked.AppImage').symlink_to(full.parent / 'demo.AppImage')
    assert set(candidates(home)) == expected

    def rejected(path, extra):
        assert all(candidate != path for _, candidate in candidates(home))
        extra.unlink()

    rejected(full, put(full / 'cmake/data/extra/.git/config'))
    (full / 'cmake/data/extra/.git').rmdir()
    rejected(package, put(package / 'data/extra/PG_VERSION'))
    rejected(bundle, put(bundle / 'usr/extra/credentials.toml'))
    rejected(bundle, put(bundle / 'usr/extra/store.sqlite'))
    foreign = put(home / 'android/outside')
    for dest in (foreign, tools / 'etc/not-there', prop.parent / '../security/java.security',
                 '../../../../../../outside', 'missing', 'unsafe'):
        link = jdk / 'lib/unsafe'
        link.symlink_to(dest)
        rejected(tools, link)
    certs.unlink()
    certs.symlink_to(foreign)
    rejected(tools, certs)
    put(certs)
    hard = bundle / 'usr/hard'
    hard.hardlink_to(foreign)
    rejected(bundle, hard)
    fifo = bundle / 'usr/special'
    os.mkfifo(fifo)
    rejected(bundle, fifo)
    assert set(candidates(home)) == expected
