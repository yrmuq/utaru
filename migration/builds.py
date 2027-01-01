"""One-time, offline import. Never execute code from a project or a toolchain."""
import hashlib
import itertools
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time

if __package__:
    from . import legacy_account, legacy_rust, legacy_work
else:
    # Isolated Python (-I) does not add the installed script directory to sys.path.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import legacy_account
    import legacy_rust
    import legacy_work


def directory(path):
    return not path.is_symlink() and path.is_dir() and path.resolve() == path


def regular(path):
    return path.resolve() == path and path.is_file()


def ensure(path, uid=None, mode=0o700):
    if path.is_symlink():
        raise ValueError('Unsafe destination')
    if not path.exists():
        if not directory(path.parent):
            raise ValueError('Invalid parent')
        path.mkdir()
        if uid is not None and os.getuid() == 0:
            os.chown(path, uid, 1000)
        path.chmod(mode)
    if not directory(path):
        raise ValueError('Unsafe directory')
    return path


def same(source, destination):
    # Check file contents, relative names, types and link destinations, not timestamps.
    if not clean_tree(destination, private_cache=True):
        return False
    return identical_tree(source, destination)


def identical_tree(source, destination):
    with subprocess.Popen(['rsync', '-rlcni', '--delete', '--', str(source) + '/', destination],
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as check:
        if check.stdout.read(1):
            check.terminate()
            return False
        return check.wait() == 0


def source_size(source):
    # Keep room for the account database when data and builds share a filesystem.
    size = subprocess.run(['du', '-sb', '--', source], stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, check=True, timeout=120)
    return int(size.stdout.split(maxsplit=1)[0])


def check_space(size, scratch):
    if size + 128 * 1024**2 > shutil.disk_usage(scratch).free:
        raise OSError('Insufficient free space for a verified copy')


def prefix(path, limit):
    with path.open('rb') as handle:
        return handle.read(limit)


def progress_bytes(line):
    # Some rsync versions append a B even in byte mode.
    match = re.match(r'^\s*([0-9][0-9,]*)B?\s+\d+%', line)
    return int(match[1].replace(',', '')) if match else None


def copy_tree(options, source, stage, update):
    command = ['rsync', *options, '--info=progress2', '--no-human-readable', '--outbuf=N', '--', str(source) + '/', stage]
    with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          text=True, errors='replace', env=dict(os.environ, LC_ALL='C')) as proc:
        last = 0
        for line in proc.stdout:
            count = progress_bytes(line)
            if count is not None and time.monotonic() - last >= .5:
                update('copy', count)
                last = time.monotonic()
        if proc.wait():
            raise subprocess.CalledProcessError(proc.returncode, command)


def standalone(path):
    return permitted(path.name) and not path.is_symlink() and regular(path) and path.stat().st_nlink == 1


def transfer_file(source, target, uid, scratch, size, update):
    """Keep downloads private and publish the old path atomically after byte verification."""
    if not standalone(source) or not directory(target.parent):
        return False
    before = source.stat()
    if before.st_size != size:
        return False
    with tempfile.TemporaryDirectory(dir=scratch) as tmp:
        stage = Path(tmp) / 'data'
        exists = os.path.lexists(target)
        if exists:
            if not standalone(target) or (os.getuid() == 0 and target.stat().st_uid != uid):
                return False
            expected_mode = 0o700 if before.st_mode & 0o111 else 0o600
            if target.stat().st_size != size or stat.S_IMODE(target.stat().st_mode) != expected_mode:
                return False
            stage = target
        else:
            check_space(size, scratch)
            shutil.copyfile(source, stage)
            stage.chmod(0o700 if before.st_mode & 0o111 else 0o600)
            if os.getuid() == 0:
                os.chown(stage, uid, 1000)
            os.utime(stage, ns=(before.st_atime_ns, before.st_mtime_ns))
        update('verify', size)
        with source.open('rb') as original, stage.open('rb') as copy:
            if hashlib.file_digest(original, 'sha256').digest() != hashlib.file_digest(copy, 'sha256').digest():
                if exists:
                    return False
                raise ValueError('Incomplete file copy')
        if not exists:
            os.link(stage, target)
            stage.unlink()
        with tempfile.TemporaryDirectory(dir=source.parent) as local:
            link = Path(local) / 'link'
            link.symlink_to(target)
            now = source.lstat()
            if not os.path.samestat(before, now) or before.st_ctime_ns != now.st_ctime_ns:
                return False
            link.replace(source)
    return True


def transfer(source, target, uid, scratch, size, update, *, link=False, public=False, cluster=False):
    if not directory(source) or not directory(target.parent):
        return False
    compare = same
    if cluster:
        if public or not link or not legacy_work.closed_test_cluster(source):
            return False
        compare = same_cluster
    if public and (not target.name or target.name.startswith('.')):
        return False
    verified = False
    if public and directory(target):
        update('verify', size)
        verified = same(source, target)
        if not verified:
            target = tool_variant(source, target)
    if os.path.lexists(target) and (not directory(target) or public or any(target.iterdir())):
        update('verify', size)
        if not link or not directory(target) or not (verified or compare(source, target)):
            return False
        if os.getuid() == 0 and target.stat().st_uid != uid:
            return False
    else:
        check_space(size, scratch)
        with tempfile.TemporaryDirectory(dir=scratch) as tmp:
            stage = Path(tmp) / 'data'
            # A crash can leave a partial staging copy. Keep its intended destination for verification.
            (Path(tmp) / 'destination').write_text(str(target.relative_to(scratch.parent)))
            options = ['-rlHt', '--no-specials', '--no-devices']
            if cluster:
                options.append('--sparse')
            if public:
                options += ['--safe-links', '--chmod=Du=rwx,Dgo=rx,Fu=rwX,Fgo=rX']
            else:
                options += ['--chmod=Du=rwx,Fu=rwX,go=']
            if os.getuid() == 0:
                options += ['-og', '--chown=' + str(uid) + ':1000']
            copy_tree(options, source, stage, update)
            update('verify', size)
            if not compare(source, stage):
                raise ValueError('Incomplete copy')
            if not public:
                stage.chmod(0o700)
            if os.path.lexists(target) and (public or not directory(target) or any(target.iterdir())):
                return False
            stage.rename(target)
    # Preserve the old path only after verifying the destination.
    if link:
        if public or (uid == 65534 and target.parent.parent == scratch.parent):
            # An account may reuse an already published version after the content check above.
            target.with_name('.linked-' + target.name).touch(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=source.parent) as tmp:
            old = Path(tmp) / 'original'
            source.rename(old)
            try:
                source.symlink_to(target, target_is_directory=True)
            except BaseException:
                old.rename(source)
                raise
    else:
        shutil.rmtree(source)
    return True


def same_cluster(source, destination):
    return (legacy_work.closed_test_cluster(destination) and identical_tree(source, destination)
            and legacy_work.closed_test_cluster(source))


def ignored(repo, relative, uid):
    if not directory(repo / '.git'):
        return False
    # Never trust local hooks, filesystem monitors or user Git configuration.
    git = ['git', '-c', 'safe.directory=' + str(repo), '-c', 'core.fsmonitor=false',
           '-c', 'core.hooksPath=/dev/null', '-C', repo]
    opts = dict(env={'PATH': '/usr/bin:/bin', 'GIT_CONFIG_NOSYSTEM': '1', 'HOME': '/nonexistent',
                     'GIT_OPTIONAL_LOCKS': '0'}, capture_output=True, timeout=30)
    if os.getuid() == 0:
        opts.update(user=uid, group=1000, extra_groups=[])
    tracked = subprocess.run([*git, 'ls-files', '--', relative], **opts)
    return (tracked.returncode == 0 and not tracked.stdout and
            subprocess.run([*git, 'check-ignore', '-q', '--', relative], **opts).returncode == 0)


def permitted(name):
    return '.env' not in name.casefold()


def cargo_profiles(cargo):
    if (directory(cargo) and regular(cargo / 'CACHEDIR.TAG') and regular(cargo / '.rustc_info.json')
            and prefix(cargo / 'CACHEDIR.TAG', 43) == b'Signature: 8a477f597d28d172789f06886806bc55'):
        for profile in ('debug', 'release'):
            path = cargo / profile
            if directory(path / 'build') and regular(path / '.cargo-lock'):
                yield path


def cargo_output(cargo):
    return (any(cargo_profiles(cargo)) and set(os.listdir(cargo)) <= {
        'debug', 'release', 'tmp', 'CACHEDIR.TAG', '.rustc_info.json', '.future-incompat-report.json'})


def candidates(repo, uid):
    cargo = repo / 'target'
    if regular(repo / 'Cargo.toml') and cargo_output(cargo) and ignored(repo, 'target', uid):
        yield cargo, 'cargo'
    for module in (repo, repo / 'app'):
        output = module / 'build'
        if (directory(output) and any(regular(module / name) for name in ['build.gradle', 'build.gradle.kts'])
                and directory(output / 'intermediates') and directory(output / 'outputs')
                and all(name in {'generated', 'intermediates', 'kotlin', 'kotlinToolingMetadata', 'kspCaches',
                                 'outputs', 'reports', 'test-results', 'tmp'}
                        or re.fullmatch(r'\d+_\d+\.compiler\.options', name) for name in os.listdir(output))
                and ignored(repo, str(output.relative_to(repo)), uid)):
            yield output, 'gradle'

    bundle = repo / 'packaging/appimage/build'
    if (directory(bundle) and set(os.listdir(bundle)) == {'AppDir', 'artifacts.jsonl'}
            and regular(bundle / 'artifacts.jsonl') and directory(bundle / 'AppDir')
            and regular(bundle / 'AppDir/AppRun') and any(regular(p) for p in (bundle / 'AppDir').glob('*.desktop'))
            and ignored(repo, str(bundle.relative_to(repo)), uid)):
        yield bundle, 'appimage'


def project_caches(project):
    gradle = [project / '.tools/gradle-home', project / '.gradle']
    if directory(project / '.gradle'):
        gradle.extend(p for p in (project / '.gradle').iterdir() if permitted(p.name) and directory(p))
    for home in gradle:
        if regular(home / 'caches/CACHEDIR.TAG') and directory(home / 'caches/modules-2'):
            yield home / 'caches'
            if directory(home / 'wrapper/dists'):
                yield home / 'wrapper/dists'
    registry = project / '.tools/rust/cargo/registry'
    if regular(registry / 'CACHEDIR.TAG') and all(directory(registry / d) for d in ('index', 'src', 'cache')):
        yield registry
    assets = project / '.tools/temp/robolectric-nativeruntime-assets'
    if directory(assets):
        names = os.listdir(assets)
        if names and all(re.fullmatch(r'(?:icu|hyphen-data|fonts)-[a-f0-9]+', n) for n in names):
            yield assets


def recovery_area(builds, project, base, owner):
    # A stable key keeps links working when a project is renamed or another project reuses its name.
    parent = ensure(builds / 'apps' / project.name, mode=0o711)
    marker = parent / '.recovery-id'
    if not os.path.lexists(marker):
        with tempfile.TemporaryDirectory(dir=parent) as tmp:
            key = Path(tmp) / 'id'
            key.write_text(os.urandom(16).hex())
            key.replace(marker)
    if not regular(marker) or not re.fullmatch(rb'[a-f0-9]{32}', prefix(marker, 33)):
        raise ValueError('Invalid recovery key')
    return ensure(ensure(base / '.recovered', mode=0o711) / marker.read_text(), owner)


def transfer_path(base, relative, owner):
    for part in relative.parent.parts:
        base = ensure(base / part, owner)
    return base / relative.name


def eligible_project_path(project, source, reader):
    if any(os.path.lexists(parent / '.git') for parent in (source, *source.parents)
           if project in parent.parents):
        return False
    return not os.path.lexists(project / '.git') or ignored(project, str(source.relative_to(project)), reader)


def packaged_app(path):
    if not directory(path):
        return False
    app = path if path.name == 'squashfs-root' else path / 'squashfs-root'
    if not directory(app / 'usr') or not os.path.lexists(app / 'AppRun'):
        return False
    if app != path:
        names = os.listdir(path)
        if not any(n.endswith('.AppImage') for n in names):
            return False
        if any(n != 'squashfs-root' and not n.endswith(('.AppImage', '.flatpak', '.zip', '.png')) for n in names):
            return False
    return any(n.endswith('.desktop') for n in os.listdir(app)) and safe_tool(path)


def workspace_files(root):
    """Only take named installers and artifacts from recognized staging layouts."""
    if not directory(root) or os.path.lexists(root / '.git'):
        return
    android = directory(root / 'sdk')
    apt = root.name.endswith('-apt')
    for path in root.iterdir():
        name = path.name
        if not permitted(name):
            continue
        if apt and re.fullmatch(r'[\w.+-]+_[\w.+~%:-]+_(?:amd64|arm64|all)\.deb', name):
            kind, signature = 'cache', b'!<arch>\n'
        elif android and re.fullmatch(r'(?:gradle|[bp]|platform-[\d.]+_r\d+|build-tools_r[\d.]+_linux)\.zip', name):
            kind, signature = 'cache', b'PK\x03\x04'
        elif android and name == 'java.tar.gz':
            kind, signature = 'cache', b'\x1f\x8b'
        elif android and name == 'ktfmt.jar':
            kind, signature = 'tools', b'PK\x03\x04'
        elif android and name.endswith('.apk'):
            kind, signature = 'app', b'PK\x03\x04'
        elif not apt and name.endswith('.AppImage'):
            kind, signature = 'appimage', b'\x7fELF'
        else:
            continue
        if not standalone(path):
            continue
        header = prefix(path, 12)
        if header.startswith(signature) and (kind != 'appimage' or header[8:11] == b'AI\x02'):
            yield kind, path


def project_extras(project):
    root = project / '.tools'
    if not directory(root) or os.path.lexists(root / '.git'):
        return
    yield from workspace_files(root)
    for name, binaries in [('pg', ['pg_ctl', 'postgres']), ('audit', ['cargo-audit'])]:
        path = root / name
        if (directory(path) and directory(path / 'bin') and
                set(os.listdir(path)) <= {'bin', 'lib', 'share', '.crates.toml', '.crates2.json'} and
                all(standalone(path / 'bin' / exe) for exe in binaries) and safe_tool(path)):
            yield 'tools', path
    downloads = root / 'download'
    if directory(downloads) and not os.path.lexists(downloads / '.git'):
        for path in downloads.iterdir():
            if (path.name.endswith('-desktop') and standalone(path) and path.stat().st_mode & 0o111
                    and prefix(path, 4) == b'\x7fELF'):
                yield 'app', path


def import_extras(root, uid, builds, tools, scratch, publishers, plan, *, project=False, include_v5=True):
    owner = uid if uid is not None else 1000
    apps = builds / 'apps/.accounts'
    if project:
        sources = itertools.chain(project_extras(root) if include_v5 else (),
                                  legacy_work.project_candidates(root),
                                  legacy_rust.candidates(root, packaged_app))
    else:
        sources = itertools.chain(account_extras(root, apps / str(owner)) if include_v5 else (),
                                  legacy_account.candidates(root), legacy_work.account_candidates(root))
    for kind, source in sources:
        if project:
            path = source.relative_to(root)
            # Only legacy_rust can return a verified scratch artifact inside Git metadata.
            repo = root
            if source.name == 'node_modules' and directory(root / path.parts[0] / '.git'):
                repo = root / path.parts[0]
            if '.git' not in path.parts and not eligible_project_path(repo, source, uid if uid is not None else 65534):
                plan.skip()
                continue
            base = tools if kind == 'tools' else builds / ('cache/projects' if kind == 'cache' else 'apps')
            area = recovery_area(builds, root, ensure(base, mode=0o711), owner)
            if path.parts[0] == '.tools':
                relative = path.relative_to('.tools')
            elif '.git' in path.parts:
                relative = Path('legacy-checks', *(p for p in path.parts if p != '.git'))
            else:
                relative = Path('legacy') / path
        else:
            if kind == 'tools':
                area = private_area(tools / '.accounts', owner)
            elif kind == 'cache':
                area = ensure(private_area(builds / 'cache/projects', owner) / '.legacy', owner)
            else:
                area = private_area(apps, owner)
            relative = source.relative_to(root)
        if kind == 'tools' and source.name == 'ktfmt.jar':
            relative = relative.parent / 'ktfmt' / source.name
        target = transfer_path(area, relative, owner)
        options = dict(single=True) if source.is_file() else dict(link=True)
        if kind == 'cluster':
            options['cluster'] = True
            kind = 'app'
        plan.add(kind, source, target, owner, publishers if kind == 'tools' else scratch, **options)
    if not project:
        registry = builds / 'cache/cargo' / str(owner) / 'legacy/s-cargo/registry'
        for package in legacy_work.registry_packages(root, registry):
            if clean_tree(package):
                relative = package.relative_to(root / 's-cargo/registry')
                plan.add('cache', package, transfer_path(registry, relative, owner), owner, scratch, link=True)


def import_project(project, uid, builds, scratch, plan, tools, publishers):
    if not directory(project):
        return
    repos = [project] if directory(project / '.git') else [
        sub for sub in project.iterdir() if permitted(sub.name) and not sub.name.startswith('.')
        and directory(sub) and directory(sub / '.git')]
    # Unassigned projects are readable by the shared project group, never run Git as root.
    reader = uid if uid is not None else 65534
    owner = uid if uid is not None else 1000
    for source in project_caches(project):
        if not eligible_project_path(project, source, reader) or not clean_tree(source, private_cache=True):
            plan.skip()
            continue
        base = ensure(builds / 'cache/projects', mode=0o711)
        if uid is None:
            dest = recovery_area(builds, project, base, owner)
        else:
            dest = ensure(ensure(base / str(uid), uid) / project.name, uid)
        target = transfer_path(dest, source.relative_to(project), owner)
        plan.add('cache', source, target, owner, scratch, link=True)

    # Never publish project binaries as the default install for other projects.
    for source, _, _ in (*known_tools(project), *gradle_tools(project / '.tools')):
        if project / '.tools' not in source.parents:
            continue
        if not eligible_project_path(project, source, reader) or not safe_tool(source):
            plan.skip()
            continue
        area = recovery_area(builds, project, tools, owner)
        target = transfer_path(area, source.relative_to(project / '.tools'), owner)
        plan.add('tools', source, target, owner, publishers, link=True)

    for name in ('candidate', 'squashfs-root'):
        source = project / '.tools' / name
        if packaged_app(source) and eligible_project_path(project, source, reader):
            area = recovery_area(builds, project, builds / 'apps', owner)
            target = transfer_path(area, source.relative_to(project), owner)
            plan.add('appimage', source, target, owner, scratch, link=True)

    for repo in repos:
        for source, kind in candidates(repo, reader):
            if not clean_tree(source):
                plan.skip()
                continue
            if uid is None or kind == 'appimage':
                area = recovery_area(builds, project, builds / 'apps', owner)
                target = transfer_path(area, source.relative_to(project), owner)
                plan.add(kind, source, target, owner, scratch, link=True)
                continue
            parent = ensure(builds / 'apps' / project.name, mode=0o711)
            area = ensure(parent / str(uid), uid)
            name = '_root' if repo == project else repo.name
            dest = ensure(area / kind, uid) / name
            if kind == 'gradle':
                for part in source.parent.relative_to(repo).parts:
                    dest = ensure(dest, uid) / part
                dest = ensure(dest, uid) / 'build'
            lease = parent / ('.active-' + str(uid))
            if lease.is_symlink() or (lease.exists() and not regular(lease)):
                raise ValueError('Unsafe lease')
            if directory(dest) and any(dest.iterdir()):
                # A session may already have populated the current output since v1.
                dest = ensure(area / 'imported', uid)
                for part in source.parent.relative_to(project).parts:
                    dest = ensure(dest / part, uid)
                dest = dest / source.name
            plan.add(kind, source, dest, uid, scratch, lease=lease)


def clean_tree(root, *, private_cache=False):
    def fail(error):
        raise error
    for parent, dirs, files in os.walk(root, onerror=fail):
        directories = set(dirs)
        for name in dirs + files:
            if (not permitted(name) or name in {'.git', '.ssh', 'PG_VERSION', '.npmrc', 'credentials.toml'}
                    or name.endswith(('.jks', '.keystore'))
                    or (name not in directories and not private_cache and name.endswith(('.db', '.sqlite', '.sqlite3', '.pem', '.key')))):
                # Private dependency caches also contain package test fixtures and databases.
                return False
            path = os.path.join(parent, name)
            info = os.lstat(path)
            if stat.S_ISLNK(info.st_mode) and not permitted(os.readlink(path)):
                return False
            if not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode) or stat.S_ISLNK(info.st_mode)):
                return False
    return True


def safe_tool(source):
    if not clean_tree(source):
        return False
    for parent, dirs, files in os.walk(source):
        for name in dirs + files:
            path = Path(parent) / name
            if path.is_symlink() and (os.path.isabs(os.readlink(path)) or not path.resolve().is_relative_to(source)):
                return False
    return True


def tool_variant(source, target):
    # Toolchains with the same version may contain different targets and components.
    digest = hashlib.sha256()
    for path in sorted(source.rglob('*')):
        digest.update(os.fsencode(path.relative_to(source)) + b'\0')
        if path.is_symlink():
            digest.update(b'L' + os.fsencode(os.readlink(path)) + b'\0')
        elif path.is_file():
            with path.open('rb') as file:
                digest.update(b'F' + hashlib.file_digest(file, 'sha256').digest())
        else:
            digest.update(b'D')
    return target.with_name(target.name + '-import-' + digest.hexdigest()[:16])


def gradle_tools(base):
    if not directory(base):
        return
    for path in base.iterdir():
        if not re.fullmatch(r'gradle(?:-[0-9.]+)?', path.name) or not directory(path):
            continue
        if regular(path / 'bin/gradle') and directory(path / 'lib'):
            for jar in (path / 'lib').iterdir():
                match = re.fullmatch(r'gradle-launcher-([0-9.]+)\.jar', jar.name)
                if match and regular(jar):
                    yield path, 'gradle', match[1]
                    break


def known_tools(home, *, nested=False):
    bases = [home / '.rustup/toolchains', home / 's-rust/toolchains', home / '.tools/rust/rustup/toolchains']
    if nested:
        bases.append(home / 'rustup/toolchains')
    for base in bases:
        if not directory(base):
            continue
        for path in base.iterdir():
            manifest = path / 'lib/rustlib/multirust-channel-manifest.toml'
            if not permitted(path.name) or not directory(path) or not regular(manifest) or not regular(path / 'bin/rustc'):
                continue
            match = re.search(rb'\[pkg\.rust\]\s+version = "([0-9.]+) ', prefix(manifest, 2_000_000))
            if match:
                yield path, 'rust', match[1].decode()
    for path in (home / 'jdk', home / 'android/jdk', home / '.tools/jdk', *home.glob('jdk-*')):
        if permitted(path.name) and directory(path) and regular(path / 'release') and regular(path / 'bin/java'):
            match = re.search(r'^JAVA_VERSION="([0-9.+_-]+)"', prefix(path / 'release', 65536).decode(), re.M)
            if match:
                yield path, 'java', match[1]
    for base in (home / 'android', home / 'android/sdk', home / 'Android/Sdk', home / 'android-sdk', home / '.tools/sdk'):
        for family in ['build-tools', 'platforms', 'ndk', 'cmdline-tools']:
            if not directory(base / family):
                continue
            for path in (base / family).iterdir():
                if permitted(path.name) and directory(path) and regular(path / 'source.properties'):
                    match = re.search(r'^Pkg\.Revision\s*=\s*([0-9.]+)', prefix(path / 'source.properties', 65536).decode(), re.M)
                    if match and re.fullmatch(r'[A-Za-z0-9_.-]+', path.name):
                        yield path, 'android-' + family, path.name + '-' + match[1]


def private_area(parent, uid):
    return ensure(ensure(parent, mode=0o711) / str(uid), uid)


def account_outputs(home):
    # Only inspect legacy workspaces directly under the account, never chat or backup trees.
    for cache in (home / '.cache', home / 'tmp'):
        if directory(cache):
            for path in cache.iterdir():
                if permitted(path.name) and directory(path):
                    yield path
    for path in home.iterdir():
        if (not path.name.startswith('.') and path.name != 'tmp' and permitted(path.name) and directory(path)
                and not os.path.lexists(path / '.git') and directory(path / 'target')):
            yield path / 'target'


def import_account_outputs(home, uid, builds, scratch, plan):
    for path in account_outputs(home):
        profiles = list(cargo_profiles(path))
        if not profiles or os.path.lexists(path / '.git'):
            continue
        # A mixed target can contain settings and generated bridge links alongside the build.
        for source in [path] if cargo_output(path) else profiles:
            if not clean_tree(source):
                plan.skip()
                continue
            base = private_area(builds / 'cache/cargo', uid)
            if path.parent == home / '.cache':
                dest = transfer_path(ensure(base / 'targets', uid), source.relative_to(path.parent), uid)
            else:
                dest = transfer_path(ensure(base / 'legacy', uid), source.relative_to(home), uid)
            plan.add('cargo', source, dest, uid, scratch, link=True)
    for root in home.iterdir():
        if not permitted(root.name) or not root.name.endswith(('-test', '-tools')) or not directory(root):
            continue
        if os.path.lexists(root / '.git'):
            continue
        for source in root.iterdir():
            if not permitted(source.name) or not (source.name in ('packaged', 'squashfs-root')
                                                   or source.name.startswith('verify-')):
                continue
            if packaged_app(source):
                base = ensure(private_area(builds / 'cache/projects', uid) / '.legacy', uid)
                plan.add('appimage', source, transfer_path(base, source.relative_to(home), uid), uid, scratch, link=True)


def tool_roots(home):
    for parent in (home, home / '.local'):
        if directory(parent):
            for path in parent.iterdir():
                if (permitted(path.name) and path.name.endswith('-tools') and directory(path)
                        and not os.path.lexists(path / '.git')):
                    yield path


def legacy_caches(home, roots):
    bundles = home / '.android/cli/bundles'
    if directory(bundles) and regular(bundles / 'lock'):
        yield 'xdg', bundles
    for path in [home / 'android/home', *(root / 'gradle-home' for root in roots)]:
        if regular(path / 'caches/CACHEDIR.TAG') and directory(path / 'caches/modules-2'):
            yield 'gradle', path / 'caches'
            if directory(path / 'wrapper/dists'):
                yield 'gradle', path / 'wrapper/dists'
    for path in [home / 's-cargo', *(root / 'cargo' for root in roots)]:
        registry = path / 'registry'
        if regular(registry / 'CACHEDIR.TAG'):
            for child in ('index', 'cache', 'src'):
                if directory(registry / child):
                    yield 'cargo', registry / child


def account_extras(home, recovered):
    yield from workspace_files(home / 'android')
    for apt in home.iterdir():
        if permitted(apt.name) and apt.name.endswith('-apt'):
            yield from workspace_files(apt)
    temp = home / 'tmp'
    if not directory(temp) or os.path.lexists(temp / '.git'):
        return
    for root in temp.iterdir():
        if not permitted(root.name) or not directory(root) or os.path.lexists(root / '.git'):
            continue
        # Cargo targets are already handled by import_account_outputs.
        if regular(root / '.rustc_info.json') or regular(root / 'CACHEDIR.TAG'):
            continue
        for path in root.iterdir():
            if not permitted(path.name):
                continue
            if re.fullmatch(r'verified(?:-[\w.-]+)?', path.name) and packaged_app(path):
                yield 'appimage', path
        bundle = root / 'squashfs-root'
        installed = recovered / bundle.relative_to(home)
        if packaged_app(bundle):
            yield 'appimage', bundle
        elif not (bundle.is_symlink() and bundle.readlink() == installed and directory(installed)):
            continue
        yield from workspace_files(root)
        prior = root / 'prior'
        if standalone(prior) and prior.stat().st_mode & 0o111 and prefix(prior, 4) == b'\x7fELF':
            yield 'app', prior


def import_account_tools(home, uid, builds, tools, scratch, publishers, plan):
    roots = list(tool_roots(home))
    for apt in home.glob('*-apt'):
        if not permitted(apt.name) or not directory(apt) or os.path.lexists(apt / '.git'):
            continue
        lists = apt / 'lists'
        if not directory(lists) or not regular(lists / 'lock') or not any(n.endswith('_InRelease') for n in os.listdir(lists)):
            continue
        if clean_tree(lists):
            base = ensure(private_area(builds / 'cache/xdg', uid) / 'legacy', uid)
            plan.add('cache', lists, transfer_path(base, lists.relative_to(home), uid), uid, scratch, link=True)
        for libs in (apt / 'libs', apt / 'pwlibs'):
            if (directory(libs / 'usr/lib') and set(os.listdir(libs)) <= {'usr', 'etc'} and safe_tool(libs)):
                dest = transfer_path(private_area(tools / '.accounts', uid), libs.relative_to(home), uid)
                plan.add('tools', libs, dest, uid, publishers, link=True)
    for kind, source in legacy_caches(home, roots):
        if not clean_tree(source, private_cache=True):
            plan.skip()
            continue
        base = ensure(private_area(builds / 'cache' / kind, uid) / 'legacy', uid)
        plan.add('cache', source, transfer_path(base, source.relative_to(home), uid), uid, scratch, link=True)

    candidates = list(gradle_tools(home / 'android'))
    for root in roots:
        candidates.extend(known_tools(root, nested=True))
        candidates.extend(gradle_tools(root))
    for source, family, version in candidates:
        if not safe_tool(source):
            plan.skip()
            continue
        # Only reuse an existing shared installation after verifying all file contents.
        installed = tools / family / version
        if directory(installed):
            if not same(source, installed):
                installed = tool_variant(source, installed)
            if directory(installed):
                # transfer verifies the selected candidate before replacing the old path.
                plan.add('tools', source, installed, 65534, publishers, link=True)
                continue
        base = private_area(tools / '.accounts', uid)
        dest = transfer_path(base, source.relative_to(home), uid)
        plan.add('tools', source, dest, uid, publishers, link=True)


IMPORT_ERRORS = (OSError, ValueError, subprocess.SubprocessError)


class ImportPlan:
    def __init__(self, report, sources):
        self.report = report
        self.jobs = []
        self.stats = dict(sources=sources, scanned=0, total=0, completed=0, skipped=0, failed=0,
                          totalBytes=0, processedBytes=0, movedBytes=0)

    def send(self, phase, kind='', current=0):
        self.report(dict(self.stats, phase=phase, kind=kind, currentBytes=current))

    def skip(self):
        self.stats['skipped'] += 1

    def add(self, kind, source, target, uid, scratch, *, lease=None, single=False, **options):
        size = source.stat().st_size if single else source_size(source)
        self.jobs.append((kind, source, target, uid, scratch, size, lease, single, options))
        self.stats['total'] += 1
        self.stats['totalBytes'] += size
        self.send('scan', kind)

    def run(self):
        for kind, source, target, uid, scratch, size, lease, single, options in self.jobs:
            def progress(phase, count):
                self.send(phase, kind, min(size, count))

            self.send('copy', kind)
            try:
                move = transfer_file if single else transfer
                if move(source, target, uid, scratch, size, progress, **options):
                    self.stats['movedBytes'] += size
                    self.stats['completed'] += 1
                    if lease:
                        lease.touch()
                else:
                    self.skip()
            except IMPORT_ERRORS:
                self.stats['failed'] += 1
                self.send('error', kind)
            self.stats['processedBytes'] += size
        if self.stats['failed']:
            self.send('failed')
            raise RuntimeError('One or more imports failed')


def mounted_projects(projects):
    # A bind mount can share a device number with /projects.
    external = set()
    for line in Path('/proc/self/mountinfo').read_text(errors='replace').splitlines():
        raw = line.split(' ')[4]
        path = Path(re.sub(r'\\([0-7]{3})', lambda m: chr(int(m[1], 8)), raw))
        if projects in path.parents:
            external.add(path.relative_to(projects).parts[0])
    return external


def migrate(core, builds, tools, projects, profiles, assignments, report=lambda event: None):
    previous = [builds / f'.imported-v{n}' for n in range(1, 6)]
    marker = builds / '.imported-v6'
    initial = not all(regular(path) for path in previous[:-1])
    include_v5 = initial or not regular(previous[-1])
    if not include_v5 and regular(marker):
        return
    os.umask(0o022)
    scratch = ensure(builds / '.migration')
    publishers = ensure(tools / '.migration')
    active = {p['uid']: p['folder'] for p in profiles if re.fullmatch(r'(?:agy|codex|grok)-[1-9]\d*', p['folder'])
              and 20001 <= p['uid'] <= 59999}
    assignments = {name: uid for name, uid in assignments.items()
                   if name and permitted(name) and not name.startswith('.') and '/' not in name and (uid is None or uid in active)}
    plan = ImportPlan(report, len(active) + len(assignments))
    plan.send('scan')
    for uid, folder in active.items():
        home = core / folder
        if not directory(home):
            plan.stats['scanned'] += 1
            plan.send('scan')
            continue
        try:
            import_extras(home, uid, builds, tools, scratch, publishers, plan, include_v5=include_v5)
            if not initial:
                plan.stats['scanned'] += 1
                plan.send('scan')
                continue
            for src, kind, leaf in [('.npm/_cacache', 'npm', '_cacache'), ('.npm/_npx', 'npm', '_npx'),
                                    ('.cargo/registry', 'cargo', 'registry'),
                                    ('.cache/uv', 'uv', ''), ('.cache/pip', 'pip', ''),
                                    ('.cache/go-build', 'go', ''), ('go/pkg/mod', 'modules', ''),
                                    ('.gradle/caches', 'gradle', 'caches'), ('.gradle/wrapper', 'gradle', 'wrapper')]:
                if not directory(home / src):
                    continue
                if not clean_tree(home / src, private_cache=True):
                    plan.skip()
                    continue
                dest = ensure(builds / 'cache' / kind, mode=0o711) / str(uid)
                if leaf:
                    dest = ensure(dest, uid) / leaf
                plan.add('cache', home / src, dest, uid, scratch, link=True)
            import_account_outputs(home, uid, builds, scratch, plan)
            import_account_tools(home, uid, builds, tools, scratch, publishers, plan)
            for source, tool, version in known_tools(home):
                if safe_tool(source):
                    dest = ensure(tools / tool, 65534, 0o755) / version
                    plan.add('tools', source, dest, 65534, publishers, public=True, link=True)
                else:
                    plan.skip()
        except IMPORT_ERRORS:
            plan.stats['failed'] += 1
        plan.stats['scanned'] += 1
        plan.send('scan')
    external = mounted_projects(projects)
    for name, uid in assignments.items():
        try:
            if name in external:
                plan.skip()
            elif directory(projects / name):
                import_extras(projects / name, uid, builds, tools, scratch, publishers, plan,
                              project=True, include_v5=include_v5)
                if initial:
                    import_project(projects / name, uid, builds, scratch, plan, tools, publishers)
        except IMPORT_ERRORS:
            plan.stats['failed'] += 1
        plan.stats['scanned'] += 1
        plan.send('scan')
    plan.run()
    for path in previous:
        if not os.path.lexists(path):
            path.touch(exist_ok=False)
    with tempfile.TemporaryDirectory(dir=scratch) as tmp:
        summary = Path(tmp) / 'summary'
        summary.write_text(json.dumps(plan.stats))
        summary.replace(marker)
    plan.send('done')


if __name__ == '__main__':
    data = json.load(sys.stdin)
    migrate(Path('/core'), Path('/builds'), Path('/utilities/versions'), Path('/projects'),
            data['profiles'], data['assignments'], lambda event: print(json.dumps(event), flush=True))
