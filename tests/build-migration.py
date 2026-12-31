import os
from pathlib import Path
import subprocess
import tempfile
from unittest.mock import patch

from migration import builds as storage


def put(path, text='value'):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


assert storage.progress_bytes('    6,324,224B  75%   6.15MB/s    0:00:00') == 6324224
assert storage.progress_bytes('       6324224  75%   6.15MB/s    0:00:00') == 6324224
assert storage.progress_bytes('sending incremental file list') is None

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
    assert (tools / 'java/.linked-21').is_file()
    for p in profiles:
        assert (core / p['folder'] / 'jdk').resolve() == tools / 'java/21'
        assert (core / p['folder'] / '.npm/config').read_text() == 'private'
        assert (builds / 'cache/npm' / str(p['uid']) / '_cacache/example').is_file()
    put(projects / 'demo/valid/target/keep')
    storage.migrate(*args)
    assert (projects / 'demo/valid/target/keep').is_file()

    # A previous installation already has a v1 marker and a newly populated target.
    (builds / '.imported-v2').unlink()
    module = projects / 'demo/mobile'
    put(module / 'build.gradle.kts')
    put(module / '.gitignore', '/build/')
    put(module / 'build/outputs/app.apk')
    put(module / 'build/intermediates/manifest')
    put(module / 'build/kotlinToolingMetadata/project.json')
    subprocess.run(['git', 'init', '-q', module], check=True)
    put(builds / 'apps/demo/20001/gradle/mobile/build/current', 'preserve')
    put(projects / 'demo/.tools/gradle-home/caches/CACHEDIR.TAG')
    cache = projects / 'demo/.tools/gradle-home/caches'
    put(cache / 'modules-2/cache')
    put(projects / 'demo/.tools/gradle-home/gradle.properties', 'private')
    put(core / 'agy-1/.cache/go-build/data', 'test' * 262144)
    (builds / 'cache/go/20002').mkdir(parents=True)
    events = []
    storage.migrate(*args, report=events.append)
    assert (builds / 'apps/demo/20001/gradle/mobile/build/current').read_text() == 'preserve'
    assert (builds / 'apps/demo/20001/imported/mobile/build/outputs/app.apk').is_file()
    assert not (module / 'build').exists()
    assert cache.is_symlink() and (cache / 'modules-2/cache').is_file()
    assert (cache.parent / 'gradle.properties').read_text() == 'private'
    assert (builds / 'cache/go/20002/data').is_file()
    assert {e['phase'] for e in events} >= {'scan', 'copy', 'verify', 'done'}
    assert events[-1]['completed'] == 3 and events[-1]['processedBytes'] == events[-1]['totalBytes']
    assert events[-1]['movedBytes'] > 0
    assert any(e['phase'] == 'copy' and 0 < e['currentBytes'] < e['totalBytes'] for e in events)
    assert (builds / '.imported-v2').is_file()
    storage.migrate(*args, report=lambda e: events.clear())
    assert events

# v4 recognises old project-specific work directories without adopting arbitrary account contents.
with tempfile.TemporaryDirectory() as test:
    base = Path(test).resolve()
    builds, tools, projects, core = [base / s for s in ('builds', 'versions', 'projects', 'core')]
    for path in (builds / 'apps', builds / 'cache', tools, projects, core):
        path.mkdir(parents=True)
    for n in range(1, 4):
        put(builds / f'.imported-v{n}', '{}')
    home = core / 'codex-1'
    profiles = [{'uid': 20001, 'folder': 'codex-1'}]
    for name in ['demo-test/target', '.cache/review', 'mixed/target', 'tracked/target']:
        output = home / name
        put(output / 'CACHEDIR.TAG', 'Signature: 8a477f597d28d172789f06886806bc55')
        put(output / '.rustc_info.json')
        put(output / 'debug/.cargo-lock')
        put(output / 'debug/build/result', 'compiled')
    put(home / 'demo-test/target/cxxbridge/glue')
    put(home / '.cache/review/fontconfig/fonts.conf')
    put(home / '.cache/review/session.conf', 'local')
    put(home / 'mixed/target/debug/private.sqlite')
    put(home / 'tracked/.git/config')
    put(home / 'ordinary/target/debug/build/keep')
    put(home / 'android/home/caches/CACHEDIR.TAG')
    put(home / 'android/home/caches/modules-2/androidx.sqlite/file')
    put(home / '.npm/_npx/generated/package')
    put(home / 'tmp/compiled/CACHEDIR.TAG', 'Signature: 8a477f597d28d172789f06886806bc55')
    put(home / 'tmp/compiled/.rustc_info.json')
    put(home / 'tmp/compiled/release/.cargo-lock')
    put(home / 'tmp/compiled/release/build/out')
    put(home / '.android/cli/bundles/lock')
    put(home / '.android/cli/bundles/example/data')
    put(home / 'demo-apt/lists/lock')
    put(home / 'demo-apt/lists/mirror_InRelease')
    put(home / 'demo-apt/libs/usr/lib/sample.so')
    put(home / 's-cargo/registry/CACHEDIR.TAG')
    put(home / 's-cargo/registry/cache/archive')
    put(home / 's-cargo/registry/src/.npmrc', 'leave')
    put(home / '.local/demo-tools/jdk/release', 'JAVA_VERSION="23"')
    put(home / '.local/demo-tools/jdk/bin/java', 'local java')
    put(home / 'other-tools/jdk/release', 'JAVA_VERSION="23"')
    put(home / 'other-tools/jdk/bin/java', 'other java')
    put(home / 'other-tools/jdk/private.pem')
    put(tools / 'java/23/bin/java', 'existing')
    put(home / 'android/gradle-9.4/bin/gradle')
    put(home / 'android/gradle-9.4/lib/gradle-launcher-9.4.jar')
    put(home / 'android/gradle-8.0/bin/gradle')
    put(projects / 'sample/.tools/gradle-8.7/bin/gradle')
    put(projects / 'sample/.tools/gradle-8.7/lib/gradle-launcher-8.7.jar')
    put(projects / 'sample/.tools/temp/robolectric-nativeruntime-assets/icu-123a/icu/data')
    put(projects / 'sample/.tools/temp/custom/keep')
    for folder in (home / 'demo-tools/packaged', projects / 'sample/.tools/candidate'):
        put(folder / 'squashfs-root/usr/bin/demo')
        put(folder / 'squashfs-root/AppRun')
        put(folder / 'squashfs-root/demo.desktop')
        put(folder / 'demo.AppImage')
    put(projects / 'sample/.tools/candidate/notes.md', 'preserve')
    args = (core, builds, tools, projects, profiles, {'sample': 20001})
    events = []
    storage.migrate(*args, report=events.append)
    assert (builds / '.imported-v4').is_file() and events[-1]['failed'] == 0
    for name in ['demo-test/target', '.cache/review']:
        output = home / name
        assert not output.is_symlink() and (output / 'debug').is_symlink()
        assert (output / 'debug').resolve().is_relative_to(builds / 'cache/cargo/20001')
        assert (output / 'debug/build/result').read_text() == 'compiled'
    assert (home / '.cache/review/session.conf').read_text() == 'local'
    assert (home / 'demo-test/target/cxxbridge/glue').is_file()
    for name in ('mixed', 'tracked', 'ordinary'):
        assert not (home / name / 'target').is_symlink()
        assert not (home / name / 'target/debug').is_symlink()
    assert (home / 'android/home/caches').resolve() == builds / 'cache/gradle/20001/legacy/android/home/caches'
    assert (home / '.npm/_npx').resolve() == builds / 'cache/npm/20001/_npx'
    assert (home / 'tmp/compiled').resolve() == builds / 'cache/cargo/20001/legacy/tmp/compiled'
    assert (home / '.android/cli/bundles').resolve().is_relative_to(builds / 'cache/xdg/20001')
    assert (home / 'demo-apt/lists').resolve().is_relative_to(builds / 'cache/xdg/20001')
    assert (home / 'demo-apt/libs').resolve().is_relative_to(tools / '.accounts/20001')
    assert (home / 'demo-tools/packaged').resolve().is_relative_to(builds / 'cache/projects/20001')
    assert not (projects / 'sample/.tools/candidate').is_symlink()
    assert (home / 's-cargo/registry/cache').is_symlink()
    assert not (home / 's-cargo/registry/src').is_symlink()
    assert (home / '.local/demo-tools/jdk').resolve().is_relative_to(tools / '.accounts/20001')
    assert (home / '.local/demo-tools/jdk/bin/java').read_text() == 'local java'
    assert (tools / 'java/23/bin/java').read_text() == 'existing'
    assert not (home / 'other-tools/jdk').is_symlink()
    assert (home / 'android/gradle-9.4').is_symlink()
    assert not (home / 'android/gradle-8.0').is_symlink()
    assert (projects / 'sample/.tools/gradle-8.7').resolve().is_relative_to(tools / '.recovered')
    assert (projects / 'sample/.tools/temp/robolectric-nativeruntime-assets').is_symlink()
    assert (projects / 'sample/.tools/temp/custom/keep').is_file()
    storage.migrate(*args, report=lambda e: events.clear())
    assert events

# v3 recovers builds that the earlier import could not associate with an account.
with tempfile.TemporaryDirectory() as test:
    base = Path(test).resolve()
    builds, tools, projects, core = [base / s for s in ('builds', 'versions', 'projects', 'core')]
    for path in [builds / 'apps', builds / 'cache', tools, projects, core]:
        path.mkdir(parents=True, exist_ok=True)
    for n in (1, 2):
        put(builds / f'.imported-v{n}', '{}')
    home = core / 'codex-1'
    profiles = [{'uid': 20001, 'folder': 'codex-1'}]

    def cargo(path):
        put(path / 'CACHEDIR.TAG', 'Signature: 8a477f597d28d172789f06886806bc55')
        put(path / '.rustc_info.json')
        put(path / 'debug/.cargo-lock')
        put(path / 'debug/build/example', 'compiled')

    cargo(home / '.cache/other-project-dev')
    cargo(home / '.cache/mixed')
    put(home / '.cache/mixed/debug/PG_VERSION')
    put(home / '.cache/ordinary/debug/build/example')
    put(tools / 'java/21/bin/java', 'shared')
    put(home / 'jdk/release', 'JAVA_VERSION="21"')
    put(home / 'jdk/bin/java', 'private variant')
    target = projects / 'orphan'
    subprocess.run(['git', 'init', '-q', target], check=True)
    put(target / '.gitignore', '/target/\n/app/build/\n/.gradle/\n')
    put(target / 'Cargo.toml')
    cargo(target / 'target')
    put(target / 'app/build.gradle.kts')
    put(target / 'app/build/outputs/app.apk')
    put(target / 'app/build/intermediates/manifest')
    cache = target / '.gradle/local/caches'
    put(cache / 'CACHEDIR.TAG')
    put(cache / 'modules-2/file')
    put(target / '.gradle/local/wrapper/dists/archive')
    put(target / '.gradle/local/gradle.properties', 'private')
    custom = projects / 'custom'
    jdk = custom / '.tools/jdk'
    put(jdk / 'release', 'JAVA_VERSION="21"')
    put(jdk / 'bin/java', 'local')
    sdk = custom / '.tools/sdk/build-tools/35.0.0'
    put(sdk / 'source.properties', 'Pkg.Revision = 35.0.0')
    put(custom / '.tools/pgtest/db/PG_VERSION')
    put(custom / '.tools/db/credentials.toml')
    put(custom / '.tools/sdk/platforms/android-35/source.properties', 'Pkg.Revision = 2')
    (custom / '.tools/sdk/platforms/android-35/link').symlink_to('/etc/passwd')
    repo = custom / 'desktop'
    subprocess.run(['git', 'init', '-q', repo], check=True)
    put(repo / '.gitignore', '/packaging/appimage/build/\n')
    bundle = repo / 'packaging/appimage/build'
    for name in ['AppDir/AppRun', 'AppDir/demo.desktop', 'artifacts.jsonl']:
        put(bundle / name)
    other = projects / 'external/.tools/jdk'
    put(other / 'bin/java')
    put(other / 'release', 'JAVA_VERSION="21"')

    args = (core, builds, tools, projects, profiles, {'orphan': None, 'custom': 20001, 'external': None})
    events = []
    with patch.object(storage, 'mounted_projects', return_value={'external'}):
        with patch.object(Path, 'symlink_to', side_effect=OSError('Interrupted linking')):
            try:
                storage.migrate(*args)
            except RuntimeError:
                pass
            else:
                raise AssertionError('An interrupted import must be retried')
        assert not (builds / '.imported-v3').exists()
        assert not (target / 'target').is_symlink()
        assert (target / 'target/debug/build/example').read_text() == 'compiled'
        assert (jdk / 'bin/java').read_text() == 'local'
        storage.migrate(*args, report=events.append)
    assert (builds / '.imported-v3').is_file()
    assert events[-1]['failed'] == 0 and events[-1]['completed'] == 9
    assert (home / '.cache/other-project-dev').resolve() == builds / 'cache/cargo/20001/targets/other-project-dev'
    assert not (home / '.cache/mixed').is_symlink()
    assert not (home / '.cache/ordinary').is_symlink()
    assert (home / 'jdk').is_symlink() and (home / 'jdk/bin/java').read_text() == 'private variant'
    assert (tools / 'java/21/bin/java').read_text() == 'shared'
    assert (home / 'jdk').resolve().name.startswith('21-import-')
    key = (builds / 'apps/orphan/.recovery-id').read_text()
    assert (target / 'target').resolve() == builds / 'apps/.recovered' / key / 'target'
    assert (target / 'target/debug/build/example').read_text() == 'compiled'
    assert (target / 'app/build').is_symlink() and (target / 'app/build/outputs/app.apk').is_file()
    assert cache.resolve() == builds / 'cache/projects/.recovered' / key / '.gradle/local/caches'
    assert (target / '.gradle/local/wrapper/dists').is_symlink()
    assert (target / '.gradle/local/gradle.properties').read_text() == 'private'
    assert not (builds / 'apps/orphan/20001').exists()
    assert jdk.is_symlink() and jdk.resolve().is_relative_to(tools / '.recovered')
    assert (jdk / 'bin/java').read_text() == 'local' and sdk.is_symlink()
    assert (custom / '.tools/pgtest/db/PG_VERSION').is_file()
    assert (custom / '.tools/db/credentials.toml').is_file()
    assert not (custom / '.tools/sdk/platforms/android-35').is_symlink()
    assert not other.is_symlink()
    assert bundle.is_symlink() and (bundle / 'AppDir/AppRun').is_file()
    storage.migrate(*args, report=lambda e: events.clear())
    assert events

# Only recover identified leftovers on a v4 volume. Leave live caches and databases in place.
with tempfile.TemporaryDirectory() as test:
    base = Path(test).resolve()
    builds, tools, projects, core = [base / s for s in ('builds', 'versions', 'projects', 'core')]
    for path in (builds / 'apps', builds / 'cache', tools, projects, core):
        path.mkdir(parents=True)
    for n in range(1, 5):
        put(builds / f'.imported-v{n}', '{}')
    home = core / 'codex-1'
    android = home / 'android'
    android.mkdir(parents=True)
    (android / 'sdk').mkdir()
    put(android / 'gradle.zip', 'PK\x03\x04gradle')
    put(android / 'ktfmt.jar', 'PK\x03\x04jar')
    put(android / 'other.zip', 'PK\x03\x04other')
    put(android / 'local.apk', 'unrelated')
    put(android / 'collision.apk', 'PK\x03\x04local')
    conflict = builds / 'apps/.accounts/20001/android/collision.apk'
    put(conflict, 'different')
    put(home / 'demo-apt/libthing_2.1-1_amd64.deb', '!<arch>\narchive')
    put(home / '.cache/pip/current', 'preserve')
    scratch = home / 'tmp/work'
    put(scratch / 'squashfs-root/usr/bin/demo')
    put(scratch / 'squashfs-root/AppRun')
    put(scratch / 'squashfs-root/demo.desktop')
    put(scratch / 'prior', '\x7fELFartifact')
    (scratch / 'prior').chmod(0o755)
    put(home / 'tmp/private/prior', '\x7fELFuser')
    root = projects / 'demo/.tools'
    (root / 'sdk').mkdir(parents=True)
    put(root / 'gradle.zip', 'PK\x03\x04download')
    put(root / 'pg/bin/pg_ctl')
    put(root / 'pg/bin/postgres')
    put(root / 'pgtest.abc/PG_VERSION', '16')
    put(root / 'audit/bin/cargo-audit')
    put(root / 'audit/data/keep')
    put(root / 'download/demo-desktop', '\x7fELFdesktop')
    (root / 'download/demo-desktop').chmod(0o755)
    (root / 'p.zip').symlink_to(android / 'gradle.zip')
    (root / 'b.zip').hardlink_to(android / 'other.zip')
    put(projects / 'external/.tools/pg/bin/pg_ctl')
    put(projects / 'external/.tools/pg/bin/postgres')
    put(projects / 'tracked/.tools/pg/bin/pg_ctl')
    put(projects / 'tracked/.tools/pg/bin/postgres')
    subprocess.run(['git', 'init', '-q', projects / 'tracked'], check=True)
    profiles = [{'uid': 20001, 'folder': 'codex-1'}]
    args = (core, builds, tools, projects, profiles, {'demo': None, 'external': None, 'tracked': None})
    events = []
    with patch.object(storage, 'mounted_projects', return_value={'external'}):
        with patch.object(storage.shutil, 'copyfile', side_effect=lambda src, dest: put(dest, 'partial')):
            try:
                storage.migrate(*args)
            except RuntimeError:
                pass
            else:
                raise AssertionError('A damaged copy must not replace the original')
        assert not (builds / '.imported-v5').exists()
        assert not (android / 'gradle.zip').is_symlink()
        assert (android / 'gradle.zip').read_text() == 'PK\x03\x04gradle'
        storage.migrate(*args, report=events.append)
    assert (builds / '.imported-v5').is_file() and events[-1]['failed'] == 0
    assert (android / 'gradle.zip').resolve().is_relative_to(builds / 'cache/projects/20001')
    assert (android / 'ktfmt.jar').resolve().is_relative_to(tools / '.accounts/20001')
    assert (home / 'demo-apt/libthing_2.1-1_amd64.deb').is_symlink()
    assert (scratch / 'prior').is_symlink() and (scratch / 'prior').stat().st_mode & 0o100
    assert (scratch / 'prior').resolve().is_relative_to(builds / 'apps/.accounts/20001')
    assert (root / 'download/demo-desktop').resolve().is_relative_to(builds / 'apps/.recovered')
    assert (root / 'pg').resolve().is_relative_to(tools / '.recovered')
    assert (root / 'gradle.zip').resolve().is_relative_to(builds / 'cache/projects/.recovered')
    assert (root / 'pgtest.abc/PG_VERSION').read_text() == '16'
    assert not (root / 'audit').is_symlink() and not (root / 'b.zip').is_symlink()
    assert (root / 'p.zip').readlink() == android / 'gradle.zip'
    assert not (projects / 'tracked/.tools/pg').is_symlink()
    assert not (projects / 'external/.tools/pg').is_symlink()
    assert not (home / '.cache/pip').is_symlink() and not (home / 'tmp/private/prior').is_symlink()
    assert not (android / 'local.apk').is_symlink() and not (android / 'other.zip').is_symlink()
    assert (android / 'collision.apk').read_text() == 'PK\x03\x04local' and conflict.read_text() == 'different'
    storage.migrate(*args, report=lambda e: events.clear())
    assert events
    # A retry can reuse a verified file if installing its link was interrupted.
    retry = android / 'retry.apk'
    put(retry, 'PK\x03\x04retry')
    destination = conflict.parent / retry.name
    size = retry.stat().st_size
    params = (retry, destination, os.getuid(), builds / '.migration', size, lambda *_: None)
    with patch.object(Path, 'replace', side_effect=OSError('interrupted')):
        try:
            storage.transfer_file(*params)
        except OSError:
            pass
        else:
            raise AssertionError('Expected interrupted link installation')
    assert not retry.is_symlink() and destination.read_bytes() == retry.read_bytes()
    assert storage.transfer_file(*params) and retry.resolve() == destination
